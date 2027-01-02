import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:audioplayers/audioplayers.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:record/record.dart';
import '../services/sam_voice_stream.dart';

import '../utils/tutor_text.dart';
import '../utils/voice_envelope.dart';
import '../utils/wav_encoder.dart';
import '../utils/sam_speech_chunks.dart';
import 'session_provider.dart';
import 'tutor_providers.dart';

class QuickSamMessage {
  final bool isUser;
  final String text;
  // Sam's on-device greeting — shown, but never sent back as history.
  final bool local;

  const QuickSamMessage({required this.isUser, required this.text, this.local = false});
}

class QuickSamState {
  final bool open;
  final List<QuickSamMessage> messages;
  final List<String> followups;
  final bool sending;
  // The reply as it streams in; shown until the finished message replaces it.
  final String partial;
  final bool recording;
  final bool transcribing;
  // True only while Sam's voice is audible — drives the avatar's talking.
  final bool voicePlaying;
  final bool speechActive;
  final bool muted;
  final int speechRate;
  final String? error;
  final String? homeworkId;
  // The paused Visual Learning moment ({lessonId, scene, timeMs}) being asked about.
  final Map<String, Object>? video;

  const QuickSamState({
    this.open = false,
    this.messages = const [],
    this.followups = const [],
    this.sending = false,
    this.partial = '',
    this.recording = false,
    this.transcribing = false,
    this.voicePlaying = false,
    this.speechActive = false,
    this.muted = false,
    this.speechRate = 1,
    this.error,
    this.homeworkId,
    this.video,
  });

  QuickSamState copyWith({
    bool? open,
    List<QuickSamMessage>? messages,
    List<String>? followups,
    bool? sending,
    String? partial,
    bool? recording,
    bool? transcribing,
    bool? voicePlaying,
    bool? speechActive,
    bool? muted,
    int? speechRate,
    String? error,
    bool clearError = false,
    Map<String, Object>? video,
  }) => QuickSamState(
    open: open ?? this.open,
    messages: messages ?? this.messages,
    followups: followups ?? this.followups,
    sending: sending ?? this.sending,
    partial: partial ?? this.partial,
    recording: recording ?? this.recording,
    transcribing: transcribing ?? this.transcribing,
    voicePlaying: voicePlaying ?? this.voicePlaying,
    speechActive: speechActive ?? this.speechActive,
    muted: muted ?? this.muted,
    speechRate: speechRate ?? this.speechRate,
    error: clearError ? null : (error ?? this.error),
    homeworkId: homeworkId,
    video: video ?? this.video,
  );
}

final quickSamAudioPlayerProvider = Provider<AudioPlayer>((ref) => AudioPlayer());

/// Home-page class-wide chat. Closing forgets the conversation.
class QuickSamNotifier extends Notifier<QuickSamState> {
  AudioRecorder? _recorder;
  AudioRecorder get _activeRecorder => _recorder ??= AudioRecorder();
  late final AudioPlayer _player;
  StreamSubscription<Uint8List>? _recordingSub;
  final List<int> _pcmBuffer = [];
  Timer? _recordingCap;
  CancelToken? _cancel;
  CancelToken? _speechCancel;
  // Bumped on every close so late replies/audio from a closed session are dropped.
  int _session = 0;
  int _speechRevision = 0;
  Completer<void>? _audioDone;

  VoiceEnvelope? _envelope;
  Duration _anchorPosition = Duration.zero;
  final Stopwatch _anchorClock = Stopwatch();

  @override
  QuickSamState build() {
    _player = ref.read(quickSamAudioPlayerProvider);
    final stateSub = _player.onPlayerStateChanged.listen((s) {
      if (s != PlayerState.playing && state.voicePlaying) {
        state = state.copyWith(voicePlaying: false);
      }
    });
    final positionSub = _player.onPositionChanged.listen((p) {
      _anchorPosition = p;
      _anchorClock
        ..reset()
        ..start();
      if (!state.voicePlaying && p > Duration.zero && _player.state == PlayerState.playing) {
        state = state.copyWith(voicePlaying: true);
      }
    });
    final completeSub = _player.onPlayerComplete.listen(
      (_) {
        if (!(_audioDone?.isCompleted ?? true)) _audioDone!.complete();
      },
      onError: (Object error, StackTrace stack) {
        debugPrint('Quick Sam audio playback failed: $error\n$stack');
        unawaited(_stopAudio());
        state = state.copyWith(voicePlaying: false, error: 'Sam’s voice stopped unexpectedly. You can still read the reply.');
      },
    );
    ref.onDispose(() {
      _session++;
      _speechRevision++;
      _speechCancel?.cancel();
      if (!(_audioDone?.isCompleted ?? true)) _audioDone!.complete();
      stateSub.cancel();
      positionSub.cancel();
      completeSub.cancel();
      _recordingCap?.cancel();
      _recordingSub?.cancel();
      _cancel?.cancel();
      _recorder?.dispose();
      _player.dispose();
    });
    return const QuickSamState();
  }

  String get _studentId => ref.read(sessionProvider).value?.userId ?? '';

  /// Loudness/brightness of Sam's voice for lip-sync (same as the AI Tutor's Sam).
  ({double level, double bright})? sampleVoice() {
    final env = _envelope;
    if (env == null) return null;
    if (_player.state != PlayerState.playing || !_anchorClock.isRunning) return (level: 0, bright: 0.4);
    final sinceAnchor = math.min(_anchorClock.elapsedMilliseconds, 400) * state.speechRate;
    return env.at(_anchorPosition + Duration(milliseconds: sinceAnchor));
  }

  void open({String firstName = '', String? homeworkId, Map<String, Object>? video}) {
    _session++;
    _cancel?.cancel();
    _cancel = null;
    final stopped = _stopAudio();
    final session = _session;
    final revision = _speechRevision;
    final hi = firstName.isNotEmpty ? 'Hi $firstName!' : 'Hi!';
    final greeting = video != null
        ? '$hi 👋 I paused your video. What would you like me to explain?'
        : "$hi 👋 I'm Sam. What would you like to learn today? You can ask me about any of your class subjects. You don't need to select a unit.";
    state = QuickSamState(
      open: true,
      video: video,
      followups: video != null ? const ['Explain this part', 'Why is it like this?'] : const [],
      muted: state.muted,
      speechRate: state.speechRate,
      homeworkId: homeworkId,
      speechActive: !state.muted && homeworkId == null,
      messages: [
        QuickSamMessage(
          isUser: false,
          local: true,
          text: greeting,
        ),
      ],
    );
    if (!state.muted && homeworkId == null) {
      unawaited(_greet(stopped, greeting, session, revision));
    }
  }

  Future<void> _greet(Future<void> stopped, String greeting, int session, int revision) async {
    await stopped;
    if (session != _session || revision != _speechRevision || !state.open) return;
    if (state.error != null) {
      state = state.copyWith(speechActive: false);
      return;
    }
    await _speak(greeting, session);
  }

  /// The video may have moved on while a small chat stayed open beside it.
  void updateVideo(Map<String, Object> video) => state = state.copyWith(video: video);

  /// Ends the session and forgets the whole conversation.
  Future<void> close() async {
    _session++;
    _cancel?.cancel();
    _cancel = null;
    await _stopRecorder();
    await _stopAudio();
    state = QuickSamState(muted: state.muted, speechRate: state.speechRate);
  }

  Future<void> send(String raw) async {
    final text = raw.trim();
    final studentId = _studentId;
    if (text.isEmpty || state.sending || studentId.isEmpty) return;
    final session = _session;
    final history = state.messages
        .where((m) => !m.local)
        .toList()
        .reversed
        .take(12)
        .toList()
        .reversed
        .map((m) => {'role': m.isUser ? 'user' : 'assistant', 'content': m.text})
        .toList();
    state = state.copyWith(
      messages: [
        ...state.messages,
        QuickSamMessage(isUser: true, text: text),
      ],
      followups: const [],
      sending: true,
      clearError: true,
    );
    await _stopAudio();
    if (session != _session) return;
    final cancel = CancelToken();
    _cancel = cancel;
    try {
      final res = await ref
          .read(chatApiServiceProvider)
          .sendQuickChat(studentId: studentId, message: text, recentMessages: history, cancelToken: cancel, homeworkId: state.homeworkId, video: state.video,
              onDelta: (chunk) {
                if (session == _session && identical(_cancel, cancel)) state = state.copyWith(partial: state.partial + chunk);
              });
      if (session != _session) return;
      var reply = (res['reply'] as String? ?? '').trim();
      if (reply.isEmpty) reply = "Sorry, I couldn't come up with an answer. Try asking in a different way.";
      final followups = (res['followups'] as List? ?? []).map((e) => e.toString()).take(3).toList();
      state = state.copyWith(
        messages: [
          ...state.messages,
          QuickSamMessage(isUser: false, text: reply),
        ],
        followups: followups,
        sending: false,
        partial: '',
      );
      unawaited(_speak(reply, session, language: res['speechLanguage'] as String? ?? 'en-US', subject: res['speechSubject'] as String? ?? ''));
    } catch (error, stack) {
      if (session != _session) return;
      debugPrint('Quick Sam chat failed: $error\n$stack');
      state = state.copyWith(sending: false, partial: '', error: error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (identical(_cancel, cancel)) _cancel = null;
    }
  }

  Future<void> _speak(String text, int session, {String language = 'en-US', String subject = ''}) async {
    var speech = tutorSpeechText(text);
    if (speech.isEmpty || state.muted || _studentId.isEmpty) return;
    final revision = _speechRevision;
    final cancel = CancelToken();
    _speechCancel = cancel;
    bool valid() => session == _session && revision == _speechRevision && !state.muted;
    final service = ref.read(chatApiServiceProvider);
    final studentId = _studentId;
    final speechPrepared = language != 'en-US';
    state = state.copyWith(speechActive: true);
    final streaming = ref.read(samVoiceStreamServerProvider);
    Future<SamVoice> prepare(String chunk) => prepareSamVoice(service, streaming, chunk, studentId,
      targetLanguage: language, speed: 1, subject: subject, speechPrepared: speechPrepared, cancel: cancel);

    try {
      if (speechPrepared) {
        final result = await service.prepareSamSpeech(speech, studentId, targetLanguage: language, subject: subject, cancelToken: cancel);
        if (!valid()) return;
        speech = (result['speechText'] as String? ?? '').trim();
        if (speech.isEmpty) throw StateError('Sam returned an empty spoken explanation');
      }
      final chunks = splitSamSpeech(speech);
      var pending = prepare(chunks.first);
      for (var i = 0; i < chunks.length; i++) {
        final result = await pending;
        if (!valid()) return;
        if (result.error != null) throw result.error!;
        if (i + 1 < chunks.length) pending = prepare(chunks[i + 1]);
        _envelope = null;
        _anchorPosition = Duration.zero;
        _anchorClock.reset();
        final done = Completer<void>();
        _audioDone = done;
        final source = await setSamVoiceSource(_player, streaming, result);
        if (!valid()) return;
        // Streamed MP3 has no waveform to analyse; the avatar uses procedural lip-sync.
        _envelope = source is BytesSource && source.mimeType == 'audio/wav' ? VoiceEnvelope.fromWav(source.bytes) : null;
        await _player.setPlaybackRate(state.speechRate.toDouble());
        if (!valid()) return;
        await _player.resume();
        await done.future;
        if (!valid()) return;
        final streamFailure = result.clip?.failure;
        if (streamFailure != null) throw streamFailure;
        state = state.copyWith(voicePlaying: false);
      }
    } catch (error, stack) {
      if (!valid()) return;
      debugPrint('Quick Sam voice failed: $error\n$stack');
      if (valid()) state = state.copyWith(voicePlaying: false, error: 'Sam’s voice is unavailable. You can still read the reply.');
    } finally {
      cancel.cancel();
      if (identical(_speechCancel, cancel)) _speechCancel = null;
      if (valid()) {
        _audioDone = null;
        state = state.copyWith(speechActive: false);
      }
    }
  }

  Future<void> setSpeechRate(int rate) async {
    if (![1, 2].contains(rate)) throw ArgumentError.value(rate, 'rate');
    final oldRate = state.speechRate;
    if (_anchorClock.isRunning) {
      _anchorPosition += Duration(milliseconds: math.min(_anchorClock.elapsedMilliseconds, 400) * oldRate);
      _anchorClock.reset();
    }
    state = state.copyWith(speechRate: rate);
    try {
      await _player.setPlaybackRate(rate.toDouble());
    } catch (error, stack) {
      debugPrint('Quick Sam speed change failed: $error\n$stack');
      if (state.speechRate == rate) state = state.copyWith(speechRate: oldRate, error: 'Unable to change Sam’s speed. Please try again.');
    }
  }

  Future<void> _stopAudio() async {
    _speechRevision++;
    _speechCancel?.cancel();
    _speechCancel = null;
    if (!(_audioDone?.isCompleted ?? true)) _audioDone!.complete();
    _audioDone = null;
    _envelope = null;
    _anchorClock.stop();
    if (state.voicePlaying || state.speechActive) state = state.copyWith(voicePlaying: false, speechActive: false);
    try {
      await _player.stop();
    } catch (error, stack) {
      debugPrint('Quick Sam audio stop failed: $error\n$stack');
      state = state.copyWith(error: 'Unable to stop Sam’s voice. Please close Sam and try again.');
    }
  }

  Future<void> stopSpeaking() => _stopAudio();

  Future<void> toggleMute() async {
    final muted = !state.muted;
    state = state.copyWith(muted: muted);
    if (muted) await _stopAudio();
  }

  Future<void> toggleRecording() async {
    if (state.speechActive) {
      await stopSpeaking();
      return;
    }
    if (state.recording) {
      await _finishRecording();
      return;
    }
    if (state.sending || state.transcribing) return;
    await _stopAudio();
    try {
      if (!await _activeRecorder.hasPermission()) {
        state = state.copyWith(error: 'Microphone permission denied. You can type your question instead.');
        return;
      }
      _pcmBuffer.clear();
      final stream = await _activeRecorder.startStream(
        const RecordConfig(
          encoder: AudioEncoder.pcm16bits,
          sampleRate: 16000,
          numChannels: 1,
          autoGain: true,
          echoCancel: true,
          noiseSuppress: true,
          androidConfig: AndroidRecordConfig(audioSource: AndroidAudioSource.voiceRecognition),
        ),
      );
      _recordingSub = stream.listen(_pcmBuffer.addAll);
      // A forgotten mic never records forever.
      _recordingCap = Timer(const Duration(seconds: 30), () => unawaited(_finishRecording()));
      state = state.copyWith(recording: true, clearError: true);
    } catch (_) {
      state = state.copyWith(error: 'Microphone is not available. You can type your question instead.');
    }
  }

  Future<void> _finishRecording() async {
    if (!state.recording) return;
    final session = _session;
    await _stopRecorder();
    final pcm = Uint8List.fromList(_pcmBuffer);
    _pcmBuffer.clear();
    if (pcm.length < 3200) {
      state = state.copyWith(error: "I couldn't catch that. Try again!");
      return;
    }
    state = state.copyWith(transcribing: true, clearError: true);
    try {
      final wav = wrapPcm16AsWav(pcm, sampleRate: 16000, numChannels: 1);
      final res = await ref.read(chatApiServiceProvider).transcribeTutorAudio(_studentId, {
        'audioBase64': base64Encode(wav),
        'mimeType': 'audio/wav',
      });
      if (session != _session) return;
      final heard = (res['text'] as String? ?? '').trim();
      state = state.copyWith(transcribing: false);
      if (heard.isEmpty) {
        state = state.copyWith(error: "I couldn't catch that. Try again!");
        return;
      }
      await send(heard);
    } catch (_) {
      if (session != _session) return;
      state = state.copyWith(transcribing: false, error: "I couldn't catch that. Try again!");
    }
  }

  Future<void> _stopRecorder() async {
    _recordingCap?.cancel();
    _recordingCap = null;
    await _recordingSub?.cancel();
    _recordingSub = null;
    try {
      final recorder = _recorder;
      if (recorder != null && await recorder.isRecording()) await recorder.stop();
    } catch (_) {
      /* ignore */
    }
    if (state.recording) state = state.copyWith(recording: false);
  }
}

final quickSamProvider = NotifierProvider<QuickSamNotifier, QuickSamState>(QuickSamNotifier.new);
