import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/models/question_bank.dart';
import 'package:mobile/screens/student/unit_mastery_path.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/state/tutor_providers.dart';
import 'package:mobile/widgets/question_bank_panel.dart';

typedef _Json = Map<String, dynamic>;

_Json _rawItem(String id, {Object? question, Object? marks = 3, Object? steps, Object? answer, Object? keywords}) => {
  'id': id,
  'question': question ?? 'What is a mirror? ($id)',
  'marks': marks,
  'steps': steps ?? ['Think of a shiny surface ($id)', 'Light bounces off it ($id)', 'So we see a reflection ($id)'],
  'answer': answer ?? 'A mirror reflects light. ($id)',
  'remember': 'Smooth in, smooth out ($id)',
  'keywords': keywords ?? ['reflection', 'angle'],
};

_Json _rawBank({String status = 'ready', List<Object?>? items, String? message}) => {
  'status': status,
  'concept': 'Mirrors',
  'message': ?message,
  if (status == 'ready') 'items': items ?? [_rawItem('q1')],
};

_Json _learn({
  int version = 3, String key = 'k1', int conceptIndex = 1, Object? bank,
  bool teach = true, String phase = 'concept', String lesson = 'Mirrors bounce light back.',
}) => {
  'version': version,
  'completed': 1,
  'total': 6,
  'mastered': false,
  'final': false,
  'concepts': ['Light', 'Mirrors', 'Lenses', 'Eye'],
  'turns': [],
  'session': {
    'phase': phase, 'key': key, 'conceptIndex': conceptIndex, 'conceptsDone': 1,
    'check': 1, 'checks': 3, 'teach': teach,
  },
  'step': {
    'title': 'Mirrors', 'teach': lesson, 'points': ['Flat mirrors keep the angle'],
    'question': 'Which angle matches the incoming ray?', 'written': false, 'type': 'choice',
    'options': ['Alpha', 'Beta', 'Gamma'],
  },
  'questionBank': ?bank,
};

const _story = QuestionBankStory(
  itemId: 'q1', title: 'The Mirror Mix-up', takeaway: 'Angle in equals angle out.',
  paragraphs: ['Mia held a mirror to the sun.', 'The light bounced away at the same angle.'],
);

class _Api extends ChatApiService {
  _Api(super.client, this.path);

  _Json? path;
  Future<_Json?> Function(int read, CancelToken? token)? onRead;
  Future<QuestionBankStory> Function(String itemId)? onStory;
  _Json Function(_Json action)? onAction;
  int reads = 0;
  final tokens = <CancelToken?>[];
  final storyTokens = <CancelToken?>[];
  final storyRequests = <String>[];
  final submitted = <_Json>[];

  @override
  Future<_Json?> unitMasteryPath(String lessonId, {Map<String, dynamic>? action, CancelToken? cancelToken}) async {
    if (action != null) {
      submitted.add(action);
      return path = onAction!(action);
    }
    reads++;
    tokens.add(cancelToken);
    return onRead == null ? path : onRead!(reads, cancelToken);
  }

  @override
  Future<QuestionBankStory> unitMasteryStory(String lessonId, String itemId, {CancelToken? cancelToken}) {
    storyRequests.add(itemId);
    storyTokens.add(cancelToken);
    return onStory!(itemId);
  }
}

Future<_Api> _open(WidgetTester tester, _Json path) async {
  tester.view.physicalSize = const Size(800, 4000);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final api = _Api(ApiClient(), path);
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

Future<void> _unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump(const Duration(seconds: 200));
}

Future<void> _pumpPanel(WidgetTester tester, {
  required QuestionBank bank,
  String scope = 'k1|1',
  Future<QuestionBankStory> Function(String itemId)? loadStory,
  VoidCallback? onCheckAgain,
  Size size = const Size(400, 3000),
  double textScale = 1,
  Brightness brightness = Brightness.light,
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    theme: ThemeData(brightness: brightness),
    builder: (context, child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
      child: child!,
    ),
    home: Scaffold(body: SingleChildScrollView(child: QuestionBankPanel(
      bank: bank, scopeKey: scope,
      loadStory: loadStory ?? (_) async => _story,
      onCheckAgain: onCheckAgain,
    ))),
  ));
}

QuestionBank _ready([List<Object?>? items]) => QuestionBank.tryParse(_rawBank(items: items))!;

void main() {
  for (final brightness in Brightness.values) {
    testWidgets('question and worked solution meet text contrast in ${brightness.name} mode', (tester) async {
      final bank = _ready();
      await _pumpPanel(tester, bank: bank, brightness: brightness);
      await tester.tap(find.text('Show everything').first);
      await tester.pumpAndSettle();

      final item = bank.items.first;
      for (final text in [item.question, ...item.steps, item.answer, item.remember]) {
        final finder = find.widgetWithText(SelectableText, text).first;
        final foreground = tester.widget<SelectableText>(finder).style!.color!;
        final context = tester.element(finder);
        final fills = <Color>[];
        context.visitAncestorElements((element) {
          final widget = element.widget;
          if (widget case Container(decoration: BoxDecoration(color: final Color fill))) {
            fills.add(fill);
            if (fill.a == 1) return false;
          }
          return true;
        });
        final background = fills.reversed.reduce((base, overlay) => Color.alphaBlend(overlay, base));
        expect((foreground.computeLuminance() + .05) / (background.computeLuminance() + .05),
            greaterThanOrEqualTo(4.5), reason: text);
      }
    });
  }

  group('Question Bank parsing', () {
    test('an omitted, unreadable or unknown field produces no panel', () {
      expect(QuestionBank.tryParse(null), isNull);
      expect(QuestionBank.tryParse('ready'), isNull);
      expect(QuestionBank.tryParse(<String, dynamic>{}), isNull);
      expect(QuestionBank.tryParse({'status': 'archived', 'items': [_rawItem('a')]}), isNull);
      expect(QuestionBank.tryParse({'status': 'ready', 'items': []}), isNull);
      expect(QuestionBank.tryParse({'status': 'ready', 'items': 'nope'}), isNull);
    });

    test('malformed items are ignored and the rest keep their content', () {
      final bank = QuestionBank.tryParse(_rawBank(items: [
        _rawItem('good', question: '  Which is correct?\nA. one\nB. two  ', marks: 2),
        {'question': 'No id', 'answer': 'a'},
        {'id': 'no-question', 'answer': 'a'},
        {'id': 'no-answer', 'question': 'Q?'},
        {'id': '  ', 'question': 'Q?', 'answer': 'a'},
        'not a map',
        null,
        _rawItem('good', question: 'Duplicate id'),
        _rawItem('loose', marks: 0, steps: ['One', 7, '  ', 'Two'], keywords: 'nope'),
      ]))!;
      expect(bank.status, QuestionBankStatus.ready);
      expect(bank.concept, 'Mirrors');
      expect(bank.items.map((item) => item.id), ['good', 'loose']);
      expect(bank.items.first.question, 'Which is correct?\nA. one\nB. two');
      expect(bank.items.first.marks, 2);
      expect(bank.items.last.marks, isNull);
      expect(bank.items.last.steps, ['One', 'Two']);
      expect(bank.items.last.keywords, isEmpty);
    });

    test('shows at most twelve items', () {
      final bank = QuestionBank.tryParse(_rawBank(items: [for (var i = 0; i < 20; i++) _rawItem('q$i')]))!;
      expect(bank.items, hasLength(12));
      expect(bank.items.last.id, 'q11');
    });

    test('preparing and withheld keep their message and ignore items', () {
      final preparing = QuestionBank.tryParse({'status': 'preparing', 'concept': 'Mirrors', 'message': 'Hold on', 'items': [_rawItem('a')]})!;
      expect(preparing.status, QuestionBankStatus.preparing);
      expect(preparing.message, 'Hold on');
      expect(preparing.items, isEmpty);
      final withheld = QuestionBank.tryParse({'status': 'withheld'})!;
      expect(withheld.status, QuestionBankStatus.withheld);
      expect(withheld.message, isEmpty);
    });

    test('a story must answer the requested item and have paragraphs', () {
      final ok = QuestionBankStory.tryParse({'itemId': 'q1', 'title': 'T', 'paragraphs': ['One', ' '], 'takeaway': 'Tip'}, 'q1')!;
      expect(ok.paragraphs, ['One']);
      expect(ok.takeaway, 'Tip');
      expect(QuestionBankStory.tryParse({'itemId': 'q2', 'paragraphs': ['One']}, 'q1'), isNull);
      expect(QuestionBankStory.tryParse({'itemId': 'q1', 'paragraphs': []}, 'q1'), isNull);
      expect(QuestionBankStory.tryParse(null, 'q1'), isNull);
    });
  });

  group('Question Bank story request', () {
    Future<(ChatApiService, List<RequestOptions>)> service(Object? body, {int status = 200}) async {
      final dio = Dio();
      final requests = <RequestOptions>[];
      dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
        requests.add(options);
        final response = Response<dynamic>(requestOptions: options, statusCode: status, data: body);
        status < 400 ? handler.resolve(response) : handler.reject(DioException(requestOptions: options, response: response, type: DioExceptionType.badResponse));
      }));
      addTearDown(() => dio.close(force: true));
      return (ChatApiService(ApiClient(dio: dio)), requests);
    }

    test('posts only the story action and item id to the mastery endpoint', () async {
      final (api, requests) = await service({'success': true, 'story': {
        'itemId': 'q 1', 'title': 'The Mirror Mix-up', 'paragraphs': ['One'], 'takeaway': 'Tip',
      }});
      final story = await api.unitMasteryStory('unit/1', 'q 1');
      expect(requests.single.method, 'POST');
      expect(requests.single.path, '/chat/mastery-path/unit%2F1?pathVersion=3');
      expect(requests.single.data, {'action': 'story', 'itemId': 'q 1'});
      expect(story.title, 'The Mirror Mix-up');
      expect(story.takeaway, 'Tip');
    });

    test('surfaces the backend message and rejects unusable responses', () async {
      final (failing, _) = await service({'success': false, 'message': 'Story limit reached.'}, status: 429);
      await expectLater(failing.unitMasteryStory('lenses', 'q1'), throwsA(
        isA<MasteryPathRequestError>().having((e) => e.message, 'message', 'Story limit reached.').having((e) => e.refresh, 'refresh', isFalse),
      ));
      final (empty, _) = await service({'success': true, 'story': {'itemId': 'q1', 'paragraphs': []}});
      await expectLater(empty.unitMasteryStory('lenses', 'q1'), throwsA(isA<MasteryPathRequestError>()));
    });
  });

  group('QuestionBankPanel', () {
    testWidgets('reveals one step at a time, then the exam-ready answer and memory hook', (tester) async {
      final semantics = tester.ensureSemantics();
      await _pumpPanel(tester, bank: _ready([_rawItem('q1', question: 'Define a mirror.\n(a) shiny\n(b) dull')]));
      expect(find.text('Questions you may get on this concept'), findsOneWidget);
      expect(find.text('Q1'), findsOneWidget);
      expect(find.text('3 marks'), findsOneWidget);
      expect(find.text('Define a mirror.\n(a) shiny\n(b) dull'), findsOneWidget);
      expect(find.text('Step 1 of 3'), findsNothing);
      expect(find.text('Exam-ready answer'), findsNothing);
      expect(tester.getSize(find.widgetWithText(FilledButton, 'Show me how')).height, greaterThanOrEqualTo(48));
      expect(find.bySemanticsLabel('Show me how, question 1'), findsOneWidget);

      await tester.tap(find.text('Show me how'));
      await tester.pump();
      expect(find.text('Step 1 of 3'), findsOneWidget);
      expect(find.text('Think of a shiny surface (q1)'), findsOneWidget);
      expect(find.text('Step 2 of 3'), findsNothing);
      expect(find.text('Exam-ready answer'), findsNothing);
      expect(find.text('Show me how'), findsNothing);

      await tester.tap(find.text('Next step'));
      await tester.pump();
      expect(find.text('Step 2 of 3'), findsOneWidget);
      expect(find.text('Light bounces off it (q1)'), findsOneWidget);
      expect(find.text('Step 3 of 3'), findsNothing);
      expect(find.text('Exam-ready answer'), findsNothing);

      await tester.tap(find.text('Next step'));
      await tester.pump();
      expect(find.text('Step 3 of 3'), findsOneWidget);
      expect(find.text('Exam-ready answer'), findsOneWidget);
      expect(find.text('A mirror reflects light. (q1)'), findsOneWidget);
      expect(find.text('Remember it'), findsOneWidget);
      expect(find.text('Smooth in, smooth out (q1)'), findsOneWidget);
      expect(find.text('reflection'), findsOneWidget);
      expect(find.text('angle'), findsOneWidget);
      expect(find.text('Next step'), findsNothing);
      expect(find.text('Show everything'), findsNothing);
      expect(tester.takeException(), isNull);
      semantics.dispose();
    });

    testWidgets('Show everything reveals every step, the answer and the hook for that item only', (tester) async {
      await _pumpPanel(tester, bank: _ready([_rawItem('q1', marks: 1), _rawItem('q2', marks: null)]));
      expect(find.text('1 mark'), findsOneWidget);
      expect(find.text('3 marks'), findsNothing);
      expect(find.text('Show everything'), findsNWidgets(2));
      await tester.tap(find.text('Show everything').first);
      await tester.pump();
      expect(find.text('Step 1 of 3'), findsOneWidget);
      expect(find.text('Step 3 of 3'), findsOneWidget);
      expect(find.text('A mirror reflects light. (q1)'), findsOneWidget);
      expect(find.text('Smooth in, smooth out (q1)'), findsOneWidget);
      expect(find.text('A mirror reflects light. (q2)'), findsNothing);
      expect(find.text('Show me how'), findsOneWidget);
    });

    testWidgets('an item without steps goes straight to the answer', (tester) async {
      await _pumpPanel(tester, bank: _ready([_rawItem('q1', steps: <String>[])]));
      await tester.tap(find.text('Show me how'));
      await tester.pump();
      expect(find.text('Exam-ready answer'), findsOneWidget);
      expect(find.textContaining('Step 1'), findsNothing);
    });

    testWidgets('reveal state is keyed by item and reset when the concept changes', (tester) async {
      final bank = _ready([_rawItem('q1'), _rawItem('q2')]);
      await _pumpPanel(tester, bank: bank);
      await tester.tap(find.text('Show me how').first);
      await tester.pump();
      expect(find.text('Step 1 of 3'), findsOneWidget);
      await _pumpPanel(tester, bank: bank);
      expect(find.text('Step 1 of 3'), findsOneWidget, reason: 'the same concept keeps its reveals');
      await _pumpPanel(tester, bank: bank, scope: 'k2|2');
      expect(find.text('Step 1 of 3'), findsNothing);
      expect(find.text('Show me how'), findsNWidgets(2));
    });

    testWidgets('the story shows progress, is cached per item and can be hidden and reopened', (tester) async {
      final pending = Completer<QuestionBankStory>();
      final requests = <String>[];
      await _pumpPanel(tester, bank: _ready([_rawItem('q1'), _rawItem('q2')]), loadStory: (id) {
        requests.add(id);
        return pending.future;
      });
      await tester.tap(find.text('Teach me as a story').first);
      await tester.pump();
      expect(find.text('Sam is writing your story…'), findsOneWidget);
      expect(find.textContaining('Loading'), findsNothing);
      expect(tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Teach me as a story').first).onPressed, isNull);
      pending.complete(_story);
      await tester.pump();
      expect(find.text('Sam is writing your story…'), findsNothing);
      expect(find.text('The Mirror Mix-up'), findsOneWidget);
      expect(find.text('Mia held a mirror to the sun.'), findsOneWidget);
      expect(find.text('The light bounced away at the same angle.'), findsOneWidget);
      expect(find.text('Remember: Angle in equals angle out.'), findsOneWidget);

      await tester.tap(find.text('Hide story'));
      await tester.pump();
      expect(find.text('The Mirror Mix-up'), findsNothing);
      await tester.tap(find.text('Show story'));
      await tester.pump();
      expect(find.text('The Mirror Mix-up'), findsOneWidget);
      expect(requests, ['q1'], reason: 'reopening never refetches');
    });

    testWidgets('a failed story shows the message and retries', (tester) async {
      var calls = 0;
      await _pumpPanel(tester, bank: _ready(), loadStory: (id) async {
        if (++calls == 1) throw const MasteryPathRequestError('Story limit reached.', refresh: false);
        if (calls == 2) throw StateError('boom');
        return _story;
      });
      await tester.tap(find.text('Teach me as a story'));
      await tester.pump();
      expect(find.text('Story limit reached.'), findsOneWidget);
      expect(find.text('Teach me as a story'), findsNothing);
      await tester.tap(find.text('Try again'));
      await tester.pump();
      expect(find.text('Sam could not write this story right now. Please try again.'), findsOneWidget);
      expect(find.textContaining('boom'), findsNothing);
      await tester.tap(find.text('Try again'));
      await tester.pump();
      expect(find.text('The Mirror Mix-up'), findsOneWidget);
      expect(find.text('Try again'), findsNothing);
      expect(calls, 3);
    });

    testWidgets('a story that arrives after dispose or a concept change is ignored', (tester) async {
      final late = Completer<QuestionBankStory>();
      await _pumpPanel(tester, bank: _ready(), loadStory: (_) => late.future);
      await tester.tap(find.text('Teach me as a story'));
      await tester.pump();
      await _pumpPanel(tester, bank: _ready(), scope: 'k2|2', loadStory: (_) => late.future);
      expect(find.text('Sam is writing your story…'), findsNothing);
      late.complete(_story);
      await tester.pump();
      expect(find.text('The Mirror Mix-up'), findsNothing);
      expect(find.text('Teach me as a story'), findsOneWidget);

      final disposed = Completer<QuestionBankStory>();
      await _pumpPanel(tester, bank: _ready(), loadStory: (_) => disposed.future);
      await tester.tap(find.text('Teach me as a story'));
      await tester.pump();
      await tester.pumpWidget(const SizedBox.shrink());
      disposed.complete(_story);
      await tester.pump();
      final failed = Completer<QuestionBankStory>();
      await _pumpPanel(tester, bank: _ready(), loadStory: (_) => failed.future);
      await tester.tap(find.text('Teach me as a story'));
      await tester.pump();
      await tester.pumpWidget(const SizedBox.shrink());
      failed.completeError(StateError('late failure'));
      await tester.pump();
      expect(tester.takeException(), isNull);
    });

    testWidgets('preparing and withheld show a calm note, with a manual retry only when offered', (tester) async {
      await _pumpPanel(tester, bank: QuestionBank.tryParse(_rawBank(status: 'preparing'))!);
      expect(find.text('Sam is preparing exam questions for this concept…'), findsOneWidget);
      expect(find.text('Check again'), findsNothing);
      expect(find.textContaining('Loading'), findsNothing);
      var checked = 0;
      await _pumpPanel(tester, bank: QuestionBank.tryParse(_rawBank(status: 'preparing', message: 'Almost there.'))!, onCheckAgain: () => checked++);
      expect(find.text('Almost there.'), findsOneWidget);
      await tester.tap(find.text('Check again'));
      expect(checked, 1);
      await _pumpPanel(tester, bank: QuestionBank.tryParse(_rawBank(status: 'withheld', message: 'Back after your homework.'))!);
      expect(find.text('Back after your homework.'), findsOneWidget);
      expect(find.text('Questions you may get on this concept'), findsOneWidget);
      expect(find.text('Show me how'), findsNothing);
    });

    testWidgets('stays within a narrow screen at double text size', (tester) async {
      await _pumpPanel(tester, size: const Size(320, 640), textScale: 2, bank: _ready([
        _rawItem('q1', question: 'A very long question that wraps over several lines on a small phone screen? ' * 3),
      ]));
      await tester.ensureVisible(find.text('Show everything'));
      await tester.tap(find.text('Show everything'));
      await tester.pump();
      await tester.ensureVisible(find.text('Teach me as a story'));
      await tester.tap(find.text('Teach me as a story'));
      await tester.pump();
      await tester.pump();
      expect(find.text('The Mirror Mix-up'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  group('Mastery Path screen', () {
    testWidgets('shows the questions under the LEARN card and nothing extra when the field is omitted', (tester) async {
      await _open(tester, _learn(bank: _rawBank(items: [_rawItem('q1'), _rawItem('q2')])));
      expect(find.text('LEARN · 2 OF 4'), findsOneWidget);
      expect(find.text('Questions you may get on this concept'), findsOneWidget);
      expect(find.text('Q2'), findsOneWidget);
      expect(tester.getTopLeft(find.text('Questions you may get on this concept')).dy,
        greaterThan(tester.getTopLeft(find.text('LEARN · 2 OF 4')).dy));
      await _unmount(tester);

      await _open(tester, _learn());
      expect(find.text('LEARN · 2 OF 4'), findsOneWidget);
      expect(find.text('Questions you may get on this concept'), findsNothing);
      await _unmount(tester);

      await _open(tester, _learn(bank: {'status': 'ready', 'items': [{'id': 'broken'}]}));
      expect(find.text('Questions you may get on this concept'), findsNothing);
    });

    testWidgets('is hidden on check, final and review steps', (tester) async {
      final bank = _rawBank();
      await _open(tester, _learn(bank: bank, teach: false));
      expect(find.text('PRACTICE · 1 OF 3'), findsOneWidget);
      expect(find.text('Questions you may get on this concept'), findsNothing);
      await _unmount(tester);

      for (final phase in ['final', 'review']) {
        await _open(tester, _learn(bank: bank, phase: phase));
        expect(find.text('Questions you may get on this concept'), findsNothing, reason: phase);
        await _unmount(tester);
      }

      final legacy = _learn(bank: bank)..remove('session');
      await _open(tester, legacy);
      expect(find.text('Questions you may get on this concept'), findsNothing);
    });

    testWidgets('requests a story for the tapped item and ignores it once the screen closes', (tester) async {
      final pending = Completer<QuestionBankStory>();
      final api = await _open(tester, _learn(bank: _rawBank(items: [_rawItem('q1'), _rawItem('q2')])));
      api.onStory = (_) => pending.future;
      await tester.tap(find.text('Teach me as a story').last);
      await tester.pump();
      expect(api.storyRequests, ['q2']);
      expect(find.text('Sam is writing your story…'), findsOneWidget);
      expect(api.storyTokens.single!.isCancelled, isFalse);
      await tester.pumpWidget(const SizedBox.shrink());
      expect(api.storyTokens.single!.isCancelled, isTrue);
      pending.complete(_story);
      await tester.pump();
      expect(tester.takeException(), isNull);
    });

    testWidgets('moving to another concept cancels a pending story and resets reveals', (tester) async {
      final pending = Completer<QuestionBankStory>();
      final next = _learn(version: 4, key: 'k2', conceptIndex: 2, bank: _rawBank(items: [_rawItem('q1')]), lesson: 'Lenses bend light.');
      final api = await _open(tester, _learn(bank: _rawBank(items: [_rawItem('q1')])));
      api.onStory = (_) => pending.future;
      api.onAction = (_) => next;
      await tester.tap(find.text('Show me how'));
      await tester.tap(find.text('Teach me as a story'));
      await tester.pump();
      expect(find.text('Step 1 of 3'), findsOneWidget);
      await tester.tap(find.text('Quick check'));
      await tester.pump();
      await tester.pump();
      await tester.tap(find.text('Beta'));
      await tester.pump();
      await tester.pump();
      expect(find.text('Lenses bend light.'), findsOneWidget);
      expect(api.storyTokens.single!.isCancelled, isTrue);
      expect(find.text('Step 1 of 3'), findsNothing);
      expect(find.text('Show me how'), findsOneWidget);
      pending.complete(_story);
      await tester.pump();
      expect(find.text('The Mirror Mix-up'), findsNothing);
    });

    group('preparing', () {
      testWidgets('quietly re-fetches and merges only the new bank', (tester) async {
        final api = await _open(tester, _learn(bank: _rawBank(status: 'preparing')));
        expect(find.text('Sam is preparing exam questions for this concept…'), findsOneWidget);
        expect(find.textContaining('Loading'), findsNothing);
        expect(api.reads, 1);
        await tester.pump(const Duration(seconds: 3));
        expect(api.reads, 1);
        api.onRead = (_, _) async => _learn(bank: _rawBank(status: 'preparing', message: 'Nearly done.'));
        await tester.pump(const Duration(seconds: 1));
        expect(api.reads, 2);
        await tester.pump();
        expect(find.text('Nearly done.'), findsOneWidget);
        api.onRead = (_, _) async => _learn(bank: _rawBank(items: [_rawItem('q1')]));
        await tester.pump(const Duration(seconds: 6));
        expect(api.reads, 3);
        await tester.pump();
        expect(find.text('Q1'), findsOneWidget);
        expect(find.text('Nearly done.'), findsNothing);
        expect(find.text('LEARN · 2 OF 4'), findsOneWidget);
        await tester.pump(const Duration(seconds: 60));
        expect(api.reads, 3, reason: 'polling stops once the bank is ready');
        await _unmount(tester);
      });

      testWidgets('removes the panel when the finished concept has no questions', (tester) async {
        final api = await _open(tester, _learn(bank: _rawBank(status: 'preparing')));
        api.onRead = (_, _) async => _learn();
        await tester.pump(const Duration(seconds: 4));
        await tester.pump();
        expect(find.text('Questions you may get on this concept'), findsNothing);
        await tester.pump(const Duration(seconds: 30));
        expect(api.reads, 2);
        await _unmount(tester);
      });

      for (final (label, newer) in [
        ('another version', _learn(version: 4, lesson: 'A newer lesson.', bank: {'status': 'ready', 'items': [{'id': 'x', 'question': 'Q', 'answer': 'A'}]})),
        ('another session key', _learn(key: 'k9', lesson: 'A newer lesson.', bank: {'status': 'ready', 'items': [{'id': 'x', 'question': 'Q', 'answer': 'A'}]})),
        ('another concept', _learn(conceptIndex: 2, lesson: 'A newer lesson.', bank: {'status': 'ready', 'items': [{'id': 'x', 'question': 'Q', 'answer': 'A'}]})),
        ('a non-teach step', _learn(teach: false, lesson: 'A newer lesson.')),
      ]) {
        testWidgets('does not merge a refresh for $label', (tester) async {
          final api = await _open(tester, _learn(bank: _rawBank(status: 'preparing')));
          api.onRead = (_, _) async => newer;
          await tester.pump(const Duration(seconds: 4));
          await tester.pump();
          expect(api.reads, 2);
          expect(find.text('Mirrors bounce light back.'), findsOneWidget);
          expect(find.text('A newer lesson.'), findsNothing);
          expect(find.text('Sam is preparing exam questions for this concept…'), findsOneWidget);
          expect(find.text('Check again'), findsOneWidget);
          await tester.pump(const Duration(seconds: 60));
          expect(api.reads, 2, reason: 'a stale position stops quiet polling');
          await _unmount(tester);
        });
      }

      testWidgets('backs off 4s, 6s, 8s then every 10s, gives up after about two minutes and can check again', (tester) async {
        final api = await _open(tester, _learn(bank: _rawBank(status: 'preparing')));
        final readAt = <int>[];
        var seen = api.reads;
        for (var second = 1; second <= 240; second++) {
          await tester.pump(const Duration(seconds: 1));
          if (api.reads != seen) {
            seen = api.reads;
            readAt.add(second);
          }
        }
        expect(readAt, [4, 10, 18, 28, 38, 48, 58, 68, 78, 88, 98, 108, 118]);
        expect(find.text('Check again'), findsOneWidget);
        expect(find.text('Sam is preparing exam questions for this concept…'), findsOneWidget);

        await tester.tap(find.text('Check again'));
        await tester.pump();
        await tester.pump();
        expect(api.reads, 15, reason: 'the manual check reads the Mastery Path once');
        expect(find.text('Check again'), findsNothing);
        await tester.pump(const Duration(seconds: 4));
        expect(api.reads, 16, reason: 'quiet polling starts over');
        await _unmount(tester);
      });

      testWidgets('keeps trying after a failed refresh', (tester) async {
        final api = await _open(tester, _learn(bank: _rawBank(status: 'preparing')));
        api.onRead = (read, _) async {
          if (read == 2) throw StateError('offline');
          return _learn(bank: _rawBank());
        };
        await tester.pump(const Duration(seconds: 4));
        await tester.pump();
        expect(find.textContaining('offline'), findsNothing);
        expect(find.text('Could not open Mastery Path. Try again.'), findsNothing);
        await tester.pump(const Duration(seconds: 6));
        await tester.pump();
        expect(api.reads, 3);
        expect(find.text('Q1'), findsOneWidget);
        await _unmount(tester);
      });

      testWidgets('stops when the student moves on, and never restarts for a non-preparing bank', (tester) async {
        final api = await _open(tester, _learn(bank: _rawBank(status: 'preparing')));
        api.onAction = (_) => _learn(version: 4, teach: false);
        await tester.pump(const Duration(seconds: 1));
        await tester.tap(find.text('Quick check'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Beta'));
        await tester.pumpAndSettle();
        expect(find.text('Questions you may get on this concept'), findsNothing);
        final reads = api.reads;
        await tester.pump(const Duration(seconds: 60));
        expect(api.reads, reads);
        await _unmount(tester);
      });

      testWidgets('a withheld bank is shown without polling', (tester) async {
        final api = await _open(tester, _learn(bank: _rawBank(status: 'withheld', message: 'Hidden while homework is locked.')));
        expect(find.text('Hidden while homework is locked.'), findsOneWidget);
        await tester.pump(const Duration(seconds: 60));
        expect(api.reads, 1);
      });

      testWidgets('closing the screen cancels the timer and an in-flight refresh', (tester) async {
        final pending = Completer<_Json?>();
        final api = await _open(tester, _learn(bank: _rawBank(status: 'preparing')));
        api.onRead = (_, _) => pending.future;
        await tester.pump(const Duration(seconds: 4));
        expect(api.reads, 2);
        expect(api.tokens.last!.isCancelled, isFalse);
        await tester.pumpWidget(const SizedBox.shrink());
        expect(api.tokens.last!.isCancelled, isTrue);
        pending.complete(_learn(bank: _rawBank()));
        await tester.pump(const Duration(seconds: 120));
        expect(api.reads, 2);
        expect(tester.takeException(), isNull);

        final early = await _open(tester, _learn(bank: _rawBank(status: 'preparing')));
        await tester.pump(const Duration(seconds: 2));
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump(const Duration(seconds: 120));
        expect(early.reads, 1);
      });
    });
  });
}
