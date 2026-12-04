import 'package:dio/dio.dart';

import '../models/learning_score.dart';
import 'api_client.dart';

/// Teacher-facing GET endpoints — mirrors the teacher calls in `web/src/api.js`.
class TeacherApiService {
  final ApiClient _client;
  final _pendingStudents = <(String?, String, String), Future<List<Map<String, dynamic>>>>{};

  TeacherApiService(this._client);

  Future<Map<String, dynamic>> getTimetable({String? className, String? date}) =>
      _timetableRequest(query: {'className': ?className, 'date': ?date});

  Future<void> saveTimetable(Map<String, dynamic> body) async {
    await _timetableRequest(body: body);
  }

  Future<Map<String, dynamic>> _timetableRequest({
    Map<String, dynamic>? query,
    Map<String, dynamic>? body,
  }) async {
    try {
      final response = body == null
          ? await _client.dio.get('/teacher/timetable', queryParameters: query)
          : await _client.dio.post('/teacher/timetable', data: body);
      final data = Map<String, dynamic>.from(response.data as Map);
      if (data['success'] != true) {
        throw Exception(data['message'] ?? data['error'] ?? 'Could not load the timetable.');
      }
      return data;
    } on DioException catch (error) {
      final data = error.response?.data;
      throw Exception(data is Map
          ? data['message'] ?? data['error'] ?? 'The timetable is unavailable.'
          : 'The timetable is unavailable.');
    }
  }

  Future<Map<String, dynamic>> getAttendance({String? className, String? date}) =>
      _get('/teacher/attendance', {
        'className': ?className,
        'date': ?date,
      });

  Future<Map<String, dynamic>> getLeavePhoto(String leaveId) =>
      _get('/teacher/attendance/leave/${Uri.encodeComponent(leaveId)}/photo', const {});

  Future<void> saveAttendance({
    required String className,
    required String date,
    required bool saved,
    required List<Map<String, Object>> entries,
    List<String> leaveIds = const [],
  }) async {
    try {
      final response = await _client.dio.post('/teacher/attendance', data: {
        'className': className, 'date': date, 'saved': saved, 'entries': entries, 'leaveIds': leaveIds,
      });
      final data = response.data;
      if (data is! Map || data['success'] != true) {
        throw Exception('Could not confirm that attendance was saved.');
      }
    } on DioException catch (error) {
      final data = error.response?.data;
      throw Exception(data is Map
          ? data['message'] ?? 'Could not save attendance.'
          : 'Could not save attendance.');
    }
  }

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
      final msg = (data is Map && data['error'] != null)
          ? data['error'].toString()
          : (e.message ?? 'Network error');
      throw Exception(msg);
    }
  }

  Future<Map<String, dynamic>> _post(
    String path,
    Map<String, dynamic> body,
  ) async {
    try {
      final res = await _client.dio.post(path, data: body);
      final data = Map<String, dynamic>.from(res.data as Map);
      if (data['success'] == false) {
        throw Exception(data['error']?.toString() ?? '$path failed');
      }
      return data;
    } on DioException catch (e) {
      final data = e.response?.data;
      final msg = (data is Map && data['error'] != null)
          ? data['error'].toString()
          : (e.message ?? 'Network error');
      throw Exception(msg);
    }
  }

  Future<void> _delete(String path) async {
    try {
      await _client.dio.delete(path);
    } on DioException catch (e) {
      final data = e.response?.data;
      final msg = (data is Map && data['error'] != null)
          ? data['error'].toString()
          : (e.message ?? 'Network error');
      throw Exception(msg);
    }
  }

  Future<Map<String, dynamic>> _patch(
    String path,
    Map<String, dynamic> body,
  ) async {
    try {
      final res = await _client.dio.patch(path, data: body);
      final data = Map<String, dynamic>.from(res.data as Map);
      if (data['success'] == false) {
        throw Exception(data['error']?.toString() ?? '$path failed');
      }
      return data;
    } on DioException catch (e) {
      final data = e.response?.data;
      final msg = (data is Map && data['error'] != null)
          ? data['error'].toString()
          : (e.message ?? 'Network error');
      throw Exception(msg);
    }
  }

  /// Distinct, sorted class names across this teacher's students — mirrors
  /// `allKnownClasses` (built from `getTeacherStudents`) in `TeacherDashboard.jsx`.
  Future<List<String>> getClassOptions() async {
    final list = await getStudents();
    final classes = <String>{};
    for (final entry in list) {
      final className = entry['className']?.toString().trim() ?? '';
      if (className.isNotEmpty) classes.add(className);
    }
    final sorted = classes.toList()..sort();
    return sorted;
  }

  /// `{id, name, className, email}` list, optionally filtered — mirrors
  /// `getTeacherStudents({q, className})` in `web/src/api.js`.
  Future<List<Map<String, dynamic>>> getStudents({
    String search = '',
    String className = '',
  }) async {
    final query = search.trim();
    final filter = className.toLowerCase() == 'all' ? '' : className.trim();
    final key = (_client.authToken, query, filter);
    final existing = _pendingStudents[key];
    if (existing != null) return existing;
    final request = () async {
      final json = await _get('/teacher/students', {
        if (query.isNotEmpty) 'q': query,
        if (filter.isNotEmpty) 'className': filter,
      });
      final list = json['students'] as List? ?? [];
      return list.map((s) => Map<String, dynamic>.from(s as Map)).toList();
    }();
    _pendingStudents[key] = request;
    try {
      return await request;
    } finally {
      _pendingStudents.remove(key);
    }
  }

  /// One student's full homework list with status/grade/attempt info —
  /// mirrors `getTeacherStudentHomework(studentId)` in `web/src/api.js`.
  Future<List<Map<String, dynamic>>> getStudentHomework(
    String studentId,
  ) async {
    final json = await _get(
      '/teacher/students/${Uri.encodeComponent(studentId)}/homework',
      const {},
    );
    final list = json['homework'] as List? ?? [];
    return list.map((h) => Map<String, dynamic>.from(h as Map)).toList();
  }

  /// Grades one homework submission — mirrors `gradeTeacherHomework(hwId, payload)`
  /// in `web/src/api.js` / `POST /teacher/homework/:hwId/grade`.
  Future<Map<String, dynamic>> gradeHomework(
    String hwId, {
    int? grade,
    String? feedback,
  }) {
    return _post('/teacher/homework/${Uri.encodeComponent(hwId)}/grade', {
      'status': 'graded',
      'grade': grade,
      'feedback': feedback,
    });
  }

  /// AI-suggested score + feedback for one submission (teacher still reviews
  /// and submits manually) — mirrors `aiGradeTeacherHomework(hwId)` in
  /// `web/src/api.js` / `POST /teacher/homework/:hwId/ai-grade`.
  Future<Map<String, dynamic>> aiGradeHomework(String hwId) {
    return _post(
      '/teacher/homework/${Uri.encodeComponent(hwId)}/ai-grade',
      const {},
    );
  }

  /// One student's progress for the teacher's own subject — same shape as one
  /// entry of the student portal's Learning Score `subjects[]`, scoped down to
  /// the teacher's subject — mirrors `getTeacherStudentSubjectProgress(studentId)`
  /// in `web/src/api.js`.
  Future<Map<String, dynamic>?> getStudentSubjectProgress(
    String studentId,
  ) async {
    final json = await _get(
      '/teacher/students/${Uri.encodeComponent(studentId)}/subject-progress',
      const {},
    );
    final subject = json['subject'];
    return subject is Map ? Map<String, dynamic>.from(subject) : null;
  }

  /// The student's full "My Learning Report" (every subject, same as what the
  /// student sees on their own Progress page) — mirrors
  /// `getTeacherStudentLearningScore(studentId)` in `web/src/api.js` /
  /// `GET /teacher/students/:id/learning-score`.
  Future<LearningScoreData> getStudentLearningScore(String studentId) async {
    final json = await _get(
      '/teacher/students/${Uri.encodeComponent(studentId)}/learning-score',
      const {},
    );
    return LearningScoreData.fromJson(json);
  }

  // ── Report cards ────────────────────────────────────────────────────────

  /// Exam templates for a class, each already summarized with per-subject
  /// completion counts — mirrors `getReportCardExams(className)` in
  /// `web/src/api.js`.
  Future<Map<String, dynamic>> getReportCardExams(String className) {
    return _get('/teacher/report-cards/exams', {'className': className});
  }

  Future<Map<String, dynamic>> createReportCardExam({
    required String className,
    required String name,
    num maxMarks = 100,
  }) {
    return _post('/teacher/report-cards/exams', {
      'className': className,
      'name': name,
      'maxMarks': maxMarks,
    });
  }

  Future<Map<String, dynamic>> updateReportCardExam(
    String examId, {
    String? name,
    num? maxMarks,
  }) {
    return _patch(
      '/teacher/report-cards/exams/${Uri.encodeComponent(examId)}',
      {'name': ?name, 'maxMarks': ?maxMarks},
    );
  }

  /// Returns `{exam, subject, canEdit, students: [{id,name,marks,remarks}]}` —
  /// `students` always lists the whole class roster, with `marks` null for
  /// anyone this teacher hasn't entered yet.
  Future<Map<String, dynamic>> getReportCardMarks(String examId) {
    return _get(
      '/teacher/report-cards/exams/${Uri.encodeComponent(examId)}/marks',
      const {},
    );
  }

  /// `entries` is a list of `{studentId, marks, remarks}` — `marks` may be an
  /// empty string to clear a previously saved value. The server always
  /// resolves the subject from the signed-in teacher, never from the client.
  Future<Map<String, dynamic>> saveReportCardMarks(
    String examId,
    List<Map<String, dynamic>> entries,
  ) {
    return _post(
      '/teacher/report-cards/exams/${Uri.encodeComponent(examId)}/marks',
      {'entries': entries},
    );
  }

  /// `{reportCards: [...], pending: [{examName, entered, total, missingSubjects}]}`
  /// for one student — released cards only, plus which exams still wait on
  /// subjects. Mirrors `getTeacherStudentReportCards(studentId)` in `web/src/api.js`.
  Future<Map<String, dynamic>> getStudentReportCards(String studentId) {
    return _get(
      '/teacher/students/${Uri.encodeComponent(studentId)}/report-cards',
      const {},
    );
  }

  /// `{name, subject, schoolName, avatarUrl, ...}` — mirrors `getTeacherProfile()`
  /// in `web/src/api.js`. `subject` is used to lock the Homework/Test subject
  /// field, same as web.
  Future<Map<String, dynamic>> getProfile() async {
    final json = await _get('/teacher/profile', const {});
    return Map<String, dynamic>.from(json['profile'] as Map? ?? {});
  }

  Future<List<Map<String, dynamic>>> getAnnouncements() async {
    final json = await _get('/teacher/announcements', const {});
    final list = json['announcements'] as List? ?? [];
    return list.map((a) => Map<String, dynamic>.from(a as Map)).toList();
  }

  Future<Map<String, dynamic>> postAnnouncement({
    required String title,
    required String message,
    required String className,
    String? startAt,
    String? endAt,
  }) {
    return _post('/teacher/announcements', {
      'title': title,
      'message': message,
      'audience': 'students',
      'className': className,
      'startAt': startAt,
      'endAt': endAt,
    });
  }

  Future<Map<String, dynamic>> updateAnnouncement(
    String id, {
    required String title,
    required String message,
    String? startAt,
    String? endAt,
  }) {
    return _post('/teacher/announcements/${Uri.encodeComponent(id)}/update', {
      'title': title,
      'message': message,
      'startAt': startAt,
      'endAt': endAt,
    });
  }

  Future<void> deleteAnnouncement(String id) =>
      _delete('/teacher/announcements/${Uri.encodeComponent(id)}');

  Future<List<Map<String, dynamic>>> getHomework() async {
    final json = await _get('/teacher/homework', const {});
    final raw =
        json['assignments'] ??
        json['homework'] ??
        json['items'] ??
        json['data'];
    final list = raw is List ? raw : const [];
    return list.map((h) => Map<String, dynamic>.from(h as Map)).toList();
  }

  Future<Map<String, dynamic>> assignHomework({
    required String title,
    required String subject,
    String? note,
    String? gradingGuidance,
    List<String> attachmentUrls = const [],
    String? startAt,
    String? dueAt,
    required String className,
    List<String> lessonIds = const [],
    List<String> lessonTitles = const [],
  }) {
    return _post('/teacher/homework/assign', {
      'title': title,
      'subject': subject,
      'note': note,
      'gradingGuidance': gradingGuidance,
      'attachmentUrls': attachmentUrls,
      'attachmentUrl': attachmentUrls.isNotEmpty ? attachmentUrls.first : null,
      'startAt': startAt,
      'dueAt': dueAt,
      'className': className,
      'lessonIds': lessonIds.isNotEmpty ? lessonIds : null,
      'lessonTitles': lessonTitles.isNotEmpty ? lessonTitles : null,
    });
  }

  /// Edits an already-assigned homework (updates every student's copy in the
  /// same assignment group) — mirrors `updateTeacherHomework()` in
  /// `web/src/api.js` / `POST /teacher/homework/:id/update`.
  Future<Map<String, dynamic>> updateHomework(
    String homeworkId, {
    required String title,
    required String subject,
    String? note,
    String? gradingGuidance,
    List<String> attachmentUrls = const [],
    String? startAt,
    String? dueAt,
    String? className,
    List<String> lessonIds = const [],
    List<String> lessonTitles = const [],
  }) {
    return _post(
      '/teacher/homework/${Uri.encodeComponent(homeworkId)}/update',
      {
        'title': title,
        'subject': subject,
        'note': note,
        'gradingGuidance': gradingGuidance,
        'attachmentUrls': attachmentUrls,
        'attachmentUrl': attachmentUrls.isNotEmpty
            ? attachmentUrls.first
            : null,
        'startAt': startAt,
        'dueAt': dueAt,
        'className': className,
        'lessonIds': lessonIds.isNotEmpty ? lessonIds : null,
        'lessonTitles': lessonTitles.isNotEmpty ? lessonTitles : null,
      },
    );
  }

  /// Deletes an assigned homework (removes every student's copy in the same
  /// assignment group) — backend-only capability added for the mobile app;
  /// the website currently has no delete option for homework assignments.
  Future<void> deleteHomework(String homeworkId) =>
      _delete('/teacher/homework/${Uri.encodeComponent(homeworkId)}');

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

  /// Chapters/lessons available for the assign-homework chapter picker —
  /// mirrors `listCurriculumLessons()` in `web/src/api.js`.
  Future<List<Map<String, dynamic>>> getLessons({
    required String className,
    required String subject,
  }) async {
    final json = await _get('/curriculum/lessons', {
      if (className.isNotEmpty) 'className': className,
      if (subject.isNotEmpty) 'subject': subject,
    });
    final list = json['lessons'] as List? ?? [];
    return list.map((l) => Map<String, dynamic>.from(l as Map)).toList();
  }

  Future<List<Map<String, dynamic>>> getTests() async {
    final json = await _get('/tests', const {'studentId': '', 'filter': 'all'});
    final list = json['tests'] as List? ?? [];
    return list.map((t) => Map<String, dynamic>.from(t as Map)).toList();
  }

  Future<Map<String, dynamic>> createTest({
    required String title,
    required String subject,
    required String className,
    int durationMinutes = 30,
  }) {
    return _post('/tests/create', {
      'title': title,
      'subject': subject,
      'className': className,
      'durationMinutes': durationMinutes,
    });
  }

  Future<Map<String, dynamic>> addTestQuestion(
    String testId, {
    required String text,
    required List<String> options,
    required int correctOption,
  }) {
    return _post('/tests/${Uri.encodeComponent(testId)}/questions', {
      'text': text,
      'options': options,
      'correctOption': correctOption,
      'marks': 1,
    });
  }

  /// Opens a test's attempt window so it becomes visible to students in its
  /// class — mirrors `assignTest(testId, {startAt, endAt})` in
  /// `web/src/api.js` / `POST /tests/:testId/assign`. Required before any
  /// student can see or start a test; without this it stays a draft forever.
  Future<Map<String, dynamic>> assignTest(
    String testId, {
    required String startAt,
    required String endAt,
    bool strictMode = false,
  }) {
    return _post('/tests/${Uri.encodeComponent(testId)}/assign', {
      'startAt': startAt,
      'endAt': endAt,
      'strictMode': strictMode,
    });
  }

  Future<Map<String, dynamic>> getExamStudents(String testId) =>
      _get('/tests/${Uri.encodeComponent(testId)}/exam-students', {});

  Future<Map<String, dynamic>> resumeAllExamStudents(String testId) =>
      _post('/tests/${Uri.encodeComponent(testId)}/exam-students/resume-all', {});

  Future<Map<String, dynamic>> resumeExamStudent(
    String testId,
    String studentId,
  ) => _post(
    '/tests/${Uri.encodeComponent(testId)}/exam-students/${Uri.encodeComponent(studentId)}/resume',
    {},
  );

  /// Edits a test's metadata — mirrors `updateTest(testId, payload)` in
  /// `web/src/api.js` / `PATCH /tests/:testId`.
  Future<Map<String, dynamic>> updateTest(
    String testId, {
    String? title,
    String? subject,
    String? className,
    int? durationMinutes,
  }) {
    return _patch('/tests/${Uri.encodeComponent(testId)}', {
      'title': ?title,
      'subject': ?subject,
      'className': ?className,
      'durationMinutes': ?durationMinutes,
    });
  }

  /// Clones an existing test (with all its questions) as a new draft —
  /// mirrors `cloneTest(testId, payload)` in `web/src/api.js` /
  /// `POST /tests/:testId/clone`. Returns `{test, questions}`.
  Future<Map<String, dynamic>> cloneTest(
    String testId, {
    String? title,
    String? subject,
    String? className,
    int? durationMinutes,
  }) {
    return _post('/tests/${Uri.encodeComponent(testId)}/clone', {
      'title': ?title,
      'subject': ?subject,
      'className': ?className,
      'durationMinutes': ?durationMinutes,
    });
  }

  /// Full question list for a test (with correct answers) — mirrors
  /// `listTestQuestions(testId)` in `web/src/api.js` /
  /// `GET /tests/:testId/questions`.
  Future<List<Map<String, dynamic>>> listTestQuestions(String testId) async {
    final json = await _get(
      '/tests/${Uri.encodeComponent(testId)}/questions',
      const {},
    );
    final list = json['questions'] as List? ?? [];
    return list.map((q) => Map<String, dynamic>.from(q as Map)).toList();
  }

  /// Edits one question — mirrors `updateTestQuestion(testId, questionId, payload)`
  /// in `web/src/api.js` / `PATCH /tests/:testId/questions/:questionId`.
  Future<Map<String, dynamic>> updateTestQuestion(
    String testId,
    String questionId, {
    required String text,
    required List<String> options,
    required int correctOption,
  }) {
    return _patch(
      '/tests/${Uri.encodeComponent(testId)}/questions/${Uri.encodeComponent(questionId)}',
      {'text': text, 'options': options, 'correctOption': correctOption},
    );
  }

  /// Mirrors `deleteTestQuestion(testId, questionId)` in `web/src/api.js` /
  /// `DELETE /tests/:testId/questions/:questionId`.
  Future<void> deleteTestQuestion(String testId, String questionId) => _delete(
    '/tests/${Uri.encodeComponent(testId)}/questions/${Uri.encodeComponent(questionId)}',
  );

  Future<void> deleteTest(String testId) =>
      _delete('/tests/${Uri.encodeComponent(testId)}');
}
