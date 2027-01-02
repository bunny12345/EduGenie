import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';

import '../models/chat_message.dart';
import '../models/curriculum_lesson.dart';
import '../models/interactive_learning.dart';
import '../models/question_bank.dart';
import 'api_client.dart';
import '../utils/performance_diagnostics.dart';

class MasteryPathRequestError implements Exception {
  const MasteryPathRequestError(this.message, {required this.refresh});

  final String message;
  final bool refresh;

  @override
  String toString() => message;
}

/// AI Tutor chat + curriculum lessons — mirrors `sendChat`, `getChatHistory`
/// and `listCurriculumLessons` in `web/src/api.js`. Same conversationId
/// format, same lesson-context fields — do not diverge from the web contract.
class ChatApiService {
  final ApiClient _client;

  ChatApiService(this._client);

  Future<Map<String, dynamic>?> unitMasteryPath(String lessonId, {
    Map<String, dynamic>? action,
    CancelToken? cancelToken,
  }) async {
    final url = _masteryUrl(lessonId);
    try {
      var preparationPolls = 0;
      while (true) {
        _checkCancelled(cancelToken);
        final response = action == null
            ? await _client.dio.get<Map<String, dynamic>>(url, cancelToken: cancelToken)
            : await _client.dio.post<Map<String, dynamic>>(url, data: action, cancelToken: cancelToken);
        final data = response.data;
        if (data == null || data['success'] != true || !data.containsKey('path')) {
          throw StateError('Mastery Path returned an invalid response.');
        }
        if (action?['action'] != 'start' || data['preparing'] != true) {
          return data['path'] as Map<String, dynamic>?;
        }
        final pause = Future<void>.delayed(Duration(
          seconds: preparationPolls++ < 20 ? 3 : 10,
        ));
        if (cancelToken == null) {
          await pause;
        } else {
          await Future.any<void>([pause, cancelToken.whenCancel.then<void>((error) => throw error)]);
        }
      }
    } on DioException catch (error) {
      if (CancelToken.isCancel(error)) rethrow;
      throw MasteryPathRequestError(_errorMessage(error), refresh: error.response?.statusCode == 409);
    }
  }

  String _masteryUrl(String lessonId) => '/chat/mastery-path/${Uri.encodeComponent(lessonId)}?pathVersion=3';

  /// Question Bank "Teach me as a story" for one item of the current concept.
  /// Sends the version-less `{action: story, itemId}` body to the same endpoint
  /// as the other mastery actions and never changes the student's progress.
  Future<QuestionBankStory> unitMasteryStory(String lessonId, String itemId, {CancelToken? cancelToken}) async {
    try {
      final response = await _client.dio.post<Map<String, dynamic>>(
        _masteryUrl(lessonId),
        data: {'action': 'story', 'itemId': itemId},
        cancelToken: cancelToken,
      );
      final data = response.data;
      final story = data != null && data['success'] == true ? QuestionBankStory.tryParse(data['story'], itemId) : null;
      if (story == null) {
        throw const MasteryPathRequestError('Sam could not write this story right now. Please try again.', refresh: false);
      }
      return story;
    } on DioException catch (error) {
      if (CancelToken.isCancel(error)) rethrow;
      throw MasteryPathRequestError(_errorMessage(error), refresh: false);
    }
  }

  void _checkCancelled(CancelToken? token) {
    final error = token?.cancelError;
    if (error != null) throw error;
  }

  String _errorMessage(DioException e) {
    final data = e.response?.data;
    if (data is Map && data['message'] != null) return data['message'].toString();
    if (data is Map && data['error'] != null) return data['error'].toString();
    if (e.type == DioExceptionType.connectionError) {
      return 'Unable to connect to the AI service. Check your connection and try again.';
    }
    if (e.type == DioExceptionType.connectionTimeout ||
        e.type == DioExceptionType.receiveTimeout ||
        e.type == DioExceptionType.sendTimeout) {
      return 'The AI service took too long to respond. Please try again.';
    }
    return e.message ?? 'Network error';
  }

  Future<List<ChatMessage>> getChatHistory(String studentId, String conversationId) async {
    try {
      final res = await _client.dio.get('/chat/history', queryParameters: {
        'studentId': studentId,
        'conversationId': conversationId,
      });
      final body = res.data;
      if (body is! Map) {
        throw Exception('The AI service returned an unexpected response. Please try again.');
      }
      final data = Map<String, dynamic>.from(body);
      if (data['success'] == false) throw Exception(data['error']?.toString() ?? 'getChatHistory failed');
      final list = data['messages'] as List? ?? [];
      return list.map((m) => ChatMessage.fromJson(Map<String, dynamic>.from(m as Map))).toList();
    } on DioException catch (e) {
      throw Exception(_errorMessage(e));
    }
  }

  /// Returns `{reply, followups, conversationId, speechLanguage, speechSubject}` — see `handleMessage()` in
  /// `backend/src/chat/chat.service.ts`.
  Future<Map<String, dynamic>> sendChat({
    required String studentId,
    required String message,
    required String conversationId,
    List<Map<String, String>> recentMessages = const [],
    String? lessonId,
    String? lessonTitle,
    String? lessonSubject,
    List<String> imageDataUrls = const [],
    List<String> imageNames = const [],
    CancelToken? cancelToken,
    void Function(String)? onDelta,
    bool prepareVoice = false,
    void Function(Map<String, dynamic>)? onReply,
  }) async {
    Response<dynamic>? streamResponse;
    var outcome = PerformanceOutcome.error;
    try {
      final res = await _client.dio.post(onDelta == null ? '/chat' : '/chat/stream',
          cancelToken: cancelToken,
          options: onDelta == null ? null : Options(responseType: ResponseType.stream, headers: {'Accept': 'application/x-ndjson'}),
          data: {
        'studentId': studentId,
        'message': message,
        'personality': 'Friendly',
        'conversationId': conversationId,
        'recentMessages': recentMessages,
        'lessonId': lessonId,
        'lessonTitle': lessonTitle,
        'lessonSubject': lessonSubject,
        if (onDelta != null && prepareVoice) 'prepareVoice': true,
        if (imageDataUrls.isNotEmpty) 'imageDataUrl': imageDataUrls.first,
        if (imageDataUrls.isNotEmpty) 'imageDataUrls': imageDataUrls,
        if (imageNames.isNotEmpty) 'imageNames': imageNames,
      });
      streamResponse = onDelta == null ? null : res;
      final body = onDelta != null && res.data is ResponseBody
          ? await _readChatStream(res.data as ResponseBody, onDelta, cancelToken,
              prepareVoice: prepareVoice, onReply: onReply)
          : res.data;
      _checkCancelled(cancelToken);
      if (body is! Map) {
        throw Exception('The AI service returned an unexpected response. Please try again.');
      }
      final data = Map<String, dynamic>.from(body);
      if (data['success'] == false || data['reply'] == null) {
        throw Exception(data['error']?.toString() ?? data['message']?.toString() ?? 'Chat request failed');
      }
      outcome = PerformanceOutcome.success;
      return data;
    } on DioException catch (e) {
      final response = e.response;
      if (onDelta != null && response?.data is ResponseBody) streamResponse = response;
      _checkCancelled(cancelToken);
      if (CancelToken.isCancel(e)) rethrow;
      if (onDelta != null && response?.data is ResponseBody) {
        final data = await _readChatStream(response!.data as ResponseBody, (_) {}, cancelToken);
        throw Exception(data['error']?.toString() ?? data['message']?.toString() ?? _errorMessage(e));
      }
      throw Exception(_errorMessage(e));
    } on FormatException {
      _checkCancelled(cancelToken);
      if (onDelta == null) rethrow;
      throw Exception('The AI service returned an invalid response stream. Please retry.');
    } catch (_) {
      _checkCancelled(cancelToken);
      rethrow;
    } finally {
      if (streamResponse != null) {
        _client.finishStreamingResponse(streamResponse, cancelToken?.isCancelled == true ? PerformanceOutcome.cancelled : outcome);
      }
    }
  }

  Future<Map<String, dynamic>> _readChatStream(
    ResponseBody body, void Function(String) onDelta, CancelToken? cancelToken, {
    bool prepareVoice = false,
    void Function(Map<String, dynamic>)? onReply,
  }) async {
    if (!(body.headers['content-type']?.join(',') ?? '').contains('application/x-ndjson')) {
      final text = await utf8.decoder.bind(body.stream).join();
      if (!(body.headers['content-type']?.join(',') ?? '').contains('application/json')) {
        throw Exception('AI streaming is unavailable. Please check the backend deployment.');
      }
      dynamic data;
      try { data = jsonDecode(text); }
      on FormatException { throw Exception('The AI service returned an invalid response stream. Please retry.'); }
      if (data is! Map) throw Exception('The AI service returned an unexpected response. Please retry.');
      return Map<String, dynamic>.from(data);
    }
    var replyReceived = false;
    Map<String, dynamic> readResult(dynamic value) {
      if (value is! Map) throw Exception('The AI service returned an invalid response stream. Please retry.');
      final result = Map<String, dynamic>.from(value);
      if (result['success'] != true || result['reply'] is! String || (result['reply'] as String).trim().isEmpty) {
        throw Exception('The AI service returned an invalid response stream. Please retry.');
      }
      return result;
    }
    await for (final line in utf8.decoder.bind(body.stream).transform(const LineSplitter())) {
      _checkCancelled(cancelToken);
      if (line.trim().isEmpty) continue;
      if (line.length > (prepareVoice ? 512 : 64) * 1024) throw Exception('The AI response stream is too large. Please retry.');
      dynamic event;
      try { event = jsonDecode(line); }
      on FormatException { throw Exception('The AI service returned an invalid response stream. Please retry.'); }
      if (event is! Map) throw Exception('The AI service returned an invalid response stream. Please retry.');
      if (event['type'] == 'error') throw Exception(event['error']?.toString() ?? 'Sam could not finish the reply. Please retry.');
      if (event['type'] == 'delta' && event['text'] is String && !replyReceived) {
        onDelta(event['text'] as String);
      } else if (event['type'] == 'reply' && prepareVoice && !replyReceived) {
        final result = readResult(event['result']);
        replyReceived = true;
        onReply?.call(result);
      } else if (event['type'] == 'done' && event['result'] is Map) {
        return readResult(event['result']);
      } else {
        throw Exception('The AI service returned an invalid response stream. Please retry.');
      }
    }
    _checkCancelled(cancelToken);
    throw Exception("Sam's reply was interrupted. Please retry.");
  }

  /// Home-page and video "Quick Sam" — mirrors the streaming `sendQuickSamChat`
  /// in `web/src/api.js`. The stream's keep-alives stop a long answer hitting
  /// the receive timeout, and [onDelta] shows words as Sam writes them.
  /// The backend stores nothing. Returns `{reply, followups, subjects}`.
  Future<Map<String, dynamic>> sendQuickChat({
    required String studentId,
    required String message,
    List<Map<String, String>> recentMessages = const [],
    CancelToken? cancelToken,
    String? homeworkId,
    Map<String, Object>? video,
    void Function(String)? onDelta,
  }) async {
    Response<dynamic>? streamResponse;
    var outcome = PerformanceOutcome.error;
    try {
      final res = await _client.dio.post('/chat/quick-stream',
          cancelToken: cancelToken,
          options: Options(responseType: ResponseType.stream, headers: {'Accept': 'application/x-ndjson'}),
          data: {
        'studentId': studentId,
        'message': message,
        'recentMessages': recentMessages,
        'homeworkId': ?homeworkId,
        'video': ?video,
      });
      streamResponse = res;
      // Without prepared voice the server still sends the approved reply frame before `done`.
      final data = await _readChatStream(res.data as ResponseBody, onDelta ?? (_) {}, cancelToken, prepareVoice: true);
      _checkCancelled(cancelToken);
      if (data['success'] == false || data['reply'] == null) {
        throw Exception(data['error']?.toString() ?? 'Sam could not answer right now');
      }
      outcome = PerformanceOutcome.success;
      return data;
    } on DioException catch (e) {
      _checkCancelled(cancelToken);
      final response = e.response;
      if (response?.data is ResponseBody) {
        streamResponse = response;
        final data = await _readChatStream(response!.data as ResponseBody, (_) {}, cancelToken);
        throw Exception(data['error']?.toString() ?? data['message']?.toString() ?? _errorMessage(e));
      }
      throw Exception(_errorMessage(e));
    } finally {
      if (streamResponse != null) {
        _client.finishStreamingResponse(streamResponse, cancelToken?.isCancelled == true ? PerformanceOutcome.cancelled : outcome);
      }
    }
  }

  Future<List<CurriculumLesson>> listLessons({String? subject}) async {
    try {
      final res = await _client.dio.get('/curriculum/lessons', queryParameters: {
        if (subject != null && subject.isNotEmpty) 'subject': subject,
      });
      final data = Map<String, dynamic>.from(res.data as Map);
      if (data['success'] == false) throw Exception(data['error']?.toString() ?? 'listCurriculumLessons failed');
      final list = data['lessons'] as List? ?? [];
      return list.map((l) => CurriculumLesson.fromJson(Map<String, dynamic>.from(l as Map))).toList();
    } on DioException catch (e) {
      throw Exception(_errorMessage(e));
    }
  }

  Future<Map<String, dynamic>> _post(String path, Map<String, dynamic> body, {CancelToken? cancelToken}) async {
    try {
      final res = await _client.dio.post(path, data: body, cancelToken: cancelToken);
      return Map<String, dynamic>.from(res.data as Map);
    } on DioException catch (e) {
      if (CancelToken.isCancel(e)) rethrow;
      throw Exception(_errorMessage(e));
    }
  }

  Future<CheckQuestion?> generateCheckQuestion({
    required String studentId,
    required String conversationId,
    String? lessonId,
    String? lessonTitle,
    String? lessonSubject,
  }) async {
    final data = await _post('/chat/check-question', {
      'studentId': studentId,
      'conversationId': conversationId,
      'lessonId': lessonId,
      'lessonTitle': lessonTitle,
      'lessonSubject': lessonSubject,
    });
    if (data['checkQuestion'] == null) return null;
    return CheckQuestion.fromJson(Map<String, dynamic>.from(data['checkQuestion'] as Map));
  }

  Future<Map<String, dynamic>> answerCheckQuestion(String studentId, Map<String, dynamic> payload) {
    return _post('/chat/answer-check', {'studentId': studentId, ...payload});
  }

  Future<ExplainBackEvaluation?> evaluateExplainBack(String studentId, Map<String, dynamic> payload) async {
    final data = await _post('/chat/explain-back', {'studentId': studentId, ...payload});
    if (data['evaluation'] == null) return null;
    return ExplainBackEvaluation.fromJson(Map<String, dynamic>.from(data['evaluation'] as Map));
  }

  Future<LessonStory?> generateLessonStory(String studentId, Map<String, dynamic> payload) async {
    final data = await _post('/chat/story/generate', {'studentId': studentId, ...payload});
    if (data['success'] == false) return null;
    return LessonStory.fromJson(data);
  }

  Future<void> completeLessonStory(String studentId, Map<String, dynamic> payload) {
    return _post('/chat/story/complete', {'studentId': studentId, ...payload});
  }

  Future<QuizRushSet?> generateQuizRush(String studentId, Map<String, dynamic> payload) async {
    final data = await _post('/chat/quiz-rush/generate', {'studentId': studentId, ...payload});
    if (data['success'] == false || (data['questions'] as List? ?? []).isEmpty) return null;
    return QuizRushSet.fromJson(data);
  }

  Future<Map<String, dynamic>> submitQuizRush(String studentId, Map<String, dynamic> payload) {
    return _post('/chat/quiz-rush/submit', {'studentId': studentId, ...payload});
  }

  Future<DueReviewNudge> getDueReviewNudge(String studentId, {String? subject}) async {
    try {
      final res = await _client.dio.get('/chat/due-review', queryParameters: {
        'studentId': studentId,
        if (subject != null && subject.isNotEmpty) 'subject': subject,
      });
      return DueReviewNudge.fromJson(Map<String, dynamic>.from(res.data as Map));
    } on DioException {
      return const DueReviewNudge();
    }
  }

  /// Returns a verified, originally phrased spoken explanation of the approved text.
  Future<Map<String, dynamic>> prepareSamSpeech(String text, String studentId, {required String targetLanguage, String subject = '', CancelToken? cancelToken}) {
    return _post('/chat/speech-script', {
      'text': text,
      'studentId': studentId,
      'targetLanguage': targetLanguage,
      'subject': subject,
    }, cancelToken: cancelToken);
  }

  /// Returns `{audioBase64, mimeType}` for local server-generated TTS.
  Future<Map<String, dynamic>> generateLocalTtsAudio(String text, String studentId, {String targetLanguage = 'en-US', String? voice, double speed = 1, String? format, String subject = '', bool speechPrepared = false, CancelToken? cancelToken}) {
    return _post('/chat/tts-audio', {
      'text': text,
      'targetLanguage': targetLanguage,
      'studentId': studentId,
      'voice': voice,
      'speed': speed,
      'format': ?format,
      'subject': subject,
      'speechPrepared': speechPrepared,
    }, cancelToken: cancelToken);
  }

  /// Same request as [generateLocalTtsAudio], but resolves with the raw MP3
  /// bytes as soon as the backend starts sending them.
  Future<Stream<Uint8List>> openTtsStream(String text, String studentId, {String targetLanguage = 'en-US', String? voice, double speed = 1, String subject = '', bool speechPrepared = false, CancelToken? cancelToken}) async {
    final Response<ResponseBody> res;
    try {
      res = await _client.dio.post<ResponseBody>('/chat/tts-stream',
        cancelToken: cancelToken,
        options: Options(responseType: ResponseType.stream, headers: {'Accept': 'audio/mpeg'}),
        data: {
          'text': text,
          'targetLanguage': targetLanguage,
          'studentId': studentId,
          'voice': voice,
          'speed': speed,
          'subject': subject,
          'speechPrepared': speechPrepared,
        });
    } on DioException catch (error) {
      final response = error.response;
      if (response?.data is ResponseBody) {
        _client.finishStreamingResponse(response!, CancelToken.isCancel(error) ? PerformanceOutcome.cancelled : PerformanceOutcome.error);
        unawaited((response.data as ResponseBody).stream.drain<void>().catchError((_) {}));
      }
      rethrow;
    }
    final body = res.data;
    final type = res.headers.value(Headers.contentTypeHeader) ?? '';
    _client.finishStreamingResponse(res, body != null && type.startsWith('audio/') ? PerformanceOutcome.success : PerformanceOutcome.error);
    if (body == null || !type.startsWith('audio/')) {
      unawaited(body?.stream.drain<void>().catchError((_) {}));
      throw StateError('Sam’s streamed voice is unavailable');
    }
    return body.stream;
  }

  /// Returns `{success, text}` — transcribed speech from a recorded clip.
  Future<Map<String, dynamic>> transcribeTutorAudio(String studentId, Map<String, dynamic> payload) {
    return _post('/chat/transcribe', {'studentId': studentId, ...payload});
  }
}
