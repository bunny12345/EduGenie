import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';

void main() {
  test('chat cancellation is passed through instead of reported as a connection error', () async {
    final dio = Dio();
    addTearDown(() => dio.close());
    final token = CancelToken()..cancel();
    await expectLater(
      ChatApiService(ApiClient(dio: dio)).sendChat(
        studentId: 'student', message: 'Hi', conversationId: 'conv-student', cancelToken: token,
      ),
      throwsA(isA<DioException>().having(CancelToken.isCancel, 'cancelled', isTrue)),
    );
  });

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
