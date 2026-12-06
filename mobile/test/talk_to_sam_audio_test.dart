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
import 'package:mobile/state/exam_access_provider.dart';
import 'package:mobile/state/session_provider.dart';
import 'package:mobile/state/talk_to_sam_provider.dart';
import 'package:mobile/state/tutor_providers.dart';
import 'package:mobile/utils/wav_encoder.dart';

class _Session extends SessionNotifier {
  @override
  Future<Session?> build() async => const Session(role: 'student', userId: 'student', token: 'fixture');
}

class _Player implements AudioPlayer {
  final complete = StreamController<void>.broadcast();
  final sources = <Source>[];
  int plays = 0;
  bool failSource = false;
  @override
  Stream<PlayerState> get onPlayerStateChanged => const Stream.empty();
  @override
  Stream<Duration> get onPositionChanged => const Stream.empty();
  @override
  Stream<Duration> get onDurationChanged => const Stream.empty();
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
  Future<void> dispose() async => complete.close();
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Recorder implements AudioRecorder {
  final samples = StreamController<Uint8List>.broadcast();
  int starts = 0;
  @override
  Future<bool> hasPermission({bool request = true}) async => true;
  @override
  Future<Stream<Uint8List>> startStream(RecordConfig config) async {
    starts++;
    return samples.stream;
  }
  @override
  Future<String?> stop() async => null;
  @override
  Future<void> dispose() => samples.close();
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Tutor extends TutorNotifier {
  @override
  TutorState build() {
    super.build();
    return const TutorState(subject: 'Science', lesson: CurriculumLesson(id: 'unit', title: 'Plants', subject: 'Science'));
  }
}

class _Chat extends ChatApiService {
  _Chat() : super(ApiClient());
  final requests = <Completer<Map<String, dynamic>>>[];
  final languages = <String>[];
  final subjects = <String>[];
  final transcription = Completer<Map<String, dynamic>>();
  final sent = <String>[];
  final replies = <Completer<Map<String, dynamic>>>[];

  @override
  Future<Map<String, dynamic>> transcribeTutorAudio(String studentId, Map<String, dynamic> payload) => transcription.future;

  @override
  Future<Map<String, dynamic>> sendChat({
    required String studentId, required String message, required String conversationId,
    List<Map<String, String>> recentMessages = const [], String? lessonId, String? lessonTitle,
    String? lessonSubject, List<String> imageDataUrls = const [], List<String> imageNames = const [],
    CancelToken? cancelToken,
  }) {
    sent.add(message);
    final reply = Completer<Map<String, dynamic>>();
    replies.add(reply);
    return reply.future;
  }
  @override
  Future<Map<String, dynamic>> generateLocalTtsAudio(
    String text, String studentId, {
    String targetLanguage = 'en-US', String? voice, double speed = 1, String? format, String subject = '', bool speechPrepared = false,
  }) {
    final result = Completer<Map<String, dynamic>>();
    languages.add(targetLanguage);
    subjects.add(subject);
    requests.add(result);
    return result.future;
  }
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
  setUp(() async {
    player = _Player();
    chat = _Chat();
    recorder = _Recorder();
    container = ProviderContainer(overrides: [
      sessionProvider.overrideWith(_Session.new),
      talkToSamAudioPlayerProvider.overrideWithValue(player),
      chatApiServiceProvider.overrideWithValue(chat),
      talkToSamRecorderProvider.overrideWithValue(recorder),
      tutorProvider.overrideWith(_Tutor.new),
      examAccessProvider.overrideWith((ref) => Stream.value(const ExamAccess())),
    ]);
    await container.read(sessionProvider.future);
    container.listen(examAccessProvider, (_, _) {});
    await container.read(examAccessProvider.future);
    notifier = container.read(talkToSamProvider.notifier);
  });
  tearDown(() {
    container.dispose();
  });

  test('Tutor uses finalized WAV with MIME and waits for real completion', () async {
    final speaking = notifier.speak('Hello', messageId: 'message', language: 'te-IN', subject: 'Telugu');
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
    player.complete.add(null);
    await speaking;
    expect(container.read(talkToSamProvider).speaking, isFalse);
    expect(container.read(talkToSamProvider).error, isNull);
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

  test('stopping pending synthesis prevents late Tutor playback', () async {
    final speaking = notifier.speak('Hello');
    notifier.stopSpeaking();
    chat.requests.single.complete(_tts());
    await speaking;
    expect(player.plays, 0);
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

  test('recording is manual, transcript is reviewed, and Stop blocks a late reply', () async {
    await notifier.togglePopup();
    chat.requests.single.complete(_tts());
    await _flush();
    player.complete.add(null);
    await _flush();
    expect(recorder.starts, 0);

    await notifier.startRecording();
    recorder.samples.add(Uint8List.fromList([255, 127, 255, 127]));
    await Future<void>.delayed(const Duration(milliseconds: 700));
    recorder.samples.add(Uint8List.fromList([0, 0, 0, 0]));
    await Future<void>.delayed(const Duration(milliseconds: 1900));
    recorder.samples.add(Uint8List.fromList([0, 0, 0, 0]));
    await _flush();
    expect(container.read(talkToSamProvider).recording, isTrue);
    expect(chat.transcription.isCompleted, isFalse);
    final finish = notifier.stopRecordingForReview();
    await _flush();
    chat.transcription.complete({'text': 'Explain plants'});
    await finish;
    expect(container.read(talkToSamProvider).transcript, 'Explain plants');
    expect(chat.sent, isEmpty);

    notifier.updateTranscript('Explain plant roots');
    final send = notifier.sendTranscript();
    expect(chat.sent, ['Explain plant roots']);
    notifier.stopResponse();
    chat.replies.single.complete({'reply': 'Late answer'});
    await send;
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
    final finish = notifier.stopRecordingForReview();
    await _flush();
    await notifier.togglePopup();
    chat.transcription.complete({'text': 'Old question'});
    await finish;
    expect(container.read(talkToSamProvider).transcript, isEmpty);
    expect(chat.sent, isEmpty);
  });
}
