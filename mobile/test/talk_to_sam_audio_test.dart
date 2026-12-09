import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:record/record.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/models/session.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/services/sam_voice_stream.dart';
import 'package:mobile/state/exam_access_provider.dart';
import 'package:mobile/state/session_provider.dart';
import 'package:mobile/state/talk_to_sam_provider.dart';
import 'package:mobile/state/tutor_providers.dart';
import 'package:mobile/utils/wav_encoder.dart';
import 'package:mobile/utils/performance_diagnostics.dart';

class _Session extends SessionNotifier {
  @override
  Future<Session?> build() async => const Session(role: 'student', userId: 'student', token: 'fixture');
}

class _Player implements AudioPlayer {
  final complete = StreamController<void>.broadcast();
  final positions = StreamController<Duration>.broadcast();
  final durations = StreamController<Duration>.broadcast();
  final sources = <Source>[];
  final rates = <double>[];
  int plays = 0;
  bool failSource = false;
  bool failRate = false;
  @override
  Future<void> setPlaybackRate(double rate) async {
    if (failRate) throw StateError('rate change failed');
    rates.add(rate);
  }
  @override
  Stream<PlayerState> get onPlayerStateChanged => const Stream.empty();
  @override
  Stream<Duration> get onPositionChanged => positions.stream;
  @override
  Stream<Duration> get onDurationChanged => durations.stream;
  @override
  PlayerState get state => PlayerState.playing;
  @override
  Stream<void> get onPlayerComplete => complete.stream;
  @override
  Future<void> setSource(Source source) async {
    if (failSource) throw StateError('decoder failed');
    sources.add(source);
  }
  @override
  Future<void> resume() async => plays++;
  @override
  Future<void> stop() async {}
  @override
  Future<void> dispose() async {
    await complete.close();
    await positions.close();
    await durations.close();
  }
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Recorder implements AudioRecorder {
  final samples = StreamController<Uint8List>.broadcast();
  int starts = 0;
  bool permission = true;
  bool failStop = false;
  @override
  Future<bool> hasPermission({bool request = true}) async => permission;
  @override
  Future<Stream<Uint8List>> startStream(RecordConfig config) async {
    starts++;
    return samples.stream;
  }
  @override
  Future<String?> stop() async {
    if (failStop) throw StateError('recording stop failed');
    return null;
  }
  @override
  Future<void> dispose() => samples.close();
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Tutor extends TutorNotifier {
  final explanations = <String>[];
  @override
  TutorState build() {
    super.build();
    return const TutorState(subject: 'Science', lesson: CurriculumLesson(id: 'unit', title: 'Plants', subject: 'Science'));
  }

  void changeUnit() => state = const TutorState(subject: 'Science', lesson: CurriculumLesson(id: 'other', title: 'Energy', subject: 'Science'));

  void enableExplainBack() => state = TutorState(subject: state.subject, lesson: state.lesson, explainBackActive: true);

  @override
  Future<void> submitExplainBack(String explanation) async => explanations.add(explanation);
}

class _Chat extends ChatApiService {
  _Chat() : super(ApiClient());
  final requests = <Completer<Map<String, dynamic>>>[];
  final languages = <String>[];
  final subjects = <String>[];
  final texts = <String>[];
  final preparedFlags = <bool>[];
  final speeds = <double>[];
  final cancelTokens = <CancelToken?>[];
  final scripts = <String>[];
  Completer<Map<String, dynamic>>? pendingScript;
  final transcription = Completer<Map<String, dynamic>>();
  final sent = <String>[];
  final replies = <Completer<Map<String, dynamic>>>[];
  final approvedReplies = <void Function(Map<String, dynamic>)?>[];
  final voiceOptions = <bool>[];
  final streams = <StreamController<Uint8List>>[];
  final streamTexts = <String>[];

  @override
  Future<Stream<Uint8List>> openTtsStream(String text, String studentId, {
    String targetLanguage = 'en-US', String? voice, double speed = 1, String subject = '',
    bool speechPrepared = false, CancelToken? cancelToken,
  }) async {
    streamTexts.add(text);
    final stream = StreamController<Uint8List>();
    streams.add(stream);
    return stream.stream;
  }

  @override
  Future<Map<String, dynamic>> transcribeTutorAudio(String studentId, Map<String, dynamic> payload) => transcription.future;

  @override
  Future<Map<String, dynamic>> sendChat({
    required String studentId, required String message, required String conversationId,
    List<Map<String, String>> recentMessages = const [], String? lessonId, String? lessonTitle,
    String? lessonSubject, List<String> imageDataUrls = const [], List<String> imageNames = const [],
    CancelToken? cancelToken,
    void Function(String)? onDelta,
    bool prepareVoice = false,
    void Function(Map<String, dynamic>)? onReply,
  }) {
    sent.add(message);
    approvedReplies.add(onReply);
    voiceOptions.add(prepareVoice);
    final reply = Completer<Map<String, dynamic>>();
    replies.add(reply);
    return reply.future;
  }
  @override
  Future<Map<String, dynamic>> prepareSamSpeech(String text, String studentId, {
    required String targetLanguage, String subject = '', CancelToken? cancelToken,
  }) async {
    scripts.add(text);
    return pendingScript?.future ?? {'speechText': text};
  }
  @override
  Future<Map<String, dynamic>> generateLocalTtsAudio(
    String text, String studentId, {
    String targetLanguage = 'en-US', String? voice, double speed = 1, String? format, String subject = '', bool speechPrepared = false, CancelToken? cancelToken,
  }) {
    final result = Completer<Map<String, dynamic>>();
    languages.add(targetLanguage);
    subjects.add(subject);
    texts.add(text);
    preparedFlags.add(speechPrepared);
    speeds.add(speed);
    cancelTokens.add(cancelToken);
    requests.add(result);
    return result.future;
  }
}

class _StreamServer implements SamVoiceStreamServer {
  final clips = <SamVoiceClip>[];
  @override
  Future<Uri> register(SamVoiceClip clip) async {
    clips.add(clip);
    return Uri.parse('http://127.0.0.1:1/sam-voice/${clips.length}.mp3');
  }
  @override
  Future<void> close() async {}
}

Map<String, dynamic> _tts() {
  final wav = wrapPcm16AsWav(Uint8List(480), sampleRate: 24000);
  final header = ByteData.sublistView(wav);
  header.setUint32(4, 0xffffffff, Endian.little);
  header.setUint32(40, 0xffffffff, Endian.little);
  return {'audioBase64': base64Encode(wav), 'mimeType': 'audio/wav'};
}

Future<void> _flush() => Future<void>.delayed(Duration.zero);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late ProviderContainer container;
  late _Player player;
  late _Chat chat;
  late _Recorder recorder;
  late TalkToSamNotifier notifier;
  late List<String> timingLogs;
  SamVoiceStreamServer? streamServer;
  setUp(() async {
    streamServer = null;
    player = _Player();
    chat = _Chat();
    recorder = _Recorder();
    timingLogs = [];
    container = ProviderContainer(overrides: [
      apiClientProvider.overrideWithValue(ApiClient(
        diagnostics: PerformanceDiagnostics(enabled: true, log: timingLogs.add),
      )),
      sessionProvider.overrideWith(_Session.new),
      talkToSamAudioPlayerProvider.overrideWithValue(player),
      chatApiServiceProvider.overrideWithValue(chat),
      talkToSamRecorderProvider.overrideWithValue(recorder),
      tutorProvider.overrideWith(_Tutor.new),
      examAccessProvider.overrideWith((ref) => Stream.value(const ExamAccess())),
      samVoiceStreamServerProvider.overrideWith((ref) => streamServer),
    ]);
    await container.read(sessionProvider.future);
    container.listen(examAccessProvider, (_, _) {});
    await container.read(examAccessProvider.future);
    container.listen(tutorProvider, (_, _) {});
    notifier = container.read(talkToSamProvider.notifier);
  });
  tearDown(() {
    container.dispose();
  });

  for (final mode in ['reuse', 'stop', 'short', 'error']) {
    test('Sam $mode preserves approved text and reuses only matching opening audio', () async {
      final subscription = container.listen(tutorProvider, (_, _) {});
      addTearDown(subscription.close);
      await notifier.togglePopup();
      notifier.stopSpeaking();
      chat.requests.single.complete(_tts());
      await _flush();
      final rest = List.filled(20, 'Keep thinking about the concept.').join(' ');
      final text = mode == 'short' ? 'An approved hint.' : 'An approved hint \u{1f355}. $rest';
      final result = {'reply': text, 'speechLanguage': 'en-US', 'speechSubject': 'Science'};
      final send = notifier.sendVoiceQuestion('Explain plants');
      expect(chat.voiceOptions, [true]);
      chat.approvedReplies.single!(result);
      expect(container.read(tutorProvider).approvedReply, text);
      expect(container.read(tutorProvider).sending, isTrue);
      expect(player.plays, 0);
      expect(chat.requests, hasLength(1));
      if (mode == 'stop') notifier.stopResponse();
      if (mode == 'error') {
        chat.replies.single.completeError(Exception('Voice transport failed'));
      } else {
        chat.replies.single.complete({...result,
          if (mode != 'short') 'voiceStart': {'text': 'An approved hint.', 'audioBase64': 'YXVkaW8=', 'mimeType': 'audio/mpeg'}});
      }
      await _flush();
      if (mode == 'stop' || mode == 'error') {
        await send;
        expect(player.plays, 0);
        expect(chat.requests, hasLength(1));
        expect(container.read(tutorProvider).messages.last.text, text);
        expect(container.read(talkToSamProvider).caption, isEmpty);
        if (mode == 'error') expect(container.read(talkToSamProvider).error, contains('voice was interrupted'));
        return;
      }
      expect(chat.requests, hasLength(2));
      if (mode == 'short') {
        expect(chat.texts.last, text);
        chat.requests.last.complete(_tts());
        await _flush();
      } else {
        expect(chat.texts.last, rest);
        expect((player.sources.single as BytesSource).mimeType, 'audio/mpeg');
      }
      expect(player.plays, 1);
      player.complete.add(null);
      await _flush();
      if (mode != 'short') {
        chat.requests.last.complete(_tts());
        await _flush();
        expect(player.plays, 2);
        player.complete.add(null);
      }
      await send;
      expect(chat.scripts, isEmpty);
      expect(container.read(tutorProvider).messages.where((message) => !message.isUser), hasLength(1));
    });
  }

  test('queued speech keeps its preloaded opening and never synthesizes it twice', () async {
    final first = notifier.speak('Hello');
    chat.requests.single.complete(_tts());
    await _flush();
    final rest = List.filled(20, 'Keep thinking about the concept.').join(' ');
    await notifier.speak('An approved hint. $rest',
      voiceStart: {..._tts(), 'text': 'An approved hint.'});
    player.complete.add(null);
    await first;
    await _flush();
    expect(player.plays, 2);
    expect(chat.texts, ['Hello', rest]);
    notifier.stopSpeaking();
    chat.requests.last.completeError(StateError('Stopped'));
    await _flush();
  });

  test('mismatched opening audio is discarded rather than played', () async {
    final speaking = notifier.speak('Approved hint.',
      voiceStart: {..._tts(), 'text': 'An unapproved answer.'});
    expect(player.plays, 0);
    expect(chat.texts, ['Approved hint.']);
    chat.requests.single.complete(_tts());
    await _flush();
    player.complete.add(null);
    await speaking;
  });

  test('Tutor starts a short segment before the remainder is ready without losing caption progress', () async {
    final text = 'First small step. ${List.filled(45, 'Explain the concept').join(' ')}.';
    final speaking = notifier.speak(text, messageId: 'message');
    expect(chat.texts.single, 'First small step.');
    expect(chat.texts.single.length, lessThanOrEqualTo(160));
    chat.requests.first.complete(_tts());
    await _flush();
    expect(player.plays, 1);
    expect(chat.requests, hasLength(2));
    expect(chat.requests.last.isCompleted, isFalse);
    expect(chat.texts.join(' '), text);
    expect(chat.scripts, isEmpty);
    player.complete.add(null);
    await _flush();
    final progress = notifier.voiceProgress.value;
    expect(progress, greaterThan(0));
    expect(progress, lessThan(1));
    chat.requests.last.complete(_tts());
    await _flush();
    expect(player.plays, 2);
    player.durations.add(const Duration(seconds: 10));
    player.positions.add(const Duration(seconds: 1));
    await _flush();
    expect(notifier.voiceProgress.value, greaterThan(progress));
    player.complete.add(null);
    await speaking;
    expect(chat.requests, hasLength(2));
    expect(notifier.voiceProgress.value, 1);
    expect(container.read(talkToSamProvider).speaking, isFalse);
    expect(timingLogs, hasLength(1));
  });

  test('Tutor speed changes affect pending audio, active playback and later segments once', () async {
    final speaking = notifier.speak('First small step. ${List.filled(20, 'Keep learning about plants.').join(' ')}');
    await notifier.setSpeechRate(0.6);
    chat.requests.first.complete(_tts());
    await _flush();
    expect(player.rates.last, 0.6);
    expect(player.plays, 1);
    await notifier.setSpeechRate(1.8);
    expect(player.rates.last, 1.8);
    player.complete.add(null);
    await _flush();
    chat.requests.last.complete(_tts());
    await _flush();
    expect(player.rates.last, 1.8);
    expect(chat.speeds, [1, 1], reason: 'speed is applied by playback, not synthesis as well');
    expect(player.plays, 2);
    player.complete.add(null);
    await speaking;
  });

  test('Tutor speed errors stay visible and keep the previous selection', () async {
    await notifier.setSpeechRate(0.8);
    player.failRate = true;
    await notifier.setSpeechRate(1.4);
    expect(container.read(talkToSamProvider).speechRate, 0.8);
    expect(container.read(talkToSamProvider).error, contains('Unable to change Sam'));
  });

  test('regional Tutor prepares the whole approved explanation once and cancels unused audio on Stop', () async {
    final text = List.filled(35, 'An approved hint').join(' ');
    chat.pendingScript = Completer<Map<String, dynamic>>();
    final speaking = notifier.speak(text, language: 'te-IN', subject: 'Mathematics',
      voiceStart: {..._tts(), 'text': 'First safe hint.'});
    expect(chat.scripts, [text]);
    expect(chat.requests, isEmpty);
    chat.pendingScript!.complete({'speechText': 'First safe hint. $text'});
    await _flush();
    chat.requests.first.complete(_tts());
    await _flush();
    expect(chat.preparedFlags, [true, true]);
    expect(chat.scripts, hasLength(1));
    expect(player.plays, 1);
    notifier.stopSpeaking();
    expect(chat.cancelTokens.every((token) => token!.isCancelled), isTrue);
    chat.requests.last.completeError(StateError('Stopped prefetched audio'));
    await speaking;
    await _flush();
    expect(player.plays, 1);
    expect(container.read(talkToSamProvider).error, isNull);
  });

  test('Tutor uses finalized WAV with MIME and waits for real completion', () async {
    final speaking = notifier.speak('Hello', messageId: 'message', language: 'te-IN', subject: 'Telugu');
    await _flush();
    expect(chat.languages, ['te-IN']);
    expect(chat.subjects, ['Telugu']);
    chat.requests.single.complete(_tts());
    await _flush();
    final source = player.sources.single as BytesSource;
    expect(source.mimeType, 'audio/wav');
    final header = ByteData.sublistView(source.bytes);
    expect(header.getUint32(4, Endian.little), source.bytes.length - 8);
    expect(header.getUint32(40, Endian.little), 480);
    expect(container.read(talkToSamProvider).playingMessageId, 'message');
    expect((jsonDecode(timingLogs.single) as Map)['stage'], 'samVoiceStartup');
    expect((jsonDecode(timingLogs.single) as Map)['outcome'], 'success');
    player.complete.add(null);
    await speaking;
    expect(container.read(talkToSamProvider).speaking, isFalse);
    expect(container.read(talkToSamProvider).error, isNull);
    expect(timingLogs, hasLength(1));
  });

  for (final eventError in [false, true]) {
    test('Tutor surfaces ${eventError ? 'asynchronous' : 'source'} decoder errors', () async {
      player.failSource = !eventError;
      final speaking = notifier.speak('Hello', messageId: 'message');
      chat.requests.single.complete(_tts());
      await _flush();
      if (eventError) player.complete.addError(StateError('decoder failed'), StackTrace.current);
      await speaking;
      expect(container.read(talkToSamProvider).error, contains('voice is unavailable'));
      expect(container.read(talkToSamProvider).speaking, isFalse);
      expect(container.read(talkToSamProvider).playingMessageId, isNull);
      expect(player.complete.hasListener, isFalse);
    });
  }

  test('Tutor plays streamed parts while they download and reports a broken stream', () async {
    final server = _StreamServer();
    streamServer = server;
    final rest = List.filled(20, 'Keep thinking about the concept.').join(' ');
    final speaking = notifier.speak('First small step. $rest');
    await _flush();
    expect(chat.streamTexts, ['First small step.']);
    chat.streams.first.add(Uint8List.fromList([1]));
    await _flush();
    expect((player.sources.single as UrlSource).mimeType, 'audio/mpeg');
    expect(player.plays, 1, reason: 'playback starts before the part finishes downloading');
    expect(chat.streamTexts, ['First small step.', rest], reason: 'the remainder downloads during playback');
    expect(chat.requests, isEmpty, reason: 'no whole-clip request while streaming works');
    await chat.streams.first.close();
    player.complete.add(null);
    await _flush();
    chat.streams.last.add(Uint8List.fromList([2]));
    await _flush();
    expect(player.plays, 2);
    chat.streams.last.addError(StateError('connection reset'));
    await _flush();
    player.complete.add(null);
    await speaking;
    await _flush();
    expect(container.read(talkToSamProvider).error, contains('voice is unavailable'));
    expect(server.clips.every((clip) => clip.closed), isTrue);
  });

  test('stopping pending synthesis prevents late Tutor playback', () async {
    final speaking = notifier.speak('Hello');
    notifier.stopSpeaking();
    chat.requests.single.complete(_tts());
    await speaking;
    expect(player.plays, 0);
    expect((jsonDecode(timingLogs.single) as Map)['outcome'], 'cancelled');
  });

  test('stopping playback releases the completion wait and drops queued speech', () async {
    final speaking = notifier.speak('Hello');
    chat.requests.single.complete(_tts());
    await _flush();
    await notifier.speak('Queued');
    notifier.stopSpeaking();
    await speaking;
    expect(chat.requests.length, 1);
    expect(player.complete.hasListener, isFalse);
    expect(container.read(talkToSamProvider).speaking, isFalse);
  });

  test('the mic records on first tap, sends on second tap and stops a late reply', () async {
    await notifier.togglePopup();
    chat.requests.single.complete(_tts());
    await _flush();
    player.complete.add(null);
    await _flush();
    expect(recorder.starts, 0);

    await notifier.toggleRecording();
    recorder.samples.add(Uint8List.fromList([255, 127, 255, 127]));
    await Future<void>.delayed(const Duration(milliseconds: 700));
    recorder.samples.add(Uint8List.fromList([0, 0, 0, 0]));
    await Future<void>.delayed(const Duration(milliseconds: 1900));
    recorder.samples.add(Uint8List.fromList([0, 0, 0, 0]));
    await _flush();
    expect(container.read(talkToSamProvider).recording, isTrue);
    expect(chat.transcription.isCompleted, isFalse);
    final finish = notifier.toggleRecording();
    await _flush();
    chat.transcription.complete({'text': 'Explain plants'});
    await _flush();
    expect(chat.sent, ['Explain plants']);
    await notifier.toggleRecording();
    chat.replies.single.complete({'reply': 'Late answer'});
    await finish;
    expect(chat.requests.length, 1);
    expect(container.read(tutorProvider).messages.any((m) => m.text == 'Late answer'), isFalse);
    expect(container.read(tutorProvider).sending, isFalse);
  });

  test('closing Sam discards an unfinished transcription', () async {
    await notifier.togglePopup();
    notifier.stopSpeaking();
    chat.requests.single.complete(_tts());
    await notifier.startRecording();
    recorder.samples.add(Uint8List.fromList([0, 0]));
    await _flush();
    final finish = notifier.toggleRecording();
    await _flush();
    await notifier.togglePopup();
    chat.transcription.complete({'text': 'Old question'});
    await finish;
    expect(container.read(talkToSamProvider).recording, isFalse);
    expect(chat.sent, isEmpty);
  });

  for (final mode in ['empty-audio', 'empty-text', 'stop-transcription', 'change-unit', 'change-unit-after-transcription', 'recorder-error']) {
    test('the mic never sends for $mode and remains retryable', () async {
      await notifier.togglePopup();
      notifier.stopSpeaking();
      chat.requests.single.complete(_tts());
      await _flush();
      await notifier.toggleRecording();
      if (mode != 'empty-audio') {
        recorder.samples.add(Uint8List.fromList([0, 1, 0, 1]));
        await _flush();
      }
      if (mode == 'change-unit') (container.read(tutorProvider.notifier) as _Tutor).changeUnit();
      if (mode == 'recorder-error') recorder.failStop = true;
      final finish = notifier.toggleRecording();
      await _flush();
      if (mode == 'stop-transcription') await notifier.toggleRecording();
      if (mode == 'change-unit-after-transcription') (container.read(tutorProvider.notifier) as _Tutor).changeUnit();
      chat.transcription.complete({'text': mode == 'empty-text' ? '' : 'Explain plants'});
      await finish;
      expect(chat.sent, isEmpty);
      expect(container.read(talkToSamProvider).recording, isFalse);
      expect(container.read(talkToSamProvider).busy, isFalse);
      if (mode != 'stop-transcription') expect(container.read(talkToSamProvider).error, isNotEmpty);
    });
  }

  test('the mic shows permission denial without starting recording', () async {
    await notifier.togglePopup();
    notifier.stopSpeaking();
    chat.requests.single.complete(_tts());
    recorder.permission = false;
    await notifier.toggleRecording();
    expect(recorder.starts, 0);
    expect(container.read(talkToSamProvider).error, contains('Microphone permission denied'));
    expect(chat.sent, isEmpty);
  });

  test('the second mic tap sends Explain Back to its existing evaluation flow', () async {
    await notifier.togglePopup();
    notifier.stopSpeaking();
    chat.requests.single.complete(_tts());
    final tutor = container.read(tutorProvider.notifier) as _Tutor;
    tutor.enableExplainBack();
    await notifier.toggleRecording();
    recorder.samples.add(Uint8List.fromList([0, 1]));
    await _flush();
    final finish = notifier.toggleRecording();
    await _flush();
    chat.transcription.complete({'text': 'Plants use sunlight'});
    await finish;
    expect(tutor.explanations, ['Plants use sunlight']);
    expect(chat.sent, isEmpty);
    expect(container.read(talkToSamProvider).open, isFalse);
  });
}
