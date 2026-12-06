import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/services/sam_voice_stream.dart';
import 'package:mobile/services/sam_voice_stream_server_io.dart';

class _Chat extends ChatApiService {
  _Chat() : super(ApiClient());
  StreamController<Uint8List>? upstream;
  Object? streamError;
  int wholeRequests = 0;

  @override
  Future<Stream<Uint8List>> openTtsStream(String text, String studentId, {
    String targetLanguage = 'en-US', String? voice, double speed = 1, String subject = '',
    bool speechPrepared = false, CancelToken? cancelToken,
  }) async {
    if (streamError != null) throw streamError!;
    upstream = StreamController<Uint8List>();
    return upstream!.stream;
  }

  @override
  Future<Map<String, dynamic>> generateLocalTtsAudio(String text, String studentId, {
    String targetLanguage = 'en-US', String? voice, double speed = 1, String? format,
    String subject = '', bool speechPrepared = false, CancelToken? cancelToken,
  }) async {
    wholeRequests++;
    return {'audioBase64': 'AAAA', 'mimeType': 'audio/mpeg'};
  }
}

class _Player implements AudioPlayer {
  final sources = <Source>[];
  bool rejectUrls = false;
  @override
  Future<void> setSource(Source source) async {
    if (rejectUrls && source is UrlSource) throw StateError('unsupported stream');
    sources.add(source);
  }
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Uint8List _bytes(List<int> values) => Uint8List.fromList(values);

Future<HttpClientResponse> _get(Uri uri, [String? range]) async {
  final request = await HttpClient().getUrl(uri);
  if (range != null) request.headers.set(HttpHeaders.rangeHeader, range);
  return request.close();
}

void main() {
  late LoopbackSamVoiceStreamServer server;
  late _Chat chat;
  setUp(() {
    server = LoopbackSamVoiceStreamServer();
    chat = _Chat();
  });
  tearDown(() => server.close());

  Future<SamVoice> prepare(CancelToken cancel) => prepareSamVoice(chat, server, 'Hello', 'student',
    targetLanguage: 'en-US', speed: 1.15, subject: 'Science', speechPrepared: false, cancel: cancel);

  test('relays audio to the player before the download finishes, then serves ranges', () async {
    final pending = prepare(CancelToken());
    await Future<void>.delayed(Duration.zero);
    chat.upstream!.add(_bytes([1, 2, 3]));
    final voice = await pending;
    expect(voice.clip, isNotNull);
    final uri = await server.register(voice.clip!);
    expect(uri.host, '127.0.0.1');

    final response = await _get(uri);
    expect(response.statusCode, 200);
    expect(response.headers.contentType?.mimeType, 'audio/mpeg');
    final received = <int>[];
    final firstChunk = Completer<void>();
    final finished = response.listen((chunk) {
      received.addAll(chunk);
      if (!firstChunk.isCompleted) firstChunk.complete();
    }).asFuture<void>();
    await firstChunk.future;
    expect(received, [1, 2, 3], reason: 'the player gets audio while Sam is still generating');
    chat.upstream!.add(_bytes([4, 5]));
    await chat.upstream!.close();
    await finished;
    expect(received, [1, 2, 3, 4, 5]);

    final partial = await _get(uri, 'bytes=2-3');
    expect(partial.statusCode, 206);
    expect(partial.headers.value(HttpHeaders.contentRangeHeader), 'bytes 2-3/5');
    expect(await partial.expand((chunk) => chunk).toList(), [3, 4]);

    final unknown = await _get(uri.replace(path: '/sam-voice/${'0' * 64}.mp3'));
    expect(unknown.statusCode, 404);
    await unknown.drain<void>();

    voice.clip!.close();
    final closed = await _get(uri);
    expect(closed.statusCode, 404, reason: 'a stopped clip URL stops working');
    await closed.drain<void>();
  });

  test('falls back to whole audio only when streaming fails before audio and Sam was not stopped', () async {
    chat.streamError = StateError('stream unavailable');
    final voice = await prepare(CancelToken());
    expect(voice.clip, isNull);
    expect(voice.tts?['mimeType'], 'audio/mpeg');
    expect(chat.wholeRequests, 1);

    chat.streamError = null;
    final empty = prepare(CancelToken());
    await Future<void>.delayed(Duration.zero);
    await chat.upstream!.close();
    expect((await empty).tts, isNotNull, reason: 'an empty stream also uses whole audio');
    expect(chat.wholeRequests, 2);

    final cancel = CancelToken();
    final stopped = prepare(cancel);
    await Future<void>.delayed(Duration.zero);
    cancel.cancel();
    chat.upstream!.addError(DioException.requestCancelled(requestOptions: RequestOptions(), reason: 'stop'));
    final result = await stopped;
    expect(result.error, isNotNull);
    expect(chat.wholeRequests, 2, reason: 'Stop never retries');
  });

  test('stream failure after audio started is reported and Stop closes the clip', () async {
    final cancel = CancelToken();
    final pending = prepare(cancel);
    await Future<void>.delayed(Duration.zero);
    chat.upstream!.add(_bytes([1]));
    final clip = (await pending).clip!;
    chat.upstream!.addError(StateError('upstream reset'));
    await Future<void>.delayed(Duration.zero);
    expect(clip.failure, isA<StateError>());
    expect(() => clip.whole(), throwsStateError);

    final next = CancelToken();
    final second = prepare(next);
    await Future<void>.delayed(Duration.zero);
    chat.upstream!.add(_bytes([2]));
    final secondClip = (await second).clip!;
    next.cancel();
    await Future<void>.delayed(Duration.zero);
    expect(secondClip.closed, isTrue);
  });

  test('a player that rejects the stream plays the downloaded bytes instead', () async {
    final player = _Player()..rejectUrls = true;
    final pending = prepare(CancelToken());
    await Future<void>.delayed(Duration.zero);
    chat.upstream!.add(_bytes([7, 8]));
    final voice = await pending;
    final source = setSamVoiceSource(player, server, voice);
    await Future<void>.delayed(Duration.zero);
    await chat.upstream!.close();
    final used = await source;
    expect(used, isA<BytesSource>());
    expect((used as BytesSource).bytes, [7, 8]);
    expect(player.sources.single, same(used));
  });
}
