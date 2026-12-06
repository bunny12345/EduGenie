import 'dart:async';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../utils/sam_audio_source.dart';
import 'chat_api_service.dart';
import 'sam_voice_stream_server_stub.dart'
    if (dart.library.io) 'sam_voice_stream_server_io.dart';

/// Serves a [SamVoiceClip] to the native player while it downloads.
abstract class SamVoiceStreamServer {
  /// A one-time loopback URL from which the player reads [clip] until it closes.
  Future<Uri> register(SamVoiceClip clip);

  Future<void> close();
}

/// Null where the native player cannot play a progressive local stream; Sam
/// then downloads each spoken part in full as before.
final samVoiceStreamServerProvider = Provider<SamVoiceStreamServer?>((ref) {
  final server = createSamVoiceStreamServer();
  ref.onDispose(() => server?.close());
  return server;
});

/// One spoken part's MP3, kept downloading in the background so a part
/// prepared ahead of time can start from the bytes received so far.
class SamVoiceClip {
  SamVoiceClip._();

  final _chunks = <Uint8List>[];
  int _length = 0;
  bool _done = false;
  bool _closed = false;
  Object? _failure;
  StreamSubscription<Uint8List>? _subscription;
  Completer<void> _changed = Completer<void>();
  final _closeCallbacks = <void Function()>[];

  int get length => _length;
  bool get done => _done;
  bool get closed => _closed;

  /// Upstream failure after audio started; playback truncated by it must not
  /// be reported as a complete reply.
  Object? get failure => _failure;

  /// Completes once the first audio bytes arrive; fails if the stream ends or
  /// errors before then so callers can fall back to whole-clip audio.
  static Future<SamVoiceClip> buffer(Stream<Uint8List> body) {
    final clip = SamVoiceClip._();
    final first = Completer<SamVoiceClip>();
    clip._subscription = body.listen(
      (chunk) {
        if (chunk.isEmpty || clip._closed) return;
        clip._chunks.add(chunk);
        clip._length += chunk.length;
        if (!first.isCompleted) first.complete(clip);
        clip._wake();
      },
      onError: (Object error, StackTrace stack) {
        if (!first.isCompleted) {
          first.completeError(error, stack);
          clip.close();
          return;
        }
        clip._failure ??= error;
        clip._subscription = null;
        clip._wake();
      },
      onDone: () {
        if (!first.isCompleted) {
          first.completeError(StateError('Sam returned empty voice audio'));
          clip.close();
          return;
        }
        clip._done = true;
        clip._subscription = null;
        clip._wake();
      },
      cancelOnError: true,
    );
    return first.future;
  }

  void _wake() {
    final changed = _changed;
    _changed = Completer<void>();
    changed.complete();
  }

  void _throwIfUnreadable() {
    if (_failure != null) throw _failure!;
    if (_closed && !_done) throw StateError('Sam’s voice stream was stopped');
  }

  /// Bytes from [start] onwards, following the download until it finishes.
  Stream<Uint8List> read([int start = 0]) async* {
    var index = 0;
    var offset = 0;
    while (true) {
      while (index < _chunks.length) {
        final chunk = _chunks[index++];
        final end = offset + chunk.length;
        if (end > start) {
          yield start > offset ? Uint8List.sublistView(chunk, start - offset) : chunk;
        }
        offset = end;
      }
      _throwIfUnreadable();
      if (_done) return;
      await _changed.future;
    }
  }

  /// The complete clip once the download has finished.
  Future<Uint8List> whole() async {
    while (!_done) {
      _throwIfUnreadable();
      await _changed.future;
    }
    _throwIfUnreadable();
    final bytes = BytesBuilder(copy: false);
    for (final chunk in _chunks) {
      bytes.add(chunk);
    }
    return bytes.toBytes();
  }

  void onClose(void Function() callback) {
    if (_closed) {
      callback();
    } else {
      _closeCallbacks.add(callback);
    }
  }

  void close() {
    if (_closed) return;
    _closed = true;
    unawaited(_subscription?.cancel());
    _subscription = null;
    _wake();
    for (final callback in _closeCallbacks) {
      callback();
    }
    _closeCallbacks.clear();
  }
}

/// A spoken part ready to play: either a live [clip] or a whole-clip [tts].
typedef SamVoice = ({Map<String, dynamic>? tts, SamVoiceClip? clip, Object? error});

/// Streams the part when [server] is available, falling back to the existing
/// whole-clip WAV request if streaming fails before any audio arrives. Never
/// throws; a Stop (cancelled [cancel]) never triggers the fallback.
Future<SamVoice> prepareSamVoice(
  ChatApiService service,
  SamVoiceStreamServer? server,
  String text,
  String studentId, {
  required String targetLanguage,
  required double speed,
  required String subject,
  required bool speechPrepared,
  required CancelToken cancel,
}) async {
  try {
    if (server != null) {
      try {
        final body = await service.openTtsStream(text, studentId,
          targetLanguage: targetLanguage, voice: 'shimmer', speed: speed,
          subject: subject, speechPrepared: speechPrepared, cancelToken: cancel);
        final clip = await SamVoiceClip.buffer(body);
        if (cancel.isCancelled) {
          clip.close();
        } else {
          unawaited(cancel.whenCancel.then((_) => clip.close()));
        }
        return (tts: null, clip: clip, error: null);
      } catch (error) {
        if (cancel.isCancelled) rethrow;
        debugPrint('Sam streamed voice failed; using whole audio: $error');
      }
    }
    final tts = await service.generateLocalTtsAudio(text, studentId,
      targetLanguage: targetLanguage, voice: 'shimmer', speed: speed, format: 'wav',
      subject: subject, speechPrepared: speechPrepared, cancelToken: cancel);
    return (tts: tts, clip: null, error: null);
  } catch (error) {
    return (tts: null, clip: null, error: error);
  }
}

/// Loads [voice] into [player] and returns the source used. A streamed clip
/// the native player rejects is retried from its completed bytes, unless the
/// clip was stopped.
Future<Source> setSamVoiceSource(AudioPlayer player, SamVoiceStreamServer? server, SamVoice voice) async {
  final clip = voice.clip;
  if (clip == null) {
    final source = samAudioSource(voice.tts!);
    await player.setSource(source);
    return source;
  }
  try {
    final source = UrlSource((await server!.register(clip)).toString(), mimeType: 'audio/mpeg');
    await player.setSource(source);
    return source;
  } catch (error) {
    if (clip.closed) rethrow;
    debugPrint('Sam streamed playback failed; using downloaded audio: $error');
    final source = BytesSource(await clip.whole(), mimeType: 'audio/mpeg');
    await player.setSource(source);
    return source;
  }
}
