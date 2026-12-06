import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/services/tutor_stream_adapter.dart';

class _Fallback implements HttpClientAdapter {
  int calls = 0;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    calls++;
    return ResponseBody.fromString(
      '{"success":true,"reply":"Buffered"}',
      200,
      headers: {
        'content-type': ['application/json'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  test(
    'Fetch adapter streams early and preserves centralized auth and images',
    () async {
      final source = StreamController<List<int>>();
      final dio = Dio(BaseOptions(baseUrl: 'https://fixture.invalid'));
      addTearDown(() => dio.close());
      final api = ApiClient(dio: dio)..authToken = 'fixture-token';
      dio.httpClientAdapter = TutorStreamAdapter(
        _Fallback(),
        client: MockClient.streaming((request, body) async {
          expect(request.headers['Authorization'], 'Bearer fixture-token');
          final payload = jsonDecode(utf8.decode(await body.toBytes()));
          expect(payload['imageDataUrls'], ['data:image/png;base64,fixture']);
          expect(
            payload['conversationId'],
            'conv-student:subject-science:lesson-unit',
          );
          return http.StreamedResponse(
            source.stream,
            200,
            headers: {'content-type': 'application/x-ndjson'},
          );
        }),
      );
      final first = Completer<void>();
      var completed = false;
      final request = ChatApiService(api)
          .sendChat(
            studentId: 'student',
            message: 'Explain',
            lessonId: 'unit',
            conversationId: 'conv-student:subject-science:lesson-unit',
            imageDataUrls: ['data:image/png;base64,fixture'],
            onDelta: (_) => first.complete(),
          )
          .then((value) {
            completed = true;
            return value;
          });
      source.add(utf8.encode('{"type":"delta","text":"First words"}\n'));
      await first.future.timeout(const Duration(seconds: 2));
      expect(completed, isFalse);
      source.add(
        utf8.encode(
          '{"type":"done","result":{"success":true,"reply":"Final answer","followups":["Explain again"]}}\n',
        ),
      );
      await source.close();
      expect((await request)['followups'], ['Explain again']);
    },
  );

  test('ordinary chat still uses the original adapter', () async {
    final dio = Dio(BaseOptions(baseUrl: 'https://fixture.invalid'));
    addTearDown(() => dio.close());
    final api = ApiClient(dio: dio);
    final fallback = _Fallback();
    dio.httpClientAdapter = TutorStreamAdapter(
      fallback,
      client: MockClient(
        (_) async => throw StateError('Unexpected Fetch request'),
      ),
    );
    final reply = await ChatApiService(api).sendChat(
      studentId: 'student',
      message: 'Hi',
      conversationId: 'conv-student',
    );
    expect(reply['reply'], 'Buffered');
    expect(fallback.calls, 1);
  });

  test('a stalled Fetch stream retains the receive timeout notice', () async {
    final source = StreamController<List<int>>();
    final dio = Dio(
      BaseOptions(
        baseUrl: 'https://fixture.invalid',
        receiveTimeout: const Duration(milliseconds: 30),
      ),
    );
    addTearDown(() async {
      dio.close();
      await source.close();
    });
    final api = ApiClient(dio: dio);
    dio.httpClientAdapter = TutorStreamAdapter(
      _Fallback(),
      client: MockClient.streaming(
        (_, _) async => http.StreamedResponse(
          source.stream,
          200,
          headers: {'content-type': 'application/x-ndjson'},
        ),
      ),
    );
    await expectLater(
      ChatApiService(api).sendChat(
        studentId: 'student',
        message: 'Hi',
        conversationId: 'conv-student',
        onDelta: (_) {},
      ),
      throwsA(
        predicate(
          (error) => error.toString().contains('took too long to respond'),
        ),
      ),
    );
  });

  const fixture = String.fromEnvironment('TUTOR_STREAM_FIXTURE_URL');
  test(
    'real browser Fetch displays text before completion and Stop aborts an idle body',
    () async {
      final dio = Dio(BaseOptions(baseUrl: fixture));
      addTearDown(() => dio.close(force: true));
      final api = ApiClient(dio: dio)..authToken = 'fixture-token';
      expect(dio.httpClientAdapter, isA<TutorStreamAdapter>());
      for (final stop in [false, true]) {
        final token = CancelToken();
        final first = Completer<void>();
        var completed = false;
        final request = ChatApiService(api)
            .sendChat(
              studentId: 'student',
              message: 'Fixture',
              conversationId: 'conv-student',
              cancelToken: token,
              onDelta: (_) => first.complete(),
            )
            .then((value) {
              completed = true;
              return value;
            });
        await first.future.timeout(const Duration(seconds: 2));
        expect(completed, isFalse);
        if (stop) {
          final stopped = expectLater(
            request.timeout(const Duration(seconds: 1)),
            throwsA(
              isA<DioException>().having(
                CancelToken.isCancel,
                'cancelled',
                isTrue,
              ),
            ),
          );
          token.cancel();
          await stopped;
        } else {
          expect((await request)['reply'], 'Final answer');
        }
      }
    },
    skip: !kIsWeb || fixture.isEmpty,
  );
}
