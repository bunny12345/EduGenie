import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/visual_lesson.dart';
import 'package:mobile/screens/student/student_library_screen.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/widgets/visual_lesson_player.dart';
import 'package:mobile/widgets/quick_sam_bubble.dart';
import 'package:mobile/state/exam_access_provider.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/student_api_service.dart';
import 'package:mobile/models/session.dart';
import 'package:mobile/state/quick_sam_provider.dart';
import 'package:mobile/state/session_provider.dart';
import 'package:mobile/widgets/sam_avatar.dart';

class _Sam extends QuickSamNotifier {
  @override
  QuickSamState build() => const QuickSamState();

  @override
  void open({String firstName = '', String? homeworkId, Map<String, Object>? video}) {
    state = QuickSamState(open: true, video: video, followups: const ['Explain this part', 'Why is it like this?']);
  }

  @override
  Future<void> close() async => state = const QuickSamState();

  @override
  Future<void> stopSpeaking() async {}
}

class _Session extends SessionNotifier {
  @override
  Future<Session?> build() async => const Session(role: 'student', userId: 'student', token: 'fixture', name: 'Learner');
}

class _VisualApi extends StudentApiService {
  _VisualApi() : super(ApiClient());
  final saves = <({int scene, bool completed})>[];

  @override
  Future<void> saveVisualProgress(String lessonId, {required int scene, bool completed = false}) async {
    saves.add((scene: scene, completed: completed));
  }
}

Widget _stage(VisualScene scene, int t) => MaterialApp(
  home: Scaffold(
    body: SizedBox(
      width: 400,
      height: 300,
      child: VisualSceneStage(scene: scene, t: t, duration: 8000),
    ),
  ),
);

void main() {
  final quiz = VisualScene.fromJson({
    'type': 'quiz',
    'heading': 'Try it',
    'answer': 'B',
    'revealAt': 5000,
    'durationMs': 8000,
    'items': [
      {'text': '60', 'at': 0},
      {'text': '72', 'at': 1000},
    ],
  });

  testWidgets('quiz answer is revealed only when the narration reaches it', (tester) async {
    await tester.pumpWidget(_stage(quiz, 1500));
    expect(find.textContaining('Pause and think'), findsOneWidget);
    expect(find.byIcon(Icons.check_circle_rounded), findsNothing);

    await tester.pumpWidget(_stage(quiz, 5200));
    await tester.pumpAndSettle();
    expect(find.textContaining('Pause and think'), findsNothing);
    expect(find.byIcon(Icons.check_circle_rounded), findsOneWidget);
  });

  testWidgets('the closing scene ends with why the concept matters', (tester) async {
    final gain = VisualScene.fromJson({
      'type': 'gain',
      'heading': 'What you gain',
      'durationMs': 8000,
      'items': [
        {'title': 'Predict ahead', 'text': 'Find any term quickly', 'at': 0},
      ],
    });

    await tester.pumpWidget(_stage(gain, 7000));
    await tester.pumpAndSettle();
    expect(find.text('Why it matters'.toUpperCase()), findsOneWidget);
    expect(find.text('Predict ahead'), findsOneWidget);
    expect(find.textContaining('useful way to think'), findsOneWidget);
  });

  testWidgets('a circle is drawn in time with the explanation, including on rewind', (tester) async {
    final circle = VisualScene.fromJson({
      'type': 'concept',
      'heading': 'One third',
      'durationMs': 8000,
      'items': [
        {'title': 'Equal parts', 'at': 0},
        {'title': 'Central angle', 'at': 4000, 'math': r'\frac{1}{3}\times 360^\circ = 120^\circ'},
      ],
      'diagram': [
        {
          'shape': 'circle',
          'coords': [200, 150, 110],
          'color': '#EDF5FF',
          'at': 0,
          'ms': 950,
        },
        {
          'shape': 'line',
          'coords': [200, 150, 200, 260],
          'color': '#78CEFF',
          'at': 500,
          'ms': 600,
        },
        {
          'shape': 'wedge',
          'coords': [200, 150, 110, -150, 120],
          'color': '#FFD56B',
          'at': 1000,
          'ms': 1000,
        },
        {
          'shape': 'arc',
          'coords': [200, 150, 110, -150, 120],
          'color': '#FFD56B',
          'at': 1000,
          'ms': 1000,
        },
        {
          'shape': 'label',
          'text': '120°',
          'coords': [200, 88],
          'color': '#FFD56B',
          'at': 4000,
          'ms': 250,
        },
      ],
    });
    await tester.pumpWidget(_stage(circle, 1500));
    expect(find.text('Equal parts'), findsOneWidget);
    expect(find.bySemanticsLabel('One third, 120°'), findsNothing);
    await tester.pumpWidget(_stage(circle, 4600));
    expect(find.bySemanticsLabel('One third, 120°'), findsOneWidget);
    expect(find.text('Central angle'), findsOneWidget);
    await tester.pumpWidget(_stage(circle, 800));
    expect(find.bySemanticsLabel('One third, 120°'), findsNothing);
    expect(find.text('Equal parts'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  test('highlight windows are read with the drawing', () {
    final mark = DiagramMark.fromJson({
      'shape': 'line', 'coords': [120, 80, 120, 220], 'color': '#FF4FD8', 'at': 0, 'ms': 1,
      'flash': true, 'hi': [[1000, 2000]],
    });
    expect(mark.flash, isTrue);
    expect([mark.litAt(999), mark.litAt(1000), mark.litAt(2000)], [false, true, false]);
  });

  testWidgets('library lists ready and upcoming Units', (tester) async {
    final units = [
      VisualUnit.fromJson({
        'lessonId': 'l1',
        'title': 'Arithmetic Sequences',
        'subject': 'Mathematics',
        'className': 'Class 10',
        'video': {'id': 'v1', 'durationMs': 290000, 'sceneCount': 13, 'lastScene': 13, 'completed': true},
      }),
      VisualUnit.fromJson({'lessonId': 'l2', 'title': 'Circles', 'subject': 'Mathematics', 'className': 'Class 10', 'video': null}),
    ];
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          visualLessonsProvider.overrideWith((ref) async => units),
          examAccessProvider.overrideWith((ref) => Stream.value(const ExamAccess())),
        ],
        child: const MaterialApp(home: StudentLibraryScreen()),
      ),
    );
    await tester.pump();
    expect(find.text('1 of 2 Units ready'), findsOneWidget);
    expect(find.text('Arithmetic Sequences'), findsOneWidget);
    expect(find.text('4:50'), findsOneWidget);
    expect(find.text('✓ Watched'), findsOneWidget);
    expect(find.textContaining('Coming soon'), findsOneWidget);
    expect(find.byType(QuickSamBubble), findsOneWidget);
  });

  testWidgets('Ask Sam opens a small chat beside the video that closes on the second tap', (tester) async {
    final sam = _Sam();
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final unit = VisualUnit.fromJson(const {'lessonId': 'unit', 'title': 'Unit', 'subject': 'Maths', 'className': 'Class 10', 'orderIndex': 1});
    final video = VisualVideo.fromJson(const {'id': 'video', 'title': 'Video', 'scenes': [
      {'type': 'concept', 'heading': 'Ratios', 'narration': 'Why ratios work.', 'durationMs': 1000},
    ]});
    await tester.pumpWidget(ProviderScope(overrides: [
      examAccessProvider.overrideWith((ref) => Stream.value(const ExamAccess())),
      quickSamProvider.overrideWith(() => sam),
      sessionProvider.overrideWith(_Session.new),
      dashboardProvider.overrideWith((ref) async => throw StateError('offline')),
      studentApiServiceProvider.overrideWithValue(_VisualApi()),
    ], child: MaterialApp(home: Consumer(builder: (context, ref, _) {
      ref.watch(examAccessProvider);
      return VisualLessonScreen(unit: unit, video: video);
    }))));
    await tester.pump();
    final ask = find.text('🙋 Ask Sam');
    await tester.ensureVisible(ask);
    await tester.pump();
    await tester.tap(ask);
    await tester.pump();

    expect(find.byType(QuickSamScreen), findsOneWidget);
    expect(find.byType(SamAvatar), findsNothing);
    expect(find.byTooltip('Play'), findsOneWidget);
    expect(sam.state.video, {'lessonId': 'unit', 'scene': 0, 'timeMs': 0});
    expect(tester.getSize(find.byType(ActionChip).first).height, lessThanOrEqualTo(26));

    await tester.ensureVisible(ask);
    await tester.pump();
    await tester.tap(ask);
    await tester.pump();
    expect(find.byType(QuickSamScreen), findsNothing);
    expect(sam.state.open, isFalse);
  });

  testWidgets('multipart selection uses global progress and completes only on the final part', (tester) async {
    final api = _VisualApi();
    final video = VisualVideo.fromJson({
      'id': 'v1', 'title': 'Patterns', 'lastScene': 0,
      'scenes': [
        {'type': 'concept', 'heading': 'First concept', 'durationMs': 4000, 'items': []},
        {'type': 'concept', 'heading': 'Second concept', 'durationMs': 6000, 'items': []},
      ],
      'parts': [
        {'title': 'First concept', 'start': 0, 'end': 1, 'durationMs': 4000},
        {'title': 'Second concept', 'start': 1, 'end': 2, 'durationMs': 6000},
      ],
    });
    final unit = VisualUnit.fromJson({'lessonId': 'l1', 'title': 'Patterns', 'subject': 'Maths', 'className': 'Class 10'});
    await tester.pumpWidget(ProviderScope(overrides: [studentApiServiceProvider.overrideWithValue(api)],
      child: MaterialApp(home: VisualLessonScreen(unit: unit, video: video))));
    await tester.pump();
    tester.widget<VisualLessonPlayer>(find.byType(VisualLessonPlayer)).onProgress!(0, true);
    await tester.pump();
    expect(api.saves.where((save) => save.completed), isEmpty);
    await tester.tap(find.byType(DropdownButtonFormField<int>));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('Part 2: Second concept').last);
    await tester.pumpAndSettle();
    expect(find.text('Second concept'), findsWidgets);
    tester.widget<VisualLessonPlayer>(find.byType(VisualLessonPlayer)).onProgress!(0, true);
    await tester.pump();
    expect(api.saves.last, (scene: 1, completed: true));
  });
}
