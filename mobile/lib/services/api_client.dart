import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import '../config/env.dart';
import '../utils/performance_diagnostics.dart';
import 'tutor_stream_adapter.dart';

/// Thin Dio wrapper — single place that knows the base URL and injects the
/// bearer token. Mirrors `authHeaders()` in `web/src/api.js`.
class ApiClient {
  final Dio dio;
  final PerformanceDiagnostics diagnostics;

  /// Set by the session layer whenever the signed-in user's token changes.
  /// Mirrors `setRuntimeDevToken()` in web/src/api.js.
  String? authToken;

  ApiClient({Dio? dio, PerformanceDiagnostics? diagnostics})
      : diagnostics = diagnostics ?? PerformanceDiagnostics(),
        dio = dio ??
            Dio(
              BaseOptions(
                baseUrl: Env.apiBaseUrl,
                connectTimeout: const Duration(seconds: 20),
                receiveTimeout: const Duration(seconds: 30),
                contentType: 'application/json',
              ),
            ) {
    if (kIsWeb) {
      this.dio.httpClientAdapter = TutorStreamAdapter(this.dio.httpClientAdapter);
    }
    this.dio.interceptors.add(
          InterceptorsWrapper(
            onRequest: (options, handler) {
              final timer = this.diagnostics.start();
              if (timer != null) options.extra['academix.performance.timer'] = timer;
              final token = authToken;
              if (token != null && token.isNotEmpty) {
                options.headers['Authorization'] = 'Bearer $token';
              }
              handler.next(options);
            },
            onResponse: (response, handler) {
              if (response.data is ResponseBody) {
                handler.next(response);
                return;
              }
              _finishTiming(response.requestOptions, response,
                response.data is Map && response.data['success'] == false
                    ? PerformanceOutcome.error : PerformanceOutcome.success);
              handler.next(response);
            },
            onError: (error, handler) {
              if (error.response?.data is ResponseBody) {
                handler.next(error);
                return;
              }
              _finishTiming(error.requestOptions, error.response,
                CancelToken.isCancel(error) ? PerformanceOutcome.cancelled : PerformanceOutcome.error);
              handler.next(error);
            },
          ),
        );
  }

  void finishStreamingResponse(Response<dynamic> response, PerformanceOutcome outcome) {
    _finishTiming(response.requestOptions, response, outcome);
  }

  void _finishTiming(RequestOptions options, Response<dynamic>? response, PerformanceOutcome outcome) {
    final timer = options.extra.remove('academix.performance.timer');
    if (timer is! Stopwatch) return;
    final serverTiming = response?.headers['server-timing']?.join(', ') ?? '';
    final traceIds = response?.headers['x-performance-id'];
    final handlerMs = RegExp(r'(?:^|,)\s*handler;dur=([0-9.]+)').firstMatch(serverTiming)?.group(1);
    diagnostics.finish(timer, stage: PerformanceStage.apiResponse, outcome: outcome,
      group: PerformanceDiagnostics.apiGroup(options.path),
      traceId: traceIds != null && traceIds.length == 1 ? traceIds.single : null,
      handlerMs: handlerMs == null ? null : double.tryParse(handlerMs));
  }

  Future<Map<String, dynamic>> notificationRequest(
        String path, {
        String method = 'GET',
        Map<String, dynamic>? data,
  }) async {
        try {
          final response = await dio.request<dynamic>(
            '/notifications/$path',
            data: data,
            options: Options(method: method),
          );
          final body = response.data;
          if (body is! Map<String, dynamic> || body['success'] is! bool) {
            throw Exception('The notification service returned an unexpected response. Please try again later.');
          }
          return body;
        } on DioException catch (error) {
          final status = error.response?.statusCode;
          if (status == 401) {
            throw Exception('Sign in again to manage notifications.');
          }
          if (status == 403 || status == 404 || status == 405 || (status != null && status >= 500)) {
            throw Exception('The notification service is unavailable. Please try again later.');
          }
          throw Exception('Could not complete the notification request. Please try again.');
        }
  }
}
