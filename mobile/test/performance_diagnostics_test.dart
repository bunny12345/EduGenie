import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/utils/performance_diagnostics.dart';

void main() {
  test(
    'client timing is opt-in and omits payloads, identities and headers',
    () async {
      final logs = <String>[];
      final dio = Dio();
      addTearDown(() => dio.close());
      final client = ApiClient(
        dio: dio,
        diagnostics: PerformanceDiagnostics(enabled: true, log: logs.add),
      )..authToken = 'private-token';
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) async {
            await Future<void>.delayed(const Duration(milliseconds: 25));
            handler.resolve(
              Response(
                requestOptions: options,
                statusCode: 200,
                headers: Headers.fromMap({
                  'server-timing': ['handler;dur=10.5, chat_model;dur=5'],
                  'x-performance-id': ['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'],
                }),
                data: {'success': false, 'error': 'private-error'},
              ),
              true,
            );
          },
        ),
      );
      final response = await client.dio.post(
        '/chat?studentId=private-user',
        data: {'message': 'private-message'},
      );
      expect(response.data['success'], isFalse);
      final record = jsonDecode(logs.single) as Map<String, dynamic>;
      expect(record['durationMs'], greaterThanOrEqualTo(20));
      expect(record['group'], 'chat');
      expect(record['outcome'], 'error');
      expect(record['handlerMs'], 10.5);
      expect(record['serverTraceId'], 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
      expect(logs.single.contains('private'), isFalse);
    },
  );

  test('disabled diagnostics do not log or change responses', () async {
    final logs = <String>[];
    final dio = Dio();
    addTearDown(() => dio.close());
    final client = ApiClient(
      dio: dio,
      diagnostics: PerformanceDiagnostics(enabled: false, log: logs.add),
    );
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          handler.resolve(
            Response(
              requestOptions: options,
              statusCode: 200,
              data: {'success': true},
            ),
            true,
          );
        },
      ),
    );
    expect((await client.dio.get('/dashboard/private-id')).data, {
      'success': true,
    });
    expect(logs, isEmpty);
  });

  test(
    'request errors and cancellation keep their semantics in timing output',
    () async {
      for (final type in [
        DioExceptionType.connectionError,
        DioExceptionType.cancel,
      ]) {
        final logs = <String>[];
        final dio = Dio();
        addTearDown(() => dio.close());
        final client = ApiClient(
          dio: dio,
          diagnostics: PerformanceDiagnostics(enabled: true, log: logs.add),
        );
        final failure = DioException(
          requestOptions: RequestOptions(path: '/chat'),
          type: type,
        );
        dio.interceptors.add(
          InterceptorsWrapper(
            onRequest: (options, handler) {
              handler.reject(failure.copyWith(requestOptions: options), true);
            },
          ),
        );
        await expectLater(
          client.dio.post('/chat'),
          throwsA(
            isA<DioException>().having((error) => error.type, 'type', type),
          ),
        );
        expect(
          (jsonDecode(logs.single) as Map)['outcome'],
          type == DioExceptionType.cancel ? 'cancelled' : 'error',
        );
      }
    },
  );
}
