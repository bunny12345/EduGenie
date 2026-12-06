import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:http/http.dart' as http;

/// BrowserClient uses Fetch; Dio's default browser adapter waits for XHR onLoad.
class TutorStreamAdapter implements HttpClientAdapter {
  final HttpClientAdapter _fallback;
  final http.Client _client;
  final _active = <Completer<void>>{};

  TutorStreamAdapter(this._fallback, {http.Client? client})
    : _client = client ?? http.Client();

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    if (options.path != '/chat/stream' ||
        options.responseType != ResponseType.stream) {
      return _fallback.fetch(options, requestStream, cancelFuture);
    }
    final abort = Completer<void>();
    _active.add(abort);
    void close() {
      _active.remove(abort);
      if (!abort.isCompleted) abort.complete();
    }

    final request = http.AbortableRequest(
      options.method,
      options.uri,
      abortTrigger: cancelFuture == null
          ? abort.future
          : Future.any([abort.future, cancelFuture]),
    )..followRedirects = options.followRedirects;
    for (final header in options.headers.entries) {
      if (header.key.toLowerCase() != Headers.contentLengthHeader) {
        request.headers[header.key] = header.value is Iterable
            ? (header.value as Iterable).join(', ')
            : header.value.toString();
      }
    }
    var handedOff = false;
    try {
      final bytes = BytesBuilder(copy: false);
      if (requestStream != null) {
        await for (final chunk in requestStream) {
          bytes.add(chunk);
        }
      }
      request.bodyBytes = bytes.takeBytes();
      var pending = _client.send(request);
      final connectTimeout = options.connectTimeout;
      if (connectTimeout != null && connectTimeout > Duration.zero) {
        pending = pending.timeout(
          connectTimeout,
          onTimeout: () {
            close();
            throw DioException.connectionTimeout(
              requestOptions: options,
              timeout: connectTimeout,
            );
          },
        );
      }
      final response = await pending;
      final body = ResponseBody(
        _read(response.stream, options, close),
        response.statusCode,
        statusMessage: response.reasonPhrase,
        isRedirect: response.isRedirect,
        headers: response.headers.map((key, value) => MapEntry(key, [value])),
        onClose: close,
      );
      handedOff = true;
      return body;
    } on http.RequestAbortedException catch (error) {
      throw DioException.requestCancelled(
        requestOptions: options,
        reason: error,
      );
    } on http.ClientException catch (error) {
      throw DioException.connectionError(
        requestOptions: options,
        reason: error.message,
        error: error,
      );
    } finally {
      if (!handedOff) close();
    }
  }

  Stream<Uint8List> _read(
    Stream<List<int>> incoming,
    RequestOptions options,
    void Function() close,
  ) async* {
    try {
      await for (final bytes in incoming) {
        yield Uint8List.fromList(bytes);
      }
    } on http.RequestAbortedException catch (error) {
      // Dio already publishes cancelError before cancelling this subscription.
      if (options.cancelToken?.isCancelled == true) return;
      throw DioException.requestCancelled(
        requestOptions: options,
        reason: error,
      );
    } on http.ClientException catch (error) {
      throw DioException.connectionError(
        requestOptions: options,
        reason: error.message,
        error: error,
      );
    } finally {
      close();
    }
  }

  @override
  void close({bool force = false}) {
    for (final abort in _active.toList()) {
      if (!abort.isCompleted) abort.complete();
    }
    _active.clear();
    _client.close();
    _fallback.close(force: force);
  }
}
