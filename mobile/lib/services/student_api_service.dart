import 'package:dio/dio.dart';
import 'dart:math';

import '../models/calendar_event.dart';
import '../models/dashboard.dart';
import '../models/flashcard_models.dart';
import '../models/game_catalog_entry.dart';
import '../models/homework_item.dart';
import '../models/learning_score.dart';
import '../models/library_resource.dart';
import '../models/visual_lesson.dart';
import '../models/orchard_data.dart';
import '../models/quiz_rush_models.dart';
import '../models/rewards_data.dart';
import '../models/report_card.dart';
import '../models/subject_score.dart';
import '../models/test_item.dart';
import 'api_client.dart';

/// Student-facing GET endpoints — mirrors `getDashboard`/`getHomework`/
/// `getProgress`/`getRewards` in `web/src/api.js`. Throws a plain
/// [Exception] on failure so Riverpod `FutureProvider`s surface it as
/// `AsyncError` automatically.
class StudentApiService {
  final ApiClient _client;
  final String _examClientId =
      '${DateTime.now().microsecondsSinceEpoch}-${Random.secure().nextInt(0x100000000)}';
  final Map<String, String> pendingExamIncidents = {};

  StudentApiService(this._client);

  Future<Map<String, dynamic>> getAttendance() => _get('/progress/attendance', const {});

  Future<Map<String, dynamic>> getLeaveRequests() => _get('/progress/leave', const {});

  Future<Map<String, dynamic>> getLeavePhoto(String leaveId) =>
      _get('/progress/leave/${Uri.encodeComponent(leaveId)}/photo', const {});

  Future<Map<String, dynamic>> submitLeaveRequest(Map<String, dynamic> body) =>
      _post('/progress/leave', body, preferMessage: true);

  Future<Map<String, dynamic>> getTimetable({String? date}) =>
      _get('/progress/timetable', {'date': ?date});

  Future<Map<String, dynamic>> _get(
    String path,
    Map<String, dynamic> query,
  ) async {
    try {
      final res = await _client.dio.get(path, queryParameters: query);
      final data = Map<String, dynamic>.from(res.data as Map);
      if (data['success'] == false) {
        throw Exception(data['error']?.toString() ?? '$path failed');
      }
      return data;
    } on DioException catch (e) {
      final data = e.response?.data;
      final msg = (data is Map && (data['error'] ?? data['message']) != null)
          ? (data['error'] ?? data['message']).toString()
          : (e.message ?? 'Network error');
      throw Exception(msg);
    }
  }

  Future<Map<String, dynamic>> _post(
    String path,
    Map<String, dynamic> body, {
    bool preferMessage = false,
  }) async {
    try {
      final res = await _client.dio.post(path, data: body);
      final data = Map<String, dynamic>.from(res.data as Map);
      if (data['success'] == false) {
        throw Exception(data['error']?.toString() ?? '$path failed');
      }
      return data;
    } on DioException catch (e) {
      final data = e.response?.data;
      final detail = data is Map
          ? (preferMessage ? data['message'] ?? data['error'] : data['error'] ?? data['message'])
          : null;
      final msg = detail != null
          ? detail.toString()
          : (e.message ?? 'Network error');
      throw Exception(msg);
    }
  }

  Future<DashboardData> getDashboard(String studentId) async {
    final json = await _get('/dashboard', {'studentId': studentId});
    return DashboardData.fromJson(json);
  }

  /// Today's personalised 6:30 PM / 9:00 PM push messages + preferences.
  Future<Map<String, dynamic>> getNotificationPreview() =>
      _notificationSettings('preview');

  Future<Map<String, dynamic>> updateNotificationPreferences(Map<String, bool> prefs) =>
      _notificationSettings('preferences', method: 'PATCH', data: prefs);

  Future<Map<String, dynamic>> _notificationSettings(
    String path, {
    String method = 'GET',
    Map<String, bool>? data,
  }) async {
    final result = await _client.notificationRequest(path, method: method, data: data);
    if (result['success'] != true ||
        result['preferences'] is! Map<String, dynamic> ||
        (path == 'preview' && (result['summary'] is! Map<String, dynamic> || result['devices'] is! num))) {
      throw Exception('The notification service returned an unexpected response. Please try again later.');
    }
    return result;
  }

  /// Returns the server's result map; `success` is false with an `error` when nothing was delivered.
  Future<Map<String, dynamic>> sendTestNotification() =>
      _client.notificationRequest('test', method: 'POST');

  Future<List<HomeworkItem>> getHomework(String studentId) async {
    final json = await _get('/homework', {'studentId': studentId});
    final list = json['homework'] as List? ?? [];
    return list
        .map((h) => HomeworkItem.fromJson(Map<String, dynamic>.from(h as Map)))
        .toList();
  }

  Future<List<SubjectScore>> getProgress(
    String studentId, {
    String period = 'week',
  }) async {
    final json = await _get('/progress', {
      'studentId': studentId,
      'period': period,
    });
    final list = json['subjectScores'] as List? ?? [];
    return list
        .map((s) => SubjectScore.fromJson(Map<String, dynamic>.from(s as Map)))
        .toList();
  }

  Future<LearningScoreData> getLearningScore(String studentId) async {
    final json = await _get('/progress/learning-score', {
      'studentId': studentId,
    });
    return LearningScoreData.fromJson(json);
  }

  Future<RewardsData> getRewards(String studentId) async {
    final json = await _get('/rewards', {'studentId': studentId});
    return RewardsData.fromJson(json);
  }

  Future<List<TestItem>> getTests(
    String studentId, {
    String filter = 'upcoming',
  }) async {
    final json = await _get('/tests', {
      'studentId': studentId,
      'filter': filter,
    });
    final list = json['tests'] as List? ?? [];
    return list
        .map((t) => TestItem.fromJson(Map<String, dynamic>.from(t as Map)))
        .toList();
  }

  /// Released report cards for the signed-in student (plus the current top-3
  /// badge) — identity comes from the auth token server-side, no studentId is
  /// sent. Mirrors `getStudentReportCards()` in `web/src/api.js`.
  Future<ReportCardsData> getReportCards() async {
    final json = await _get('/progress/report-cards', const {});
    return ReportCardsData.fromJson(json);
  }

  /// Records that the rank celebration has played so it never replays —
  /// mirrors `markReportCardCelebrated(examId)` in `web/src/api.js`.
  Future<void> markReportCardCelebrated(String examId) async {
    await _post(
      '/progress/report-cards/${Uri.encodeComponent(examId)}/celebrated',
      const {},
    );
  }

  /// Text-only submission for this MVP pass — mirrors `submitHomework()` in
  /// web/src/api.js minus attachment uploads (deferred, see mobile-app-plan memory).
  Future<Map<String, dynamic>> submitHomeworkText(
    String homeworkId,
    String studentId,
    String answerText,
  ) {
    return _post('/homework/${Uri.encodeComponent(homeworkId)}/submit', {
      'studentId': studentId,
      'answers': {'summary': 'Completed in mobile app', 'text': answerText},
      'attachmentUrls': const [],
    });
  }

  /// Full submission incl. image attachments — mirrors `submitHomework()` in
  /// `web/src/api.js` exactly.
  Future<Map<String, dynamic>> submitHomework(
    String homeworkId,
    String studentId, {
    String? answerText,
    List<String> attachmentUrls = const [],
  }) {
    return _post('/homework/${Uri.encodeComponent(homeworkId)}/submit', {
      'studentId': studentId,
      'answers': {'summary': 'Completed in mobile app', 'text': answerText},
      'attachmentUrls': attachmentUrls,
      'attachmentUrl': attachmentUrls.isNotEmpty ? attachmentUrls.first : null,
    });
  }

  /// Uploads one image (base64 data URL) — mirrors `uploadHomeworkImage()` in
  /// `web/src/api.js`. Returns the hosted URL.
  Future<String> uploadHomeworkImage({
    required String fileName,
    required String mimeType,
    required String dataUrl,
  }) async {
    final json = await _post('/homework/upload', {
      'fileName': fileName,
      'mimeType': mimeType,
      'data': dataUrl,
    });
    return json['url']?.toString() ?? '';
  }

  /// Returns `{attemptId, questions: [...]}` — see `start()` in
  /// `backend/src/controllers/tests.controller.ts`.
  Future<Map<String, dynamic>> startTest(String testId, String studentId) {
    return _post('/tests/${Uri.encodeComponent(testId)}/start', {
      'studentId': studentId,
      'clientId': _examClientId,
    });
  }

  /// `answers` is `{questionId: selectedOptionIndex}`. Returns
  /// `{score, feedback, perQuestionFeedback}`.
  Future<Map<String, dynamic>> submitTestAttempt(
    String attemptId,
    String studentId,
    Map<String, int> answers,
  ) {
    return _post('/tests/attempts/${Uri.encodeComponent(attemptId)}/submit', {
      'studentId': studentId,
      'answers': answers,
      'clientId': _examClientId,
    });
  }

  Future<Map<String, dynamic>> getExamAccess() =>
      _get('/tests/exam-access/current', {});

  Future<Map<String, dynamic>> controlExam(
    String attemptId, {
    required String action,
    String? reason,
    Map<String, int>? answers,
  }) => _post('/tests/attempts/${Uri.encodeComponent(attemptId)}/control', {
    'action': action,
    'clientId': _examClientId,
    'reason': ?reason,
    'answers': ?answers,
  });

  /// Question-by-question breakdown of the student's latest submitted
  /// attempt for a test — mirrors `getTestReview(testId, studentId)` in
  /// `web/src/api.js` / `GET /tests/:testId/review`. Used for the collapsed
  /// "Review" panel on an already-completed test.
  Future<Map<String, dynamic>> getTestReview(String testId, String studentId) {
    return _get('/tests/${Uri.encodeComponent(testId)}/review', {
      'studentId': studentId,
    });
  }

  Future<OrchardData> getOrchard(String studentId) async {
    final json = await _get('/orchard', {'studentId': studentId});
    return OrchardData.fromJson(json);
  }

  /// Single tree detail with its chapters (seeds) — mirrors `getOrchardTree()`
  /// in `web/src/api.js`.
  Future<OrchardTreeDetailData> getOrchardTree(
    String studentId,
    String subjectKey,
  ) async {
    final json = await _get('/orchard/${Uri.encodeComponent(subjectKey)}', {
      'studentId': studentId,
    });
    return OrchardTreeDetailData.fromJson(json);
  }

  /// Records a learning activity that drives tree growth — mirrors
  /// `recordOrchardActivity()` in `web/src/api.js`. Best-effort: callers
  /// should not block the main action on this.
  Future<Map<String, dynamic>> recordOrchardActivity({
    required String studentId,
    required String subjectKey,
    String? chapterId,
    required String activityType,
    bool? correct,
  }) {
    return _post('/orchard/activity', {
      'studentId': studentId,
      'subjectKey': subjectKey,
      'chapterId': ?chapterId,
      'activityType': activityType,
      'correct': ?correct,
    });
  }

  /// Completes a spaced-repetition retention review (week/month) — mirrors
  /// `completeOrchardReview()` in `web/src/api.js`.
  Future<Map<String, dynamic>> completeOrchardReview({
    required String studentId,
    required String chapterId,
    required String reviewType,
    required bool passed,
  }) {
    return _post('/orchard/review/complete', {
      'studentId': studentId,
      'chapterId': chapterId,
      'reviewType': reviewType,
      'passed': passed,
    });
  }

  Future<Map<String, dynamic>> checkInReward(String studentId) {
    return _post('/rewards/checkin', {'studentId': studentId});
  }

  Future<List<CalendarEvent>> getCalendar(String studentId) async {
    final json = await _get('/calendar', {'studentId': studentId});
    final list = json['events'] as List? ?? [];
    return list
        .map((e) => CalendarEvent.fromJson(Map<String, dynamic>.from(e as Map)))
        .toList();
  }

  Future<Map<String, dynamic>> createCalendarEvent(
    String studentId,
    String title,
    DateTime date,
  ) {
    final iso = date.toIso8601String();
    return _post('/calendar', {
      'studentId': studentId,
      'title': title,
      'start': iso,
      'end': iso,
      'type': 'study',
    });
  }

  /// Mirrors `updateCalendarEvent()` in `web/src/api.js` — `PATCH /calendar/:id`.
  Future<void> updateCalendarEvent(
    String eventId,
    String title,
    DateTime date,
  ) async {
    final iso = date.toIso8601String();
    try {
      await _client.dio.patch(
        '/calendar/${Uri.encodeComponent(eventId)}',
        data: {'title': title, 'start': iso, 'end': iso},
      );
    } on DioException catch (e) {
      throw Exception(e.message ?? 'updateCalendarEvent failed');
    }
  }

  Future<void> deleteCalendarEvent(String eventId, String studentId) async {
    try {
      await _client.dio.delete(
        '/calendar/${Uri.encodeComponent(eventId)}',
        queryParameters: {'studentId': studentId},
      );
    } on DioException catch (e) {
      throw Exception(e.message ?? 'deleteCalendarEvent failed');
    }
  }

  Future<List<LibraryResource>> getLibrary({
    String topic = '',
    int page = 1,
  }) async {
    final json = await _get('/library', {'topic': topic, 'page': page});
    final list = json['resources'] as List? ?? [];
    return list
        .map(
          (r) => LibraryResource.fromJson(Map<String, dynamic>.from(r as Map)),
        )
        .toList();
  }

  /// Visual Learning Units for the signed-in student (`GET /chat/visual-lessons`).
  Future<List<VisualUnit>> getVisualLessons() async {
    final json = await _get('/chat/visual-lessons', const {});
    return [
      for (final unit in json['units'] as List? ?? const [])
        if (unit is Map) VisualUnit.fromJson(Map<String, dynamic>.from(unit)),
    ];
  }

  Future<VisualVideo> getVisualVideo(String lessonId) async {
    final json = await _get('/chat/visual-lessons/${Uri.encodeComponent(lessonId)}', const {'multipart': '1'});
    return VisualVideo.fromJson(Map<String, dynamic>.from(json['video'] as Map? ?? const {}));
  }

  /// Mastery Path exam questions placed on the scenes that teach them.
  Future<VisualQuestions> getVisualQuestions(String lessonId) async =>
      VisualQuestions.fromJson(await _get('/chat/visual-lessons/${Uri.encodeComponent(lessonId)}/questions', const {}));

  Future<void> saveVisualProgress(String lessonId, {required int scene, bool completed = false}) =>
      _post('/chat/visual-lessons/${Uri.encodeComponent(lessonId)}/progress', {'scene': scene, 'completed': completed});

  Future<Map<String, dynamic>> getSettings(String studentId) =>
      _get('/settings', {'studentId': studentId});

  Future<Map<String, dynamic>> saveSettings(
    String studentId,
    Map<String, dynamic> prefs,
  ) {
    return _post('/settings', {'studentId': studentId, 'prefs': prefs});
  }

  Future<List<GameCatalogEntry>> getGamesCatalog() async {
    final json = await _get('/games', const {});
    final list = json['games'] as List? ?? [];
    return list
        .map(
          (g) => GameCatalogEntry.fromJson(Map<String, dynamic>.from(g as Map)),
        )
        .toList();
  }

  Future<List<FlashcardSubject>> getFlashcardOverview(String studentId) async {
    final json = await _get('/games/flashcards/overview', {
      'studentId': studentId,
    });
    final list = json['subjects'] as List? ?? [];
    return list
        .map(
          (s) => FlashcardSubject.fromJson(Map<String, dynamic>.from(s as Map)),
        )
        .toList();
  }

  Future<List<FlashcardCard>> getFlashcardCards(
    String studentId, {
    required String subject,
    String? deckId,
    String scope = 'all',
    String mode = 'review',
    int limit = 20,
  }) async {
    final json = await _get('/games/flashcards/cards', {
      'studentId': studentId,
      'subject': subject,
      'deckId': ?deckId,
      'scope': scope,
      'mode': mode,
      'limit': limit,
    });
    final list = json['cards'] as List? ?? [];
    return list
        .map((c) => FlashcardCard.fromJson(Map<String, dynamic>.from(c as Map)))
        .toList();
  }

  Future<FlashcardSchedule?> submitFlashcardReview(
    String flashcardId,
    String rating,
  ) async {
    final json = await _post('/games/flashcards/review', {
      'flashcardId': flashcardId,
      'rating': rating,
    });
    final schedule = json['schedule'];
    return schedule is Map
        ? FlashcardSchedule.fromJson(Map<String, dynamic>.from(schedule))
        : null;
  }

  Future<void> logGameSession(Map<String, dynamic> payload) =>
      _post('/games/session', payload);

  Future<Map<String, dynamic>> completeFlashcardChapter(
    String studentId,
    String deckId, {
    String? subjectKey,
    String? chapterTitle,
  }) {
    return _post('/games/flashcards/complete-chapter', {
      'studentId': studentId,
      'deckId': deckId,
      'subjectKey': ?subjectKey,
      'chapterTitle': ?chapterTitle,
    });
  }

  Future<List<QuizRushSubject>> getQuizRushOverview(String studentId) async {
    final json = await _get('/games/quiz-rush/overview', {
      'studentId': studentId,
    });
    final list = json['subjects'] as List? ?? [];
    return list
        .map(
          (s) => QuizRushSubject.fromJson(Map<String, dynamic>.from(s as Map)),
        )
        .toList();
  }

  Future<List<QuizRushQuestion>> getQuizRushQuestions(
    String studentId, {
    required String subject,
    String? deckId,
    String scope = 'all',
    int limit = 10,
  }) async {
    final json = await _get('/games/quiz-rush/questions', {
      'studentId': studentId,
      'subject': subject,
      'deckId': ?deckId,
      'scope': scope,
      'limit': limit,
    });
    final list = json['questions'] as List? ?? [];
    return list
        .map(
          (q) => QuizRushQuestion.fromJson(Map<String, dynamic>.from(q as Map)),
        )
        .toList();
  }
}
