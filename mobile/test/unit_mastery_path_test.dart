import 'dart:async';
import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/screens/student/unit_mastery_path.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/state/tutor_providers.dart';
import 'package:mobile/widgets/circle_angle_pilot.dart';

typedef _Path = Map<String, dynamic>;

class _MasteryApi extends ChatApiService {
  _MasteryApi(super.client, this.path, [this.reply]);

  _Path? path;
  final _Path Function(_Path action)? reply;
  final submitted = <_Path>[];
  Completer<_Path?>? preparation;
  Completer<_Path?>? loading;

  @override
  Future<_Path?> unitMasteryPath(String lessonId, {
    Map<String, dynamic>? action, CancelToken? cancelToken,
  }) async {
    expect(lessonId, 'lenses');
    if (action == null) return loading?.future ?? path;
    submitted.add(action);
    if (action['action'] == 'start' && preparation != null) return path = await preparation!.future;
    return path = reply!(action);
  }
}

_Path _finalChallenge() => {
  'version': 4,
  'completed': 4,
  'total': 5,
  'final': true,
  'concepts': ['One', 'Two', 'Three'],
  'step': {
    'title': 'Apply the idea',
    'question': 'Explain the ray diagram.',
    'teach': '',
    'written': true,
  },
  'turns': [],
};

_Path _concept(Map<String, dynamic> step, {List<dynamic> turns = const []}) => {
  'version': 3,
  'completed': 1,
  'total': 6,
  'mastered': false,
  'final': false,
  'concepts': ['Light', 'Mirrors', 'Lenses', 'Eye'],
  'turns': turns,
  'step': {
    'title': 'Mirrors',
    'teach': 'Mirrors bounce light back.',
    'points': ['Flat mirrors keep the angle', 'The image is reversed'],
    'example': 'A ray hits at 30° and leaves at 30°.',
    'question': 'Which angle matches the incoming ray?',
    'written': false,
    'type': 'choice',
    'options': ['Alpha', 'Beta', 'Gamma'],
    ...step,
  },
};

const _ohm = {
  'type': 'formula', 'title': 'Ohm’s law', 'display': 'I = V ÷ R', 'result': 'I', 'unit': 'A',
  'expression': 'V / R', 'view': 'graph', 'xVar': 'V',
  'variables': [
    {'name': 'V', 'label': 'Voltage', 'min': 1, 'max': 24, 'step': 1, 'value': 12, 'unit': 'V'},
    {'name': 'R', 'label': 'Resistance', 'min': 0, 'max': 10, 'step': 1, 'value': 4, 'unit': 'Ω'},
  ],
};

const _water = {
  'type': 'explore', 'title': 'Water cycle', 'layout': 'flow',
  'items': [
    {'label': 'Evaporation', 'detail': 'Heat lifts water into the air.'},
    {'label': 'Condensation', 'detail': 'Vapour cools into clouds.'},
    {'label': 'Rain', 'detail': 'Droplets fall back down.'},
  ],
};

Future<_MasteryApi> _open(WidgetTester tester, _Path? path, [_Path Function(_Path action)? reply]) async {
  tester.view.physicalSize = const Size(800, 3000);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final api = _MasteryApi(ApiClient(), path, reply);
  await tester.pumpWidget(ProviderScope(
    overrides: [chatApiServiceProvider.overrideWithValue(api)],
    child: MaterialApp(home: Scaffold(body: UnitMasteryPath(
      unit: const CurriculumLesson(id: 'lenses', title: 'Lenses', subject: 'Physics'),
      onAskSam: () {},
    ))),
  ));
  await tester.pumpAndSettle();
  return api;
}

void main() {
  testWidgets('roadmap reviews a lesson and passed check without losing the draft', (tester) async {
    final api = await _open(tester, {
      ..._concept({'type': 'written', 'question': 'Explain reflection.'}),
      'session': {'phase': 'concept', 'key': '1:main', 'conceptIndex': 0, 'conceptsDone': 0,
        'check': 2, 'checks': 3, 'teach': false},
      'currentConceptReview': {'title': 'Light', 'teach': 'Light travels in straight lines.',
        'completedChecks': [{'position': 0, 'question': 'How does light travel?'}]},
      'turns': [{'step': 0, 'outcome': 'pass', 'answered': 'In a line.', 'feedback': 'Correct.'}],
    });
    expect(find.text('Your Unit roadmap'), findsOneWidget);
    expect(find.text('Check 3'), findsNothing);
    await tester.enterText(find.byType(TextField), 'My draft');
    await tester.tap(find.text('Lesson'));
    await tester.pumpAndSettle();
    expect(find.text('Light travels in straight lines.'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
    await tester.tap(find.text('Check 1'));
    await tester.pumpAndSettle();
    expect(find.text('How does light travel?'), findsOneWidget);
    expect(find.text('Sam: Correct.'), findsOneWidget);
    await tester.tap(find.text('Check 2 · Current'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, 'My draft');
    expect(api.submitted, isEmpty);
  });

  testWidgets('roadmap reopens a completed house read-only and returns to the current stop', (tester) async {
    await _open(tester, {
      ..._concept({}),
      'completedLessons': [{'title': 'Light', 'teach': 'Light travels in straight lines.'}],
    });
    expect(find.text('Mirrors bounce light back.'), findsOneWidget);
    await tester.tap(find.text('Light').first);
    await tester.pumpAndSettle();
    expect(find.text('REVISIT A LESSON'), findsOneWidget);
    expect(find.text('Light travels in straight lines.'), findsOneWidget);
    expect(find.text('Mirrors bounce light back.'), findsNothing);
    expect(find.text('Quick check'), findsNothing);
    await tester.tap(find.text('Return to current stop'));
    await tester.pumpAndSettle();
    expect(find.text('Mirrors bounce light back.'), findsOneWidget);
  });

  test('circle geometry places the circumference angle on the opposite arc', () {
    for (var angle = 40; angle <= 320; angle += 10) {
      final geometry = circleAngleGeometry(angle);
      final a = geometry.a - geometry.p;
      final b = geometry.b - geometry.p;
      final actual = math.acos((a.dx * b.dx + a.dy * b.dy) / (a.distance * b.distance)) * 180 / math.pi;
      expect(actual, closeTo(angle / 2, 1e-8), reason: 'central angle $angle');
    }
  });

  testWidgets('circle pilot plays, pauses, and demonstrates a reflex angle without changing the check', (tester) async {
    final api = await _open(tester, _concept({'circleAngle': {'centralAngle': 240}}));
    expect(find.text('Circle angles: an interactive example'), findsOneWidget);
    await tester.tap(find.text('Play'));
    await tester.pump(const Duration(milliseconds: 2500));
    expect(find.textContaining('Step 2 of 4:'), findsOneWidget);
    await tester.tap(find.text('Pause'));
    await tester.pump(const Duration(seconds: 5));
    expect(find.textContaining('Step 2 of 4:'), findsOneWidget);
    for (var i = 0; i < 2; i++) {
      await tester.tap(find.text('Next step'));
      await tester.pump();
    }
    expect(find.text('240° ÷ 2 = 120°'), findsOneWidget);
    expect(find.text('Quick check'), findsOneWidget);
    expect(api.submitted, isEmpty);
    await tester.tap(find.text('Replay'));
    await tester.pump();
    expect(find.textContaining('Step 1 of 4:'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(seconds: 3));
  });

  testWidgets('invalid circle pilot data does not block the lesson', (tester) async {
    await _open(tester, _concept({'circleAngle': {'centralAngle': 360}}));
    expect(find.text('Circle angles: an interactive example'), findsNothing);
    expect(find.text('Mirrors bounce light back.'), findsOneWidget);
  });

  for (final close in [false, true]) {
    testWidgets('Mastery preparation backs off without a false timeout and ${close ? 'cancels' : 'finishes'}', (tester) async {
      final dio = Dio();
      final token = CancelToken();
      var requests = 0;
      var ready = false;
      var finished = false;
      final path = {'version': 0, 'concepts': ['Leaves']};
      dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
        requests++;
        handler.resolve(Response(requestOptions: options, statusCode: 200,
          data: {'success': true, 'path': ready ? path : null, 'preparing': !ready}));
      }));
      final request = ChatApiService(ApiClient(dio: dio)).unitMasteryPath(
        'queued-unit', action: {'action': 'start'}, cancelToken: token,
      ).whenComplete(() => finished = true);
      try {
        await tester.pump();
        for (var poll = 0; poll < 20; poll++) {
          await tester.pump(const Duration(seconds: 3));
        }
        expect(requests, 21);
        await tester.pump(const Duration(seconds: 3));
        expect(requests, 21, reason: 'long preparation reduces request frequency');
        for (var poll = 0; poll < 16; poll++) {
          await tester.pump(const Duration(seconds: 10));
        }
        expect(finished, isFalse);
        if (close) {
          final cancelled = expectLater(request, throwsA(isA<DioException>().having(CancelToken.isCancel, 'cancelled', isTrue)));
          token.cancel();
          await tester.pump();
          await cancelled;
          final count = requests;
          await tester.pump(const Duration(seconds: 10));
          expect(requests, count);
        } else {
          ready = true;
          await tester.pump(const Duration(seconds: 10));
          expect(await request, path);
        }
      } finally {
        token.cancel();
        await tester.pump(const Duration(seconds: 10));
        dio.close(force: true);
      }
    });
  }

  for (final outcome in ['ready', 'failed', 'closed']) {
    testWidgets('preparation is visible until the path is $outcome', (tester) async {
      final pending = Completer<_Path?>();
      final api = _MasteryApi(ApiClient(), null)..preparation = pending;
      await tester.pumpWidget(ProviderScope(
        overrides: [chatApiServiceProvider.overrideWithValue(api)],
        child: MaterialApp(home: Scaffold(body: UnitMasteryPath(
          unit: const CurriculumLesson(id: 'lenses', title: 'Lenses', subject: 'Physics'),
          onAskSam: () {},
        ))),
      ));
      await tester.pump();
      expect(find.text('Your Mastery Path is being prepared'), findsOneWidget);
      expect(find.byType(LinearProgressIndicator), findsOneWidget);
      expect(api.submitted.single, {'action': 'start'});
      if (outcome == 'closed') await tester.pumpWidget(const SizedBox.shrink());
      if (outcome == 'failed') {
        pending.completeError(const MasteryPathRequestError('Could not prepare this path.', refresh: false));
      } else {
        pending.complete(_concept({}));
      }
      await tester.pumpAndSettle();
      expect(find.text('Your Mastery Path is being prepared'), findsNothing);
      if (outcome == 'failed') {
        expect(find.text('Could not prepare this path.'), findsOneWidget);
        expect(find.text('Retry Mastery Path'), findsOneWidget);
      } else if (outcome == 'ready') {
        expect(find.text('Mirrors bounce light back.'), findsOneWidget);
      }
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('shows a preloaded path immediately while it refreshes', (tester) async {
    final api = _MasteryApi(ApiClient(), null)..loading = Completer<_Path?>();
    final container = ProviderContainer(overrides: [chatApiServiceProvider.overrideWithValue(api)]);
    addTearDown(container.dispose);
    container.read(masteryPathSnapshotsProvider)['lenses'] = _concept({});
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: MaterialApp(home: Scaffold(body: UnitMasteryPath(
        unit: const CurriculumLesson(id: 'lenses', title: 'Lenses', subject: 'Physics'),
        onAskSam: () {},
      ))),
    ));
    await tester.pump();
    expect(find.text('Mirrors bounce light back.'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a new Unit starts automatically without a separate Start button', (tester) async {
    final api = await _open(tester, null, (_) => _concept({}));
    expect(api.submitted.single, {'action': 'start'});
    expect(find.text('Mirrors bounce light back.'), findsOneWidget);
    expect(find.text('Start Mastery Path'), findsNothing);
  });

  testWidgets('a guided question keeps the session short and can reuse option wording', (tester) async {
    final path = {
      ..._concept({'question': 'Try a simpler example first.'}, turns: [
        {'step': 4, 'outcome': 'retry', 'answered': 'Beta', 'feedback': 'Check the angle.'},
      ]),
      'completed': 4,
      'total': 17,
      'session': {'phase': 'concept', 'conceptIndex': 1, 'conceptsDone': 1, 'check': 2, 'checks': 3,
        'teach': false, 'recovery': true},
    };
    final api = await _open(tester, path, (_) => path);
    expect(find.text('GUIDED PRACTICE'), findsOneWidget);
    expect(find.text('1 of 4 concepts practised'), findsOneWidget);
    expect(find.text('Try a simpler example first.'), findsOneWidget);
    await tester.tap(find.text('Beta'));
    await tester.pumpAndSettle();
    expect(api.submitted.single['choice'], 1);
  });

  testWidgets('review wait does not show a question or badge until the server unlocks it', (tester) async {
    final session = {'phase': 'review', 'conceptsDone': 3, 'check': 1, 'checks': 3, 'waiting': true,
      'reviewAt': '2026-12-24T11:00:00Z'};
    final path = {
      ..._finalChallenge(), 'completed': 11, 'total': 14, 'session': session, 'step': null,
    };
    final api = await _open(tester, path);
    expect(find.text('Mixed challenge passed!'), findsOneWidget);
    expect(find.text('🏅 Unit Mastered'), findsNothing);
    expect(find.byType(TextField), findsNothing);
    api.path = {...path, 'session': {...session, 'waiting': false}, 'step': _finalChallenge()['step']};
    await tester.tap(find.text('Check review availability'));
    await tester.pumpAndSettle();
    expect(find.text('NEXT-DAY REVIEW · 1 OF 3'), findsOneWidget);
    expect(find.text('Explain the ray diagram.'), findsOneWidget);
    expect(find.text('Mixed challenge passed!'), findsNothing);
  });

  testWidgets('resumes a Unit final challenge and shows the badge after a passing answer', (tester) async {
    final semantics = tester.ensureSemantics();
    final api = await _open(tester, _finalChallenge(), (action) => {
      ..._finalChallenge(), 'completed': 5, 'mastered': true, 'orchardCredited': true, 'step': null,
    });
    expect(find.text('MASTERY PATH'), findsOneWidget);
    expect(find.text('Lenses'), findsOneWidget);
    expect(find.textContaining('Build your skills'), findsNothing);
    expect(find.text('Step 5 of 5'), findsOneWidget);
    expect(find.bySemanticsLabel('4 of 5 checks passed'), findsOneWidget);
    expect(find.byKey(const ValueKey('mastery-segment-done')), findsNWidgets(4));
    expect(find.text('FINAL CHALLENGE · 2 OF 2'), findsOneWidget);
    expect(find.text('Try writing this by hand and sending a photo of your work. You can also type it.'), findsOneWidget);
    expect(find.text('Add photo of written work'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'The rays converge.');
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Check my answer'));
    await tester.tap(find.text('Check my answer'));
    await tester.pumpAndSettle();
    expect(api.submitted.single, {'action': 'answer', 'version': 4, 'answer': 'The rays converge.'});
    expect(find.text('🏅 Unit Mastered'), findsOneWidget);
    expect(find.text('This Unit’s Orchard roots grew.'), findsOneWidget);
    expect(find.text('All 5 steps passed'), findsOneWidget);
    semantics.dispose();
  });

  testWidgets('keeps older Units without points or check types in the long-form layout', (tester) async {
    final path = _concept({
      'teach': 'A long explanation of how mirrors reflect light, in a full paragraph.',
      'points': null, 'type': null, 'options': null, 'written': true,
    });
    final api = await _open(tester, path);
    expect(find.text('LEARN · 2 OF 4'), findsOneWidget);
    expect(find.text('A long explanation of how mirrors reflect light, in a full paragraph.'), findsOneWidget);
    expect(find.text('Worked example'), findsOneWidget);
    expect(find.text('Example'), findsNothing);
    expect(find.text('Quick check'), findsNothing);
    await tester.tap(find.text('Try the check'));
    await tester.pumpAndSettle();
    expect(find.text('YOUR TURN'), findsOneWidget);
    expect(find.text('Check my answer'), findsOneWidget);
    expect(find.text('Add photo of written work'), findsOneWidget);
    expect(find.text('Try writing this by hand and sending a photo of your work. You can also type it.'), findsOneWidget);
    expect(api.submitted, isEmpty);
  });

  testWidgets('shows short points and example, and reveals the check on demand', (tester) async {
    await _open(tester, _concept({}));
    expect(find.text('Mirrors bounce light back.'), findsOneWidget);
    expect(find.text('Flat mirrors keep the angle'), findsOneWidget);
    expect(find.text('Example'), findsOneWidget);
    expect(find.text('QUICK CHECK'), findsNothing);
    await tester.tap(find.text('Quick check'));
    await tester.pumpAndSettle();
    expect(find.text('QUICK CHECK'), findsOneWidget);
    expect(find.text('Quick check'), findsNothing);
    expect(find.text('Alpha'), findsOneWidget);
  });

  testWidgets('a choice check posts the option index and blocks a wrong option from being retried', (tester) async {
    final wrong = {'answered': 'Beta', 'feedback': 'Look at the angle again.', 'outcome': 'retry', 'step': 1};
    final right = {'answered': 'Gamma', 'feedback': 'Right: angle in equals angle out.', 'outcome': 'pass', 'step': 1};
    var calls = 0;
    final api = await _open(tester, _concept({}), (action) =>
      ++calls == 1 ? _concept({}, turns: [wrong]) : {..._concept({}, turns: [wrong, right]), 'completed': 2});
    await tester.tap(find.text('Quick check'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Beta'));
    await tester.pumpAndSettle();
    expect(api.submitted.single, {'action': 'answer', 'version': 3, 'choice': 1});
    expect(find.text('Try again'), findsOneWidget);
    expect(find.text('Look at the angle again.'), findsOneWidget);
    expect(tester.widget<Text>(find.text('Beta')).style?.decoration, TextDecoration.lineThrough);
    InkWell optionOf(String label) => tester.widget<InkWell>(find.ancestor(of: find.text(label), matching: find.byType(InkWell)));
    expect(optionOf('Beta').onTap, isNull);
    expect(optionOf('Alpha').onTap, isNotNull);
    await tester.tap(find.text('Beta'), warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(api.submitted, hasLength(1));
    await tester.tap(find.text('Gamma'));
    await tester.pumpAndSettle();
    expect(api.submitted.last, {'action': 'answer', 'version': 3, 'choice': 2});
    expect(find.text('Check passed'), findsOneWidget);
    expect(find.text('Right: angle in equals angle out.'), findsOneWidget);
    expect(find.text('Earlier attempts'), findsOneWidget);
    expect(find.text('LEARN · 3 OF 4'), findsOneWidget);
    expect(find.text('Gamma'), findsNothing);
  });

  testWidgets('a number check posts the typed answer without a photo option', (tester) async {
    final pass = {'answered': '12.5', 'feedback': 'Yes.', 'outcome': 'pass', 'step': 1};
    final api = await _open(tester, _concept({
      'type': 'number', 'options': null, 'unit': 'm/s', 'question': 'What is the speed?',
    }), (action) => {..._concept({}, turns: [pass]), 'completed': 2});
    await tester.tap(find.text('Quick check'));
    await tester.pumpAndSettle();
    expect(find.text('QUICK CHECK'), findsOneWidget);
    expect(find.text('m/s'), findsOneWidget);
    expect(find.text('Add photo of written work'), findsNothing);
    expect(tester.widget<TextField>(find.byType(TextField)).keyboardType,
      const TextInputType.numberWithOptions(decimal: true, signed: true));
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Check')).onPressed, isNull);
    await tester.enterText(find.byType(TextField), '12.5');
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Check'));
    await tester.pumpAndSettle();
    expect(api.submitted.single, {'action': 'answer', 'version': 3, 'answer': '12.5'});
    expect(find.text('Check passed'), findsOneWidget);
  });

  testWidgets('submits a number check from the keyboard', (tester) async {
    final retry = {'answered': '3', 'feedback': 'Count again.', 'outcome': 'retry', 'step': 1};
    final api = await _open(tester, _concept({'type': 'number', 'options': null}),
      (action) => _concept({'type': 'number', 'options': null}, turns: [retry]));
    await tester.tap(find.text('Quick check'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '3');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(api.submitted.single, {'action': 'answer', 'version': 3, 'answer': '3'});
    expect(find.text('Try again'), findsOneWidget);
  });

  testWidgets('moving a formula slider updates the live result and snaps to the step', (tester) async {
    final semantics = tester.ensureSemantics();
    await _open(tester, _concept({'visual': _ohm}));
    expect(find.bySemanticsLabel(RegExp('Voltage')), findsOneWidget);
    expect(find.bySemanticsLabel('I = 12 divided by 4 = 3 A'), findsOneWidget);
    expect(find.text('TRY IT · move the sliders'), findsOneWidget);
    expect(find.text('I = V ÷ R'), findsOneWidget);
    expect(find.text('I = 12 ÷ 4 = 3 A'), findsOneWidget);
    expect(find.text('12 V'), findsOneWidget);
    final resistance = find.byType(Slider).last;
    expect(tester.widget<Slider>(resistance).divisions, 10);
    tester.widget<Slider>(resistance).onChanged!(6);
    await tester.pump();
    expect(find.text('I = 12 ÷ 6 = 2 A'), findsOneWidget);
    expect(find.text('6 Ω'), findsOneWidget);
    tester.widget<Slider>(resistance).onChanged!(4.6);
    await tester.pump();
    expect(find.text('I = 12 ÷ 5 = 2.4 A'), findsOneWidget);
    tester.widget<Slider>(resistance).onChanged!(0);
    await tester.pump();
    expect(find.text('I = 12 ÷ 0 = —'), findsOneWidget);
    await tester.drag(find.byType(Slider).first, const Offset(40, 0));
    await tester.pump();
    expect(find.text('12 V'), findsNothing);
    semantics.dispose();
  });

  testWidgets('tapping an explore item shows only its detail', (tester) async {
    await _open(tester, _concept({'visual': _water}));
    expect(find.text('TAP TO EXPLORE'), findsOneWidget);
    expect(find.text('Tap an item'), findsOneWidget);
    expect(find.text('Heat lifts water into the air.'), findsNothing);
    await tester.tap(find.text('Evaporation'));
    await tester.pump();
    expect(find.text('Heat lifts water into the air.'), findsOneWidget);
    expect(find.text('Tap an item'), findsNothing);
    await tester.tap(find.text('Rain'));
    await tester.pump();
    expect(find.text('Droplets fall back down.'), findsOneWidget);
    expect(find.text('Heat lifts water into the air.'), findsNothing);
  });

  for (final layout in ['timeline', 'grid']) {
    testWidgets('explore $layout shows tags and details', (tester) async {
      await _open(tester, _concept({'visual': {
        'type': 'explore', 'title': 'Events', 'layout': layout,
        'items': [
          {'label': 'Start', 'detail': 'It began.', 'tag': '1900'},
          {'label': 'End', 'detail': 'It ended.', 'tag': '1950'},
        ],
      }}));
      expect(find.text('1900'), findsOneWidget);
      await tester.tap(find.text('End'));
      await tester.pump();
      expect(find.text('It ended.'), findsOneWidget);
    });
  }
}
