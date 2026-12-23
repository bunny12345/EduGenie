import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/chat_message.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/models/interactive_learning.dart';
import 'package:mobile/models/session.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/services/secure_storage_service.dart';
import 'package:mobile/services/student_api_service.dart';
import 'package:mobile/screens/student/student_ai_tutor_screen.dart';
import 'package:mobile/state/exam_access_provider.dart';
import 'package:mobile/state/session_provider.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/state/talk_to_sam_provider.dart';
import 'package:mobile/state/tutor_providers.dart';

class _Session extends SessionNotifier {
  @override
  Future<Session?> build() async => const Session(role: 'student', userId: 'student', token: 'fixture');
}

class _Tutor extends TutorNotifier {
  @override
  TutorState build() {
    super.build();
    return const TutorState(subject: 'Science', lesson: CurriculumLesson(id: 'unit', title: 'Plants', subject: 'Science'));
  }

  @override
  Future<void> loadDueReviewNudge() async {}
}

class _Chat extends ChatApiService {
  _Chat() : super(ApiClient());
  final requests = <Completer<Map<String, dynamic>>>[];
  final tokens = <CancelToken>[];
  final deltas = <void Function(String)?>[];
  final approvedReplies = <void Function(Map<String, dynamic>)?>[];
  final sent = <Map<String, dynamic>>[];
  final masteryPreparations = <String>[];

  @override
  Future<Map<String, dynamic>?> unitMasteryPath(String lessonId, {
    Map<String, dynamic>? action, CancelToken? cancelToken,
  }) async {
    expect(action, {'action': 'prepare'});
    masteryPreparations.add(lessonId);
    return null;
  }

  @override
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
  }) {
    sent.add({
      'message': message, 'studentId': studentId, 'conversationId': conversationId,
      'lessonId': lessonId, 'lessonTitle': lessonTitle, 'lessonSubject': lessonSubject,
      'recentMessages': recentMessages, 'images': imageDataUrls, 'prepareVoice': prepareVoice,
    });
    tokens.add(cancelToken!);
    deltas.add(onDelta);
    approvedReplies.add(onReply);
    final request = Completer<Map<String, dynamic>>();
    requests.add(request);
    return request.future;
  }
}

class _HistoryChat extends _Chat {
  final history = Completer<List<ChatMessage>>();

  @override
  Future<List<ChatMessage>> getChatHistory(String studentId, String conversationId) => history.future;
}

class _WelcomeChat extends _Chat {
  List<ChatMessage> history = [];
  Future<List<ChatMessage>>? pendingHistory;
  Object? historyError;

  @override
  Future<List<ChatMessage>> getChatHistory(String studentId, String conversationId) async {
    if (historyError != null) throw historyError!;
    return pendingHistory ?? history;
  }

  @override
  Future<DueReviewNudge> getDueReviewNudge(String studentId, {String? subject}) async => const DueReviewNudge();
}

class _WelcomeStorage extends SecureStorageService {
  final days = <String, String>{};
  Completer<String?>? pendingRead;
  Object? writeError;

  @override
  Future<String?> readTutorGreetingDay(String conversationId) async => pendingRead?.future ?? days[conversationId];

  @override
  Future<void> writeTutorGreetingDay(String conversationId, String day) async {
    if (writeError != null) throw writeError!;
    days[conversationId] = day;
  }
}

class _Activity extends StudentApiService {
  _Activity() : super(ApiClient());
  final activities = <String>[];

  @override
  Future<Map<String, dynamic>> recordOrchardActivity({
    required String studentId, required String subjectKey, String? chapterId,
    required String activityType, bool? correct,
  }) async {
    activities.add('$studentId:$subjectKey:$activityType');
    return {'success': true};
  }
}

class _WelcomeTutor extends TutorNotifier {
  @override
  TutorState build() {
    super.build();
    return const TutorState(subject: 'Science');
  }
}

class _WelcomeVoice extends TalkToSamNotifier {
  final openings = <Map<String, dynamic>?>[];

  @override
  TalkToSamState build() => const TalkToSamState();

  @override
  void stopSpeaking() {}

  @override
  Future<void> speak(String text, {bool requireSession = false, String? messageId,
    String language = 'en-US', String subject = '', Map<String, dynamic>? voiceStart}) async {
    openings.add(voiceStart);
  }
}

const _unit = CurriculumLesson(id: 'unit', title: 'Plants', subject: 'Science');
const _conversation = 'conv-student:subject-science:lesson-unit';
final _today = DateTime.utc(2026, 12, 19);

Future<ProviderContainer> _welcomeContainer(_WelcomeChat chat, _WelcomeStorage storage, _Activity activity,
    {Stream<ExamAccess>? examAccess, bool keepAlive = true}) async {
  final container = ProviderContainer(overrides: [
    sessionProvider.overrideWith(_Session.new),
    sessionClockProvider.overrideWithValue(() => _today),
    chatApiServiceProvider.overrideWithValue(chat),
    secureStorageServiceProvider.overrideWithValue(storage),
    studentApiServiceProvider.overrideWithValue(activity),
    tutorProvider.overrideWith(_WelcomeTutor.new),
    examAccessProvider.overrideWith((ref) => examAccess ?? Stream.value(const ExamAccess())),
    studentSubjectsProvider.overrideWith((ref) => ['Science']),
    curriculumLessonsProvider('Science').overrideWith((ref) async => [_unit]),
    talkToSamProvider.overrideWith(_WelcomeVoice.new),
  ]);
  addTearDown(container.dispose);
  if (keepAlive) {
    final subscription = container.listen(tutorProvider, (_, _) {});
    addTearDown(subscription.close);
  }
  await container.read(sessionProvider.future);
  return container;
}

void main() {
  for (final mode in ['complete', 'exam', 'storage-error']) {
    testWidgets('Unit picker starts a hidden welcome with $mode', (tester) async {
      final restricted = mode == 'exam';
      final access = StreamController<ExamAccess>();
      addTearDown(access.close);
      final chat = _WelcomeChat();
      final storage = _WelcomeStorage();
      if (mode == 'storage-error') storage.writeError = StateError('Storage unavailable');
      final container = await _welcomeContainer(chat, storage, _Activity(), examAccess: access.stream, keepAlive: false);
      await tester.pumpWidget(UncontrolledProviderScope(container: container,
        child: const MaterialApp(home: StudentAiTutorScreen())));
      access.add(const ExamAccess());
      await tester.pumpAndSettle();
      await tester.tap(find.text('Science').last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Plants').last);
      await tester.pump();
      await tester.pump();
      expect(chat.masteryPreparations, ['unit']);
      expect(chat.requests, hasLength(1));
      expect(chat.sent.single['message'], contains('for the first time'));
      expect(container.read(tutorProvider).messages, isEmpty);
      expect(chat.sent.single['prepareVoice'], isTrue);
      final voice = container.read(talkToSamProvider.notifier) as _WelcomeVoice;
      if (restricted) {
        access.add(const ExamAccess(exams: [{'id': 'strict-exam'}]));
        await tester.pump();
        expect(chat.tokens.single.isCancelled, isTrue);
      }
      final opening = {'text': 'Welcome to Plants!', 'audioBase64': 'YXVkaW8='};
      chat.requests.single.complete({'reply': 'Welcome to Plants!', 'voiceStart': opening});
      await tester.pump();
      await tester.pump();
      expect(voice.openings, restricted ? isEmpty : [opening]);
      if (!restricted) {
        expect(find.text('Welcome to Plants!'), findsOneWidget);
        expect(container.read(talkToSamProvider).open, isFalse);
        if (mode == 'storage-error') {
          expect(find.text('Could not prepare or save Sam\'s Unit welcome. Select the Unit again to retry.'), findsOneWidget);
          expect(storage.days, isEmpty);
        }
      } else {
        expect(container.read(tutorProvider).messages, isEmpty);
        expect(storage.days, isEmpty);
      }
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    });
  }

  test('first Unit welcome is scoped, hidden, approved once, and preserves pending images', () async {
    final chat = _WelcomeChat();
    final storage = _WelcomeStorage();
    final activity = _Activity();
    final container = await _welcomeContainer(chat, storage, activity);
    final tutor = container.read(tutorProvider.notifier);
    final voice = <Map<String, dynamic>?>[];
    final selection = tutor.selectLesson(_unit, onAutomaticReply: (_, audio) => voice.add(audio));
    await pumpEventQueue();
    expect(chat.sent.single, containsPair('conversationId', _conversation));
    expect(chat.sent.single, containsPair('lessonId', 'unit'));
    expect(chat.sent.single, containsPair('lessonTitle', 'Plants'));
    expect(chat.sent.single, containsPair('lessonSubject', 'Science'));
    expect(chat.sent.single['message'], contains('for the first time'));
    expect(chat.sent.single['message'], contains('2-3 sentence introduction'));
    expect(chat.sent.single['prepareVoice'], isTrue);
    expect(chat.sent.single['images'], isEmpty);
    expect(container.read(tutorProvider).messages, isEmpty);
    await tutor.selectLesson(_unit);
    expect(chat.requests, hasLength(1));
    expect(chat.tokens.single.isCancelled, isFalse);
    tutor.addImages([const PendingImage(name: 'question.png', dataUrl: 'image')]);
    chat.approvedReplies.single!({'reply': 'Welcome to Plants!', 'followups': ['Start learning']});
    expect(container.read(tutorProvider).messages.single.text, 'Welcome to Plants!');
    expect(voice, isEmpty);
    final audio = {'text': 'Welcome to Plants!', 'audioBase64': 'YXVkaW8='};
    chat.requests.single.complete({'reply': 'Welcome to Plants!', 'voiceStart': audio});
    await selection;
    expect(voice, [audio]);
    expect(container.read(tutorProvider).followups, ['Start learning']);
    expect(container.read(tutorProvider).chatImages.single.name, 'question.png');
    expect(storage.days[_conversation], '2026-12-19');
    expect(activity.activities, ['student:science:lesson']);

    final question = tutor.sendMessage('Explain this diagram');
    expect(chat.sent.last['images'], ['image']);
    expect(chat.sent.last['recentMessages'], [{'role': 'assistant', 'content': 'Welcome to Plants!'}]);
    chat.requests.last.complete({'reply': 'This diagram shows a plant.'});
    await question;
    chat.history = container.read(tutorProvider).messages;
    await tutor.selectLesson(_unit);
    expect(chat.requests, hasLength(2));
    expect(container.read(tutorProvider).messages.last.text, 'This diagram shows a plant.');
  });

  test('returning on a new day continues from history without recording a second lesson activity', () async {
    final chat = _WelcomeChat()..history = [ChatMessage.ai('We discussed roots.')];
    final storage = _WelcomeStorage()..days[_conversation] = '2026-12-18';
    final activity = _Activity();
    final container = await _welcomeContainer(chat, storage, activity);
    final selection = container.read(tutorProvider.notifier).selectLesson(_unit);
    await pumpEventQueue();
    expect(chat.sent.single['message'], contains('back to continue "Plants"'));
    expect(chat.sent.single['message'], contains('quick recall question'));
    expect(chat.sent.single['recentMessages'], [{'role': 'assistant', 'content': 'We discussed roots.'}]);
    chat.requests.single.complete({'reply': 'Remember roots? What do they absorb?'});
    await selection;
    expect(container.read(tutorProvider).messages.map((m) => m.text), ['We discussed roots.', 'Remember roots? What do they absorb?']);
    expect(storage.days[_conversation], '2026-12-19');
    expect(activity.activities, isEmpty);
  });

  test('same-day web welcome is hidden and not duplicated, including background history refresh', () async {
    final chat = _WelcomeChat()..history = [
      const ChatMessage(id: 'old-user', role: 'user', text: 'I selected the lesson "Plants". Please welcome me and teach in a very simple way.', ts: ''),
      ChatMessage.ai('An obsolete starter answer.'),
      const ChatMessage(id: 'welcome', role: 'user', text: 'The student just opened the lesson "Plants" in Science for the first time. You are Sam. Give a brief introduction.', ts: ''),
      ChatMessage(id: 'answer', role: 'ai', text: 'Welcome to Plants!', ts: _today.toIso8601String()),
    ];
    final container = await _welcomeContainer(chat, _WelcomeStorage(), _Activity());
    final tutor = container.read(tutorProvider.notifier);
    await tutor.selectLesson(_unit);
    expect(chat.requests, isEmpty);
    expect(container.read(tutorProvider).messages.single.text, 'Welcome to Plants!');
    await container.read(tutorProvider.notifier).loadHistory();
    expect(container.read(tutorProvider).messages.single.text, 'Welcome to Plants!');
  });

  test('history and welcome failures stay visible and are retryable without a saved greeting', () async {
    final chat = _WelcomeChat()..historyError = Exception('History unavailable');
    final storage = _WelcomeStorage();
    final container = await _welcomeContainer(chat, storage, _Activity());
    final tutor = container.read(tutorProvider.notifier);
    await tutor.selectLesson(_unit);
    await pumpEventQueue();
    expect(container.read(tutorProvider).error, contains('History unavailable'));
    expect(chat.requests, isEmpty);
    chat.historyError = null;
    final retry = tutor.selectLesson(_unit);
    await pumpEventQueue();
    chat.requests.single.completeError(Exception('Sam unavailable'));
    await retry;
    await pumpEventQueue();
    expect(container.read(tutorProvider).error, 'Sam unavailable');
    expect(storage.days, isEmpty);
    final nextRetry = tutor.selectLesson(_unit);
    await pumpEventQueue();
    chat.requests.last.complete({'reply': 'Welcome to Plants!'});
    await nextRetry;
    expect(container.read(tutorProvider).error, isNull);
    expect(storage.days[_conversation], '2026-12-19');
  });

  for (final phase in ['history', 'storage', 'approved']) {
    test('Stop invalidates a pending automatic welcome during $phase', () async {
      final chat = _WelcomeChat();
      final storage = _WelcomeStorage();
      final history = Completer<List<ChatMessage>>();
      if (phase == 'history') chat.pendingHistory = history.future;
      if (phase == 'storage') storage.pendingRead = Completer<String?>();
      final container = await _welcomeContainer(chat, storage, _Activity());
      final tutor = container.read(tutorProvider.notifier);
      final voice = <ChatMessage>[];
      final selection = tutor.selectLesson(_unit, onAutomaticReply: (reply, _) => voice.add(reply));
      await pumpEventQueue();
      if (phase == 'approved') chat.approvedReplies.single!({'reply': 'An approved opening.'});
      tutor.stopSending();
      if (phase == 'history') history.complete([]);
      if (phase == 'storage') storage.pendingRead!.complete(null);
      if (phase == 'approved') chat.requests.single.complete({'reply': 'An approved opening.', 'voiceStart': {'text': 'An approved opening.'}});
      await selection;
      expect(chat.requests, hasLength(phase == 'approved' ? 1 : 0));
      expect(voice, isEmpty);
      expect(storage.days, isEmpty);
      expect(container.read(tutorProvider).sending, isFalse);
      if (phase == 'approved') expect(container.read(tutorProvider).messages.single.text, 'An approved opening.');
    });
  }

  test('a deliberate question during history loading takes precedence over automatic onboarding', () async {
    final chat = _WelcomeChat();
    final history = Completer<List<ChatMessage>>();
    chat.pendingHistory = history.future;
    final container = await _welcomeContainer(chat, _WelcomeStorage(), _Activity());
    final tutor = container.read(tutorProvider.notifier);
    final selection = tutor.selectLesson(_unit);
    final question = tutor.sendMessage('Why do plants need roots?');
    history.complete([]);
    await selection;
    expect(chat.sent.single['message'], 'Why do plants need roots?');
    chat.requests.single.complete({'reply': 'Roots absorb water.'});
    await question;
    expect(container.read(tutorProvider).messages.map((m) => m.text), ['Why do plants need roots?', 'Roots absorb water.']);
  });

  for (final mode in ['complete', 'stop', 'error']) {
    test('approved Tutor text survives pending voice $mode without duplicates', () async {
      final chat = _Chat();
      final container = ProviderContainer(overrides: [
        sessionProvider.overrideWith(_Session.new),
        chatApiServiceProvider.overrideWithValue(chat),
        tutorProvider.overrideWith(_Tutor.new),
      ]);
      addTearDown(container.dispose);
      final subscription = container.listen(tutorProvider, (_, _) {});
      addTearDown(subscription.close);
      await container.read(sessionProvider.future);
      final tutor = container.read(tutorProvider.notifier);
      final voice = <Map<String, dynamic>>[];
      final request = tutor.sendMessage('Explain', prepareVoice: true, onVoiceStart: voice.add);
      final reply = {'reply': 'An approved hint.', 'followups': ['Try again']};
      chat.deltas.single!('A draft');
      chat.approvedReplies.single!(reply);
      final pending = container.read(tutorProvider);
      expect(pending.sending, isTrue);
      expect(pending.approvedReply, reply['reply']);
      expect(pending.streamingReply, isEmpty);
      expect(pending.followups, ['Try again']);
      expect(voice, isEmpty);
      if (mode == 'stop') tutor.stopSending();
      if (mode == 'error') {
        chat.requests.single.completeError(Exception('Voice transport failed'));
      } else {
        chat.requests.single.complete({...reply, 'voiceStart': {'text': reply['reply'], 'audioBase64': 'YXVkaW8='}});
      }
      await request;
      final done = container.read(tutorProvider);
      expect(done.messages.where((message) => !message.isUser), hasLength(1));
      expect(done.messages.last.text, reply['reply']);
      expect(done.sending, isFalse);
      expect(done.approvedReply, isEmpty);
      expect(voice, hasLength(mode == 'complete' ? 1 : 0));
      if (mode == 'error') expect(done.error, contains('voice was interrupted'));
      if (mode == 'stop') expect(chat.tokens.single.isCancelled, isTrue);
    });
  }

  test('stopped replies cannot affect a new request or its errors', () async {
    final chat = _Chat();
    final container = ProviderContainer(overrides: [
      sessionProvider.overrideWith(_Session.new),
      chatApiServiceProvider.overrideWithValue(chat),
      tutorProvider.overrideWith(_Tutor.new),
    ]);
    addTearDown(container.dispose);
    final subscription = container.listen(tutorProvider, (_, _) {});
    addTearDown(subscription.close);
    await container.read(sessionProvider.future);
    final tutor = container.read(tutorProvider.notifier);

    final first = tutor.sendMessage('First question');
    expect(container.read(tutorProvider).sending, isTrue);
    chat.deltas.first!('A partial reply');
    expect(container.read(tutorProvider).streamingReply, 'A partial reply');
    expect(container.read(tutorProvider).messages.any((m) => !m.isUser), isFalse);
    tutor.stopSending();
    expect(chat.tokens.first.isCancelled, isTrue);
    expect(container.read(tutorProvider).sending, isFalse);
    expect(container.read(tutorProvider).streamingReply, isEmpty);

    final second = tutor.sendMessage('Second question');
    chat.deltas.first!('Stale text');
    chat.deltas[1]!('New partial reply');
    expect(container.read(tutorProvider).streamingReply, 'New partial reply');
    chat.requests.first.complete({'reply': 'Old reply'});
    expect(await first, isNull);
    expect(container.read(tutorProvider).sending, isTrue);
    expect(container.read(tutorProvider).messages.any((m) => m.text == 'Old reply'), isFalse);
    chat.requests[1].complete({'reply': 'New reply'});
    expect((await second)?.text, 'New reply');
    expect(container.read(tutorProvider).sending, isFalse);
    expect(container.read(tutorProvider).messages.last.text, 'New reply');
    expect(container.read(tutorProvider).streamingReply, isEmpty);

    final third = tutor.sendMessage('Third question');
    chat.deltas[2]!('Unfinished reply');
    chat.requests[2].completeError(Exception('Service unavailable'));
    await third;
    expect(container.read(tutorProvider).error, 'Service unavailable');
    expect(container.read(tutorProvider).streamingReply, isEmpty);
  });

  test('changing subjects cancels the previous conversation request', () async {
    final chat = _Chat();
    final container = ProviderContainer(overrides: [
      sessionProvider.overrideWith(_Session.new),
      chatApiServiceProvider.overrideWithValue(chat),
      tutorProvider.overrideWith(_Tutor.new),
    ]);
    addTearDown(container.dispose);
    final subscription = container.listen(tutorProvider, (_, _) {});
    addTearDown(subscription.close);
    await container.read(sessionProvider.future);
    final tutor = container.read(tutorProvider.notifier);
    final request = tutor.sendMessage('Explain plants');
    tutor.setSubject('Mathematics');
    expect(chat.tokens.single.isCancelled, isTrue);
    chat.requests.single.complete({'reply': 'Old reply'});
    await request;
    expect(container.read(tutorProvider).subject, 'Mathematics');
    expect(container.read(tutorProvider).messages, isEmpty);
  });

  test('a previous unit history cannot overwrite a newly selected subject', () async {
    final chat = _HistoryChat();
    final container = ProviderContainer(overrides: [
      sessionProvider.overrideWith(_Session.new),
      chatApiServiceProvider.overrideWithValue(chat),
      tutorProvider.overrideWith(_Tutor.new),
    ]);
    addTearDown(container.dispose);
    final subscription = container.listen(tutorProvider, (_, _) {});
    addTearDown(subscription.close);
    await container.read(sessionProvider.future);
    final tutor = container.read(tutorProvider.notifier);
    final selection = tutor.selectLesson(const CurriculumLesson(id: 'other', title: 'Leaves', subject: 'Science'));
    tutor.setSubject('Mathematics');
    chat.history.complete([ChatMessage.ai('Old history')]);
    await selection;
    expect(container.read(tutorProvider).subject, 'Mathematics');
    expect(container.read(tutorProvider).messages, isEmpty);
  });
}
