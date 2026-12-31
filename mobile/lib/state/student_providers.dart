import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/calendar_event.dart';
import '../models/dashboard.dart';
import '../models/game_catalog_entry.dart';
import '../models/homework_item.dart';
import '../models/learning_score.dart';
import '../models/library_resource.dart';
import '../models/visual_lesson.dart';
import '../models/orchard_data.dart';
import '../models/rewards_data.dart';
import '../models/report_card.dart';
import '../models/subject_score.dart';
import '../models/test_item.dart';
import '../models/flashcard_models.dart';
import '../models/quiz_rush_models.dart';
import '../services/support_api_service.dart';
import '../services/student_api_service.dart';
import 'session_provider.dart';
import '../utils/subject_order.dart';

final studentApiServiceProvider = Provider<StudentApiService>(
  (ref) => StudentApiService(ref.read(apiClientProvider)),
);

/// Throws if called while signed out — every provider below is only ever
/// watched from inside the student portal shell, where a session is guaranteed.
String _requireStudentId(Ref ref) {
  final identity = ref.watch(sessionProvider.select((session) {
    final value = session.value;
    return (value?.role, value?.schoolId, value?.userId);
  }));
  final id = identity.$3 ?? '';
  if (id.isEmpty) throw Exception('No signed-in student');
  return id;
}

/// Keeps a page's data until the signed-in identity changes (sign-out or
/// account switch rebuilds the provider), including a load that finishes after
/// the student has left the page. Failed initial loads are not retained;
/// a failed refresh keeps the previous snapshot available.
Future<T> retainStudentPage<T>(Ref ref, Future<T> Function() load) async {
  _requireStudentId(ref);
  final refreshing = ref.isRefresh;
  final link = ref.keepAlive();
  try {
    return await load();
  } catch (_) {
    if (!refreshing) link.close();
    rethrow;
  }
}

/// Last opened or preloaded Mastery Path per Unit, emptied when the signed-in identity changes.
final masteryPathSnapshotsProvider = Provider<Map<String, Map<String, dynamic>>>((ref) {
  ref.watch(sessionProvider.select((session) {
    final value = session.value;
    return (value?.role, value?.schoolId, value?.userId);
  }));
  return {};
});

final dashboardProvider = FutureProvider.autoDispose<DashboardData>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getDashboard(id));
});

final homeworkProvider = FutureProvider.autoDispose<List<HomeworkItem>>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getHomework(id));
});

final progressProvider = FutureProvider.autoDispose<List<SubjectScore>>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getProgress(id));
});

final learningScoreProvider = FutureProvider.autoDispose<LearningScoreData>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getLearningScore(id));
});

final rewardsProvider = FutureProvider.autoDispose<RewardsData>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getRewards(id));
});

final testsProvider = FutureProvider.autoDispose<List<TestItem>>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getTests(id));
});

final reportCardsProvider = FutureProvider.autoDispose<ReportCardsData>((ref) {
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getReportCards());
});

/// The student's subject list — mirrors `subjects` in `StudentDashboard.jsx`:
/// published syllabus/school curriculum subjects plus the class's registered
/// teachers (excluding "general"), never leftover progress/homework rows.
final studentSubjectsProvider = Provider.autoDispose<List<String>>((ref) {
  final dashboard = ref.watch(dashboardProvider).value;
  if (dashboard == null) return const [];
  return sortSubjects(dashboard.subjects);
});

final orchardProvider = FutureProvider.autoDispose<OrchardData>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getOrchard(id));
});

/// Single-tree detail (chapters/milestones) — mirrors `GET /orchard/:subjectKey`.
final orchardTreeProvider = FutureProvider.autoDispose.family<OrchardTreeDetailData, String>((ref, subjectKey) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getOrchardTree(id, subjectKey));
});

final calendarEventsProvider = FutureProvider.autoDispose<List<CalendarEvent>>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getCalendar(id));
});

final libraryProvider = FutureProvider.autoDispose<List<LibraryResource>>((ref) {
  _requireStudentId(ref); // library isn't per-student, but still auth-gated
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getLibrary());
});

final visualLessonsProvider = FutureProvider.autoDispose<List<VisualUnit>>((ref) {
  _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getVisualLessons());
});

final settingsProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getSettings(id));
});

final gamesCatalogProvider = FutureProvider.autoDispose<List<GameCatalogEntry>>((ref) {
  _requireStudentId(ref); // auth-gated, catalog itself isn't per-student
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getGamesCatalog());
});

final studentAttendanceProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getAttendance());
}, retry: (_, _) => null);

final studentLeaveProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getLeaveRequests());
}, retry: (_, _) => null);

final studentTimetableProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String?>((ref, date) {
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getTimetable(date: date));
}, retry: (_, _) => null);

final notificationPreviewProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getNotificationPreview());
}, retry: (_, _) => null);

final studentSupportTicketsProvider = FutureProvider.autoDispose<SupportTicketPage>((ref) {
  return retainStudentPage(ref, () => ref.watch(supportApiServiceProvider).list());
}, retry: (_, _) => null);

final flashcardOverviewProvider = FutureProvider.autoDispose<List<FlashcardSubject>>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getFlashcardOverview(id));
}, retry: (_, _) => null);

final quizRushOverviewProvider = FutureProvider.autoDispose<List<QuizRushSubject>>((ref) {
  final id = _requireStudentId(ref);
  return retainStudentPage(ref, () => ref.watch(studentApiServiceProvider).getQuizRushOverview(id));
}, retry: (_, _) => null);
