import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'session_provider.dart';
import 'student_providers.dart';
import 'tutor_providers.dart';

Future<void> preloadStudentPages(
  ProviderContainer container,
  bool Function() isMounted, {
  CancelToken? cancelToken,
}) async {
  final session = container.read(sessionProvider).value;
  if (session == null || session.role != 'student' || session.userId.isEmpty) {
    return;
  }
  final identity = (session.userId, session.schoolId, session.role);
  final token = cancelToken ?? CancelToken();
  final identitySubscription = container.listen(sessionProvider, (_, next) {
    final current = next.value;
    if ((current?.userId, current?.schoolId, current?.role) != identity) {
      token.cancel('Student account changed.');
    }
  });
  bool active() {
    if (!isMounted() || token.isCancelled) return false;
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
    // Every Unit dropdown first: Mastery Path preparation below is much slower.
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
    ('orchard', () => warm(orchardProvider)),
    ('visual learning', () => warm(visualLessonsProvider)),
    (
      'mastery paths',
      () async {
        await warm(dashboardProvider);
        if (!active()) return;
        final subjects = container.read(studentSubjectsProvider);
        try {
          final access = await container.read(studentApiServiceProvider).getExamAccess();
          final exams = access['exams'];
          if (exams is! List) throw StateError('Unable to verify Mastery Path exam access.');
          if (exams.isNotEmpty) return;
        } catch (error) {
          debugPrint('Mastery Path preload skipped: exam access could not be verified (${error.runtimeType}).');
          return;
        }
        final prepared = <String>{};
        for (final subject in subjects) {
          if (!active()) return;
          await warm(curriculumLessonsProvider(subject));
          if (!active()) return;
          final units = container.read(curriculumLessonsProvider(subject)).requireValue;
          for (final unit in units) {
            if (!active()) return;
            if (!prepared.add(unit.id)) continue;
            try {
              final api = container.read(chatApiServiceProvider);
              await api.unitMasteryPath(unit.id, action: {'action': 'prepare'}, cancelToken: token);
              if (!active()) return;
              // Reading a saved path never starts one, so it can be ready before the student opens it.
              final path = await api.unitMasteryPath(unit.id, cancelToken: token);
              if (path != null && active()) {
                container.read(masteryPathSnapshotsProvider).putIfAbsent(unit.id, () => path);
              }
            } catch (error) {
              if (!token.isCancelled) {
                debugPrint('Mastery Path preload failed (${error.runtimeType}); opening the path will retry.');
              }
            }
          }
        }
      },
    ),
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

  try {
    await Future.wait([worker(), worker()]);
  } finally {
    identitySubscription.close();
  }
}
