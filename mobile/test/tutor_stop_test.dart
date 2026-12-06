import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/chat_message.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/models/session.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/state/session_provider.dart';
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

void main() {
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
