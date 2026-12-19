import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/models/dashboard.dart';
import 'package:mobile/screens/student/student_ai_tutor_screen.dart';
import 'package:mobile/state/exam_access_provider.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/state/talk_to_sam_provider.dart';
import 'package:mobile/state/tutor_providers.dart';

const plants = CurriculumLesson(
  id: 'plants',
  title: 'Plants',
  subject: 'Science',
);
const fractions = CurriculumLesson(
  id: 'fractions',
  title: 'Fractions',
  subject: 'Mathematics',
);

class _Tutor extends TutorNotifier {
  int historyLoads = 0;

  @override
  TutorState build() {
    super.build();
    return const TutorState(subject: 'Science');
  }

  @override
  Future<void> loadDueReviewNudge() async {}

  @override
  Future<void> loadHistory() async {
    historyLoads++;
  }
}

class _Voice extends TalkToSamNotifier {
  @override
  TalkToSamState build() => const TalkToSamState();

  @override
  void stopSpeaking() {}

  @override
  Future<void> setSpeechRate(double rate) async => state = state.copyWith(speechRate: rate);
}

Future<ProviderContainer> mount(
  WidgetTester tester, {
  Future<DashboardData>? dashboard,
  Future<List<CurriculumLesson>>? science,
}) async {
  final container = ProviderContainer(
    retry: (_, _) => null,
    overrides: [
      examAccessProvider.overrideWith(
        (ref) => Stream.value(const ExamAccess()),
      ),
      dashboardProvider.overrideWith(
        (ref) =>
            dashboard ??
            Future.value(
              DashboardData.fromJson({
                'classTeachers': [
                  {'id': 'science', 'subject': 'Science'},
                  {'id': 'math', 'subject': 'Mathematics'},
                ],
              }),
            ),
      ),
      curriculumLessonsProvider(
        'Science',
      ).overrideWith((ref) => science ?? Future.value([plants])),
      curriculumLessonsProvider(
        'Mathematics',
      ).overrideWith((ref) async => [fractions]),
      tutorProvider.overrideWith(_Tutor.new),
      talkToSamProvider.overrideWith(_Voice.new),
    ],
  );
  addTearDown(container.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: StudentAiTutorScreen()),
    ),
  );
  await tester.pumpAndSettle();
  return container;
}

void main() {
  testWidgets('Unit Tutor speed slider controls Sam state instead of a local label', (tester) async {
    final container = await mount(tester);
    final slider = tester.widget<Slider>(find.byType(Slider));
    slider.onChanged!(0.6);
    await tester.pump();
    expect(container.read(talkToSamProvider).speechRate, 0.6);
    expect(tester.widget<Slider>(find.byType(Slider)).value, 0.6);
    expect(find.text('0.6x'), findsOneWidget);
    tester.widget<Slider>(find.byType(Slider)).onChanged!(1.8);
    await tester.pump();
    expect(container.read(talkToSamProvider).speechRate, 1.8);
    expect(find.text('1.8x'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'subjects open after arriving and units open after choosing the current default subject',
    (tester) async {
      final dashboard = Completer<DashboardData>();
      final science = Completer<List<CurriculumLesson>>();
      final container = await mount(
        tester,
        dashboard: dashboard.future,
        science: science.future,
      );
      expect(find.byType(MenuItemButton), findsNothing);
      dashboard.complete(
        DashboardData.fromJson({
          'classTeachers': [
            {'id': 'teacher', 'subject': 'Science'},
          ],
        }),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(MenuItemButton, 'Science'));
      await tester.pumpAndSettle();
      expect(find.widgetWithText(MenuItemButton, 'Plants'), findsNothing);
      expect(container.read(tutorProvider).lesson, isNull);
      science.complete([plants]);
      await tester.pumpAndSettle();
      expect(find.widgetWithText(MenuItemButton, 'Plants'), findsOneWidget);
      final tutor = container.read(tutorProvider.notifier) as _Tutor;
      expect(tutor.historyLoads, 0);
      await tester.tap(find.widgetWithText(MenuItemButton, 'Plants'));
      await tester.pumpAndSettle();
      expect(container.read(tutorProvider).lesson?.id, 'plants');
      expect(tutor.historyLoads, 1);
      expect(tester.takeException(), isNull);
      await tutor.selectLesson(null);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'a late units response cannot reopen the menu or replace another subject and unit',
    (tester) async {
      final science = Completer<List<CurriculumLesson>>();
      final container = await mount(tester, science: science.future);
      await tester.tap(find.widgetWithText(MenuItemButton, 'Science'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('tutor-subject-picker')));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(MenuItemButton, 'Mathematics'));
      await tester.pumpAndSettle();
      expect(find.widgetWithText(MenuItemButton, 'Fractions'), findsOneWidget);
      expect(find.widgetWithText(MenuItemButton, 'Plants'), findsNothing);
      await tester.tap(find.widgetWithText(MenuItemButton, 'Fractions'));
      await tester.pumpAndSettle();
      science.complete([plants]);
      await tester.pumpAndSettle();
      expect(find.byType(MenuItemButton), findsNothing);
      expect(container.read(tutorProvider).subject, 'Mathematics');
      expect(container.read(tutorProvider).lesson?.id, 'fractions');
      expect(tester.takeException(), isNull);
      await container.read(tutorProvider.notifier).selectLesson(null);
      await tester.pumpWidget(const SizedBox());
    },
  );

  for (final failed in [false, true]) {
    testWidgets(
      'empty/error units show an explicit message without selecting a lesson ($failed)',
      (tester) async {
        tester.view.physicalSize = const Size(320, 640);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final result = Completer<List<CurriculumLesson>>();
        final container = await mount(tester, science: result.future);
        await tester.tap(find.widgetWithText(MenuItemButton, 'Science'));
        if (failed) {
          result.completeError(Exception('offline'));
        } else {
          result.complete([]);
        }
        await tester.pumpAndSettle();
        expect(
          find.text(
            failed
                ? 'Could not load units. Select the subject to retry.'
                : 'No units available for this subject yet.',
          ),
          findsOneWidget,
        );
        expect(container.read(tutorProvider).lesson, isNull);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
}
