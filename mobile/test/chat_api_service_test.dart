import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/utils/performance_diagnostics.dart';

void main() {
  test('Quick Sam streams words and keeps the finished reply', () async {
    final dio = Dio();
    addTearDown(() => dio.close(force: true));
    final result = {'success': true, 'reply': 'Because each step adds five.', 'followups': <String>[]};
    final frames = [
      {'type': 'delta', 'text': 'Because '},
      {'type': 'reply', 'result': result, 'voicePending': false},
      {'type': 'done', 'result': result},
    ];
    dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
      expect(options.path, '/chat/quick-stream');
      handler.resolve(Response(requestOptions: options, statusCode: 200,
        data: ResponseBody.fromString('\n${frames.map((frame) => '${jsonEncode(frame)}\n').join()}',
          200, headers: {'content-type': ['application/x-ndjson']})));
    }));
    final deltas = <String>[];
    final reply = await ChatApiService(ApiClient(dio: dio))
        .sendQuickChat(studentId: 'student', message: 'Why?', onDelta: deltas.add);
    expect(deltas, ['Because ']);
    expect(reply['reply'], result['reply']);
  });

  test('voice opt-in delivers approved text before its bounded audio frame', () async {
    final source = StreamController<Uint8List>();
    final dio = Dio();
    addTearDown(() => dio.close(force: true));
    dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
      expect(options.path, '/chat/stream');
      expect(options.data['prepareVoice'], isTrue);
      handler.resolve(Response(requestOptions: options, statusCode: 200,
        data: ResponseBody(source.stream, 200, headers: {'content-type': ['application/x-ndjson']})));
    }));
    final approved = Completer<Map<String, dynamic>>();
    var completed = false;
    final result = {'success': true, 'reply': 'An approved hint.', 'followups': ['Explain again']};
    final request = ChatApiService(ApiClient(dio: dio)).sendChat(
      studentId: 'student', message: 'Explain', conversationId: 'conv-student',
      onDelta: (_) {}, prepareVoice: true, onReply: approved.complete,
    ).then((value) { completed = true; return value; });
    void frame(Map<String, dynamic> data) => source.add(Uint8List.fromList(utf8.encode('${jsonEncode(data)}\n')));
    frame({'type': 'reply', 'result': result, 'voicePending': true});
    expect(await approved.future, result);
    expect(completed, isFalse);
    final audio = List.filled(96 * 1024, 'a').join();
    frame({'type': 'done', 'result': {...result, 'voiceStart': {'text': result['reply'], 'audioBase64': audio, 'mimeType': 'audio/mpeg'}}});
    await source.close();
    expect((await request)['voiceStart']['audioBase64'], audio);
    expect(completed, isTrue);
  });

  for (final prepareVoice in [false, true]) {
    test('an approved frame alone is not completion (voice opt-in: $prepareVoice)', () async {
      final dio = Dio();
      addTearDown(() => dio.close(force: true));
      dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
        if (!prepareVoice) expect(options.data.containsKey('prepareVoice'), isFalse);
        handler.resolve(Response(requestOptions: options, statusCode: 200,
          data: ResponseBody.fromString('${jsonEncode({'type': 'reply', 'result': {'success': true, 'reply': 'Approved'}})}\n',
            200, headers: {'content-type': ['application/x-ndjson']})));
      }));
      final replies = <Map<String, dynamic>>[];
      await expectLater(ChatApiService(ApiClient(dio: dio)).sendChat(
        studentId: 'student', message: 'Hi', conversationId: 'conv-student',
        onDelta: (_) {}, prepareVoice: prepareVoice, onReply: replies.add,
      ), throwsA(predicate((error) => error.toString().contains(prepareVoice ? 'interrupted' : 'invalid response'))));
      expect(replies, hasLength(prepareVoice ? 1 : 0));
    });
  }

  for (final prepareVoice in [false, true]) {
  test('native Stop interrupts pending ${prepareVoice ? 'opening audio' : 'text'}', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final dio = Dio(BaseOptions(baseUrl: 'http://127.0.0.1:${server.port}'));
    final token = CancelToken();
    addTearDown(() async {
      dio.close(force: true);
      await server.close(force: true);
    });
    server.listen((request) {
      final response = request.response;
      response.headers.set(
        HttpHeaders.contentTypeHeader,
        'application/x-ndjson',
      );
      response.bufferOutput = false;
      response.write(prepareVoice
          ? '{"type":"reply","result":{"success":true,"reply":"Approved hint."},"voicePending":true}\n'
          : '{"type":"delta","text":"First words"}\n');
      response.done
          .then<void>((_) {})
          .onError<SocketException>((error, stack) {
            expect(token.isCancelled, isTrue);
          })
          .onError<HttpException>((error, stack) {
            expect(token.isCancelled, isTrue);
          });
    });
    final first = Completer<void>();
    final request = ChatApiService(ApiClient(dio: dio)).sendChat(
      studentId: 'student',
      message: 'Hi',
      conversationId: 'conv-student',
      cancelToken: token,
      onDelta: prepareVoice ? (_) {} : (_) => first.complete(),
      prepareVoice: prepareVoice,
      onReply: (_) => first.complete(),
    );
    await first.future.timeout(const Duration(seconds: 2));
    final stopped = expectLater(
      request.timeout(const Duration(seconds: 2)),
      throwsA(
        isA<DioException>().having(CancelToken.isCancel, 'cancelled', isTrue),
      ),
    );
    token.cancel();
    await stopped;
  });
  }

  test(
    'chat deltas arrive before completion and diagnostics finish only after decoding',
    () async {
      final source = StreamController<Uint8List>();
      final dio = Dio();
      final logs = <String>[];
      addTearDown(() => dio.close());
      final client = ApiClient(
        dio: dio,
        diagnostics: PerformanceDiagnostics(enabled: true, log: logs.add),
      )..authToken = 'fixture-token';
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            expect(options.path, '/chat/stream');
            expect(options.headers['Authorization'], 'Bearer fixture-token');
            expect(
              options.data['conversationId'],
              'conv-student:subject-science:lesson-unit',
            );
            handler.resolve(
              Response(
                requestOptions: options,
                statusCode: 200,
                data: ResponseBody(
                  source.stream,
                  200,
                  headers: {
                    'content-type': ['application/x-ndjson'],
                  },
                ),
              ),
              true,
            );
          },
        ),
      );
      final first = Completer<void>();
      final deltas = <String>[];
      var completed = false;
      final request = ChatApiService(client)
          .sendChat(
            studentId: 'student',
            message: 'Explain plants',
            conversationId: 'conv-student:subject-science:lesson-unit',
            lessonId: 'unit',
            onDelta: (text) {
              deltas.add(text);
              first.complete();
            },
          )
          .then((data) {
            completed = true;
            return data;
          });
      final bytes = utf8.encode(
        '${jsonEncode({'type': 'delta', 'text': 'Leaves \u{1f331}'})}\n',
      );
      for (final byte in bytes) {
        source.add(Uint8List.fromList([byte]));
      }
      await first.future;
      expect(deltas, ['Leaves \u{1f331}']);
      expect(completed, isFalse);
      expect(logs, isEmpty);
      source.add(
        Uint8List.fromList(
          utf8.encode(
            '${jsonEncode({
              'type': 'done',
              'result': {
                'success': true,
                'reply': 'Final answer',
                'followups': ['Explain again'],
                'speechLanguage': 'en-US',
              },
            })}\n',
          ),
        ),
      );
      await source.close();
      final result = await request;
      expect(result['reply'], 'Final answer');
      expect(result['followups'], ['Explain again']);
      expect(jsonDecode(logs.single)['outcome'], 'success');
      expect(logs.single.contains('Leaves'), isFalse);
    },
  );

  test(
    'truncated and failed chat streams do not return a successful answer',
    () async {
      for (final (text, message) in [
        ('{"type":"delta","text":"Partial"}\n', 'interrupted'),
        ('{"type":"unknown"}\n', 'invalid response'),
        (
          '{"type":"error","error":"Review unavailable"}\n',
          'Review unavailable',
        ),
      ]) {
        final dio = Dio();
        addTearDown(() => dio.close());
        dio.interceptors.add(
          InterceptorsWrapper(
            onRequest: (options, handler) {
              handler.resolve(
                Response(
                  requestOptions: options,
                  statusCode: 200,
                  data: ResponseBody.fromString(
                    text,
                    200,
                    headers: {
                      'content-type': ['application/x-ndjson'],
                    },
                  ),
                ),
              );
            },
          ),
        );
        await expectLater(
          ChatApiService(ApiClient(dio: dio)).sendChat(
            studentId: 'student',
            message: 'Hi',
            conversationId: 'conv-student',
            onDelta: (_) {},
          ),
          throwsA(predicate((error) => error.toString().contains(message))),
        );
      }
    },
  );

  test('streaming authorization errors preserve the server notice', () async {
    final dio = Dio();
    addTearDown(() => dio.close());
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          handler.reject(
            DioException(
              requestOptions: options,
              type: DioExceptionType.badResponse,
              response: Response(
                requestOptions: options,
                statusCode: 403,
                data: ResponseBody.fromString(
                  '{"message":"Sam is unavailable during this exam."}',
                  403,
                  headers: {
                    'content-type': ['application/json'],
                  },
                ),
              ),
            ),
          );
        },
      ),
    );
    await expectLater(
      ChatApiService(ApiClient(dio: dio)).sendChat(
        studentId: 'student',
        message: 'Hi',
        conversationId: 'conv-student',
        onDelta: (_) {},
      ),
      throwsA(
        predicate(
          (error) =>
              error.toString().contains('Sam is unavailable during this exam.'),
        ),
      ),
    );
  });

  test('invalid stream encoding reports an actionable error', () async {
    final dio = Dio();
    addTearDown(() => dio.close());
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          handler.resolve(
            Response(
              requestOptions: options,
              statusCode: 200,
              data: ResponseBody.fromBytes(
                [0xff, 10],
                200,
                headers: {
                  'content-type': ['application/x-ndjson'],
                },
              ),
            ),
          );
        },
      ),
    );
    await expectLater(
      ChatApiService(ApiClient(dio: dio)).sendChat(
        studentId: 'student',
        message: 'Hi',
        conversationId: 'conv-student',
        onDelta: (_) {},
      ),
      throwsA(
        predicate(
          (error) => error.toString().contains(
            'invalid response stream. Please retry.',
          ),
        ),
      ),
    );
  });

  test('Stop during a stream cannot accept a queued completion', () async {
    final dio = Dio();
    final token = CancelToken();
    final logs = <String>[];
    addTearDown(() => dio.close());
    final client = ApiClient(
      dio: dio,
      diagnostics: PerformanceDiagnostics(enabled: true, log: logs.add),
    );
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          handler.resolve(
            Response(
              requestOptions: options,
              statusCode: 200,
              data: ResponseBody.fromString(
                '{"type":"delta","text":"Partial"}\n{"type":"done","result":{"success":true,"reply":"Late answer"}}\n',
                200,
                headers: {
                  'content-type': ['application/x-ndjson'],
                },
              ),
            ),
            true,
          );
        },
      ),
    );
    await expectLater(
      ChatApiService(client).sendChat(
        studentId: 'student',
        message: 'Hi',
        conversationId: 'conv-student',
        cancelToken: token,
        onDelta: (_) => token.cancel(),
      ),
      throwsA(
        isA<DioException>().having(CancelToken.isCancel, 'cancelled', isTrue),
      ),
    );
    expect(jsonDecode(logs.single)['outcome'], 'cancelled');
  });

  test('a cancelled HTTP stream error still finishes diagnostics', () async {
    final dio = Dio();
    final token = CancelToken();
    final logs = <String>[];
    addTearDown(() => dio.close());
    final client = ApiClient(
      dio: dio,
      diagnostics: PerformanceDiagnostics(enabled: true, log: logs.add),
    );
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          token.cancel();
          handler.reject(
            DioException(
              requestOptions: options,
              type: DioExceptionType.cancel,
              response: Response(
                requestOptions: options,
                statusCode: 200,
                data: ResponseBody.fromString('', 200),
              ),
            ),
            true,
          );
        },
      ),
    );
    await expectLater(
      ChatApiService(client).sendChat(
        studentId: 'student',
        message: 'Hi',
        conversationId: 'conv-student',
        cancelToken: token,
        onDelta: (_) {},
      ),
      throwsA(
        isA<DioException>().having(CancelToken.isCancel, 'cancelled', isTrue),
      ),
    );
    expect(jsonDecode(logs.single)['outcome'], 'cancelled');
  });

  test(
    'chat cancellation is passed through instead of reported as a connection error',
    () async {
      final dio = Dio();
      addTearDown(() => dio.close());
      final token = CancelToken()..cancel();
      await expectLater(
        ChatApiService(ApiClient(dio: dio)).sendChat(
          studentId: 'student',
          message: 'Hi',
          conversationId: 'conv-student',
          cancelToken: token,
        ),
        throwsA(
          isA<DioException>().having(CancelToken.isCancel, 'cancelled', isTrue),
        ),
      );
    },
  );

  test(
    'teacher chat preserves its actor, conversation and unit contract',
    () async {
      final dio = Dio();
      addTearDown(() => dio.close());
      final requests = <RequestOptions>[];
      final client = ApiClient(dio: dio)..authToken = 'fixture-token';
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            requests.add(options);
            handler.resolve(
              Response(
                requestOptions: options,
                statusCode: 200,
                data: options.method == 'GET'
                    ? {'success': true, 'messages': []}
                    : {
                        'success': true,
                        'reply': 'A worked solution.',
                        'followups': [],
                      },
              ),
            );
          },
        ),
      );
      final service = ChatApiService(client);
      const actor = 'teacher-fixture';
      const conversation =
          'conv-teacher-fixture:subject-mathematics:lesson-unit';
      final response = await service.sendChat(
        studentId: actor,
        message: 'Explain fractions',
        conversationId: conversation,
        lessonId: 'unit',
        lessonSubject: 'Mathematics',
      );
      await service.getChatHistory(actor, conversation);
      expect(response['reply'], 'A worked solution.');
      expect(requests[0].data['studentId'], actor);
      expect(requests[0].data['conversationId'], conversation);
      expect(requests[0].data['lessonId'], 'unit');
      expect(requests[0].headers['Authorization'], 'Bearer fixture-token');
      expect(requests[1].queryParameters['studentId'], actor);
      expect(requests[1].queryParameters['conversationId'], conversation);
    },
  );

  test(
    'chat connection errors show actionable text rather than raw XMLHttpRequest details',
    () async {
      final dio = Dio();
      addTearDown(() => dio.close());
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            handler.reject(
              DioException(
                requestOptions: options,
                type: DioExceptionType.connectionError,
                message:
                    'XMLHttpRequest onError callback was called. CORS preflight details.',
              ),
            );
          },
        ),
      );
      final service = ChatApiService(ApiClient(dio: dio));
      await expectLater(
        service.sendChat(
          studentId: 'teacher-fixture',
          message: 'Hi',
          conversationId: 'conv-teacher-fixture',
        ),
        throwsA(
          predicate(
            (error) =>
                error.toString().contains(
                  'Unable to connect to the AI service',
                ) &&
                !error.toString().contains('XMLHttpRequest'),
          ),
        ),
      );
    },
  );

  test(
    'chat reports server authorization messages and unexpected HTML responses clearly',
    () async {
      final dio = Dio();
      addTearDown(() => dio.close());
      var htmlResponse = false;
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            if (htmlResponse) {
              handler.resolve(
                Response(
                  requestOptions: options,
                  statusCode: 200,
                  data: '<html>Unavailable</html>',
                ),
              );
            } else {
              handler.reject(
                DioException(
                  requestOptions: options,
                  type: DioExceptionType.badResponse,
                  response: Response(
                    requestOptions: options,
                    statusCode: 403,
                    data: {
                      'message':
                          'This unit is not available to your teacher account.',
                      'error': 'Forbidden',
                    },
                  ),
                ),
              );
            }
          },
        ),
      );
      final service = ChatApiService(ApiClient(dio: dio));
      await expectLater(
        service.sendChat(
          studentId: 'teacher-fixture',
          message: 'Hi',
          conversationId: 'conv-teacher-fixture',
        ),
        throwsA(
          predicate(
            (error) => error.toString().contains(
              'not available to your teacher account',
            ),
          ),
        ),
      );
      htmlResponse = true;
      await expectLater(
        service.sendChat(
          studentId: 'teacher-fixture',
          message: 'Hi',
          conversationId: 'conv-teacher-fixture',
        ),
        throwsA(
          predicate(
            (error) => error.toString().contains('unexpected response'),
          ),
        ),
      );
    },
  );
}
