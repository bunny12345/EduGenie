import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'sam_voice_stream.dart';

/// Android's player streams progressive HTTP MP3. iOS AVPlayer needs the total
/// length before it starts, so iOS keeps whole-clip audio.
SamVoiceStreamServer? createSamVoiceStreamServer() =>
    Platform.isAndroid ? LoopbackSamVoiceStreamServer() : null;

/// Relays authenticated `/chat/tts-stream` bytes to the native player, which
/// can only open plain URLs. Bound to 127.0.0.1; each clip gets an
/// unguessable path that stops working once the clip closes.
class LoopbackSamVoiceStreamServer implements SamVoiceStreamServer {
  final _clips = <String, SamVoiceClip>{};
  final _random = Random.secure();
  Future<HttpServer>? _binding;

  static final _path = RegExp(r'^/sam-voice/([0-9a-f]{64})\.mp3$');

  @override
  Future<Uri> register(SamVoiceClip clip) async {
    final server = await _bind();
    final token = List.generate(32, (_) => _random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
    _clips[token] = clip;
    clip.onClose(() => _clips.remove(token));
    return Uri(scheme: 'http', host: InternetAddress.loopbackIPv4.address, port: server.port, path: '/sam-voice/$token.mp3');
  }

  Future<HttpServer> _bind() {
    return _binding ??= HttpServer.bind(InternetAddress.loopbackIPv4, 0).then((server) {
      server.listen((request) => unawaited(_handle(request)));
      return server;
    }, onError: (Object error, StackTrace stack) {
      _binding = null;
      return Future<HttpServer>.error(error, stack);
    });
  }

  Future<void> _handle(HttpRequest request) async {
    final response = request.response;
    unawaited(response.done.then<void>((_) {}, onError: (_) {}));
    var started = false;
    try {
      final token = _path.firstMatch(request.uri.path)?.group(1);
      final clip = token == null ? null : _clips[token];
      if (clip == null || (request.method != 'GET' && request.method != 'HEAD')) {
        response.statusCode = HttpStatus.notFound;
        await response.close();
        return;
      }
      final head = request.method == 'HEAD';
      response.bufferOutput = false;
      response.headers
        ..contentType = ContentType('audio', 'mpeg')
        ..set(HttpHeaders.cacheControlHeader, 'no-store')
        ..set(HttpHeaders.acceptRangesHeader, 'bytes');
      final range = RegExp(r'^bytes=(\d*)-(\d*)$').firstMatch(request.headers.value(HttpHeaders.rangeHeader)?.trim() ?? '');
      final from = int.tryParse(range?.group(1) ?? '');
      final to = int.tryParse(range?.group(2) ?? '');
      if (range != null && (from == null || from > 0 || to != null)) {
        // Partial content needs the final size, so it waits for the whole clip.
        final bytes = await clip.whole();
        final start = from ?? max(0, bytes.length - (to ?? 0));
        final end = from == null ? bytes.length - 1 : min(to ?? bytes.length - 1, bytes.length - 1);
        if (start >= bytes.length || end < start) {
          response.statusCode = HttpStatus.requestedRangeNotSatisfiable;
          response.headers.set(HttpHeaders.contentRangeHeader, 'bytes */${bytes.length}');
          await response.close();
          return;
        }
        response.statusCode = HttpStatus.partialContent;
        response.headers.set(HttpHeaders.contentRangeHeader, 'bytes $start-$end/${bytes.length}');
        response.contentLength = end - start + 1;
        if (!head) response.add(Uint8List.sublistView(bytes, start, end + 1));
        await response.close();
        return;
      }
      if (clip.done) response.contentLength = clip.length;
      if (head) {
        await response.close();
        return;
      }
      started = true;
      await for (final chunk in clip.read()) {
        response.add(chunk);
        await response.flush();
      }
      await response.close();
    } catch (error) {
      if (!started) {
        try {
          response.statusCode = HttpStatus.badGateway;
          await response.close();
        } catch (_) {}
        return;
      }
      // A truncated chunked body ends playback early; the provider reports
      // the clip's failure. A player disconnect lands here too.
      debugPrint('Sam local voice relay ended: $error');
      try {
        await response.close();
      } catch (_) {}
    }
  }

  @override
  Future<void> close() async {
    final binding = _binding;
    _binding = null;
    for (final clip in _clips.values.toList()) {
      clip.close();
    }
    _clips.clear();
    if (binding != null) {
      try {
        await (await binding).close(force: true);
      } catch (_) {}
    }
  }
}
