import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'session_provider.dart';
import 'student_providers.dart';
import 'tutor_providers.dart';

Future<void> preloadStudentPages(
  ProviderContainer container,
  bool Function() isMounted,
) async {
  final session = container.read(sessionProvider).value;
  if (session == null || session.role != 'student' || session.userId.isEmpty) {
    return;
  }
  final identity = (session.userId, session.schoolId, session.role);
  bool active() {
    if (!isMounted()) return false;
    final current = container.read(sessionProvider).value;
    return (current?.userId, current?.schoolId, current?.role) == identity;
  }

  Future<void> warm<T>(FutureProvider<T> provider) async {
    if (!active()) return;
    if (container.exists(provider)) {
      final previous = container.read(provider);
      if (previous.hasValue && !previous.isLoading) return;
    }
    await container.read(provider.future);
  }

  final tasks = <(String, Future<void> Function())>[
    ('orchard', () => warm(orchardProvider)),
    ('learning report', () => warm(learningScoreProvider)),
    ('games', () => warm(gamesCatalogProvider)),
    ('homework', () => warm(homeworkProvider)),
    ('tests', () => warm(testsProvider)),
    ('progress', () => warm(progressProvider)),
    ('calendar', () => warm(calendarEventsProvider)),
    ('library', () => warm(libraryProvider)),
    ('rewards', () => warm(rewardsProvider)),
    ('settings', () => warm(settingsProvider)),
    ('report cards', () => warm(reportCardsProvider)),
    ('attendance', () => warm(studentAttendanceProvider)),
    ('leave requests', () => warm(studentLeaveProvider)),
    ('timetable', () => warm(studentTimetableProvider(null))),
    ('notifications', () => warm(notificationPreviewProvider)),
    ('support requests', () => warm(studentSupportTicketsProvider)),
    ('flashcard units', () => warm(flashcardOverviewProvider)),
    ('quiz units', () => warm(quizRushOverviewProvider)),
    (
      'tree detail',
      () async {
        final trees = container.read(orchardProvider).value?.trees;
        if (trees != null && trees.isNotEmpty) {
          await warm(orchardTreeProvider(trees.first.subjectKey));
        }
      },
    ),
    (
      'curriculum units',
      () async {
        await warm(dashboardProvider);
        if (!active()) return;
        for (final subject in container.read(studentSubjectsProvider)) {
          if (!active()) return;
          await warm(curriculumLessonsProvider(subject));
        }
      },
    ),
  ];
  var next = 0;
  Future<void> worker() async {
    while (active() && next < tasks.length) {
      final (name, load) = tasks[next++];
      try {
        await load();
      } catch (_) {
        debugPrint(
          'Student page preload failed: $name. It will retry when opened.',
        );
      }
    }
  }

  await Future.wait([worker(), worker()]);
}
