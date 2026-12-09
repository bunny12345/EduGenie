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
import '../utils/performance_diagnostics.dart';
import '../utils/sam_speech_chunks.dart';
import 'session_provider.dart';
import 'exam_access_provider.dart';
import 'tutor_providers.dart';

class TalkToSamState {
  final bool open;
  final bool recording;
  final bool speaking;
  final bool busy; // transcribing / waiting for AI reply
  final String? error;
  final bool sessionActive;
  // Which chat message's own "Play Voice" button (if any) is currently
  // loading TTS / playing — null while Sam's own greeting/reply is
  // speaking (not tied to a specific message) or nothing is playing.
  final String? loadingMessageId;
  final String? playingMessageId;
  // True only while Sam's voice is actually audible (not while TTS is still
  // being fetched) — drives when the animated avatar talks and gestures.
  final bool voicePlaying;
  // Raw text Sam is currently speaking (shown as the scrolling caption).
  final String caption;
  final double speechRate;

  const TalkToSamState({
    this.open = false,
    this.recording = false,
    this.speaking = false,
    this.busy = false,
    this.error,
    this.sessionActive = false,
    this.loadingMessageId,
    this.playingMessageId,
    this.voicePlaying = false,
    this.caption = '',
    this.speechRate = 1,
  });

  TalkToSamState copyWith({
    bool? open,
    bool? recording,
    bool? speaking,
    bool? busy,
    String? error,
    bool? sessionActive,
    String? loadingMessageId,
    bool clearLoadingMessageId = false,
    String? playingMessageId,
    bool clearPlayingMessageId = false,
    bool? voicePlaying,
    String? caption,
    double? speechRate,
  }) =>
      TalkToSamState(
        open: open ?? this.open,
        recording: recording ?? this.recording,
        speaking: speaking ?? this.speaking,
        busy: busy ?? this.busy,
        error: error,
        sessionActive: sessionActive ?? this.sessionActive,
        loadingMessageId: clearLoadingMessageId ? null : (loadingMessageId ?? this.loadingMessageId),
        playingMessageId: clearPlayingMessageId ? null : (playingMessageId ?? this.playingMessageId),
        voicePlaying: voicePlaying ?? this.voicePlaying,
        caption: caption ?? this.caption,
        speechRate: speechRate ?? this.speechRate,
      );
}

final talkToSamAudioPlayerProvider = Provider<AudioPlayer>((ref) => AudioPlayer());
final talkToSamRecorderProvider = Provider<AudioRecorder>((ref) => AudioRecorder());

/// "Talk to Sam" records on the first mic tap and sends on the second.
/// Recording uses `record`'s cross-platform PCM16 stream (wrapped as WAV
/// before upload); playback uses `audioplayers` with in-memory bytes.
class TalkToSamNotifier extends Notifier<TalkToSamState> {
  AudioRecorder? _recorder;
  AudioRecorder get _activeRecorder {
    _recorder ??= ref.read(talkToSamRecorderProvider);
    return _recorder!;
  }
  late final AudioPlayer _player;
  int _speechRevision = 0;
  CancelToken? _speechCancel;
  int _inputRevision = 0;
  Completer<void>? _audioDone;
  StreamSubscription<Uint8List>? _recordingSub;
  final List<int> _pcmBuffer = [];
  ({String subject, String? lessonId})? _recordingContext;

  // Queued speech requests — mirrors web's `samSpeakQueueRef`: if `speak()`
  // is called while audio is already playing (e.g. a message's own "Play
  // Voice" tapped while Sam is mid-reply), queue it instead of clobbering
  // the current playback.
  final List<_QueuedSpeech> _speakQueue = [];

  // 0..1 position of the current reply's audio — the caption scrolls with it.
  final ValueNotifier<double> voiceProgress = ValueNotifier<double>(0);
  Duration _voiceDuration = Duration.zero;
  int _spokenCharacters = 0;
  int _segmentCharacters = 0;
  int _totalCharacters = 0;

  // Loudness timeline of the reply being played + a playback clock anchored to
  // the player's last reported position, so the avatar's mouth can follow the
  // audio frame-by-frame between the player's (coarse) position callbacks.
  VoiceEnvelope? _envelope;
  Duration _anchorPosition = Duration.zero;
  final Stopwatch _anchorClock = Stopwatch();

  @override
  TalkToSamState build() {
    _player = ref.read(talkToSamAudioPlayerProvider);
    // Voice counts as "playing" only once audio actually advances, so the
    // avatar never starts talking before the sound does.
    final stateSub = _player.onPlayerStateChanged.listen((s) {
      if (s != PlayerState.playing && state.voicePlaying) {
        state = state.copyWith(voicePlaying: false, error: state.error);
      }
    });
    final durationSub = _player.onDurationChanged.listen(
      (d) => _voiceDuration = d,
      onError: (Object error, StackTrace stack) {
        debugPrint('Sam audio duration failed: $error\n$stack');
      },
    );
    final positionSub = _player.onPositionChanged.listen((p) {
      _anchorPosition = p;
      _anchorClock
        ..reset()
        ..start();
      if (_voiceDuration.inMilliseconds > 0) {
        final fraction = (p.inMilliseconds / _voiceDuration.inMilliseconds).clamp(0.0, 1.0);
        voiceProgress.value = _totalCharacters > 0
            ? ((_spokenCharacters + fraction * _segmentCharacters) / _totalCharacters).clamp(0.0, 1.0)
            : fraction;
      }
      if (!state.voicePlaying && p > Duration.zero && _player.state == PlayerState.playing) {
        state = state.copyWith(voicePlaying: true, error: state.error);
      }
    });
    ref.onDispose(() {
      _speechRevision++;
      _speechCancel?.cancel();
      _inputRevision++;
      if (!(_audioDone?.isCompleted ?? true)) _audioDone!.complete();
      stateSub.cancel();
      durationSub.cancel();
      positionSub.cancel();
      voiceProgress.dispose();
      _recordingSub?.cancel();
      _recorder?.dispose();
      _player.dispose();
    });
    return const TalkToSamState();
  }

  /// Current loudness/brightness of Sam's voice for lip-sync, or null when the
  /// audio couldn't be analysed (the avatar then falls back to procedural syllables).
  ({double level, double bright})? sampleVoice() {
    final env = _envelope;
    if (env == null) return null;
    if (_player.state != PlayerState.playing || !_anchorClock.isRunning) return (level: 0, bright: 0.4);
    final sinceAnchor = math.min(_anchorClock.elapsedMilliseconds, 400);
    return env.at(_anchorPosition + Duration(milliseconds: (sinceAnchor * state.speechRate).round()));
  }

  Future<void> setSpeechRate(double rate) async {
    if (!rate.isFinite || rate < 0.6 || rate > 1.8) {
      throw ArgumentError.value(rate, 'rate');
    }
    final oldRate = state.speechRate;
    if (_anchorClock.isRunning) {
      _anchorPosition += Duration(milliseconds: (math.min(_anchorClock.elapsedMilliseconds, 400) * oldRate).round());
      _anchorClock.reset();
    }
    state = state.copyWith(speechRate: rate, error: state.error);
    try {
      await _player.setPlaybackRate(rate);
    } catch (error, stack) {
      debugPrint('Sam speed change failed: $error\n$stack');
      if (ref.mounted && state.speechRate == rate) {
        state = state.copyWith(speechRate: oldRate, error: 'Unable to change Sam’s speed. Please try again.');
      }
    }
  }

  Future<void> togglePopup() async {
    if (state.open) {
      _inputRevision++;
      state = state.copyWith(sessionActive: false, error: '');
      stopSpeaking();
      ref.read(tutorProvider.notifier).stopSending();
      await _stopRecordingSilently();
      _speakQueue.clear();
      state = TalkToSamState(speechRate: state.speechRate);
      return;
    }
    state = state.copyWith(open: true, sessionActive: true, error: '');
    final lessonTitle = ref.read(tutorProvider).lesson?.title ?? '';
    final greeting = lessonTitle.isNotEmpty
        ? "Hey! Ready to continue with $lessonTitle? Ask me anything or just say teach me and I'll start!"
        : "Hey! I'm Sam, your study buddy. What would you like to learn today?";
    unawaited(speak(greeting, requireSession: true));
  }

  /// [requireSession] gates playback on the Sam popup still being open —
  /// used for Sam's own voice-loop responses (greeting / spoken replies) so
  /// a closed popup can't suddenly start talking. A standalone message's
  /// "Play Voice" tap (which also calls this method, but outside the Sam
  /// popup session) leaves it false so it always plays, mirroring web's
  /// separate `chatVoicePlayId` message-audio system vs. session-gated
  /// `speakSamResponse()`.
  ///
  /// [messageId] identifies which chat message's own "Play Voice" button (if
  /// any) triggered this — drives `loadingMessageId`/`playingMessageId` so
  /// that specific button can show "Generating Voice..."/"Stop Voice" while
  /// every other message's button is disabled, mirroring web's
  /// `chatVoiceLoadingId`/`chatVoicePlayId`.
  Future<void> speak(String text, {bool requireSession = false, String? messageId, String language = 'en-US', String subject = '', Map<String, dynamic>? voiceStart}) async {
    final cleanText = text.trim();
    if (cleanText.isEmpty) return;
    if (state.speaking) {
      _speakQueue.add(_QueuedSpeech(cleanText, requireSession, messageId, language, subject, voiceStart));
      return;
    }
    await _playSpeech(cleanText, requireSession, messageId, language, subject, voiceStart);
  }

  Future<void> _playSpeech(String text, bool requireSession, String? messageId, String language, String subject, Map<String, dynamic>? voiceStart) async {
    final studentId = ref.read(sessionProvider).value?.userId ?? '';
    if (studentId.isEmpty) return;
    final diagnostics = ref.read(apiClientProvider).diagnostics;
    final startupTimer = diagnostics.start();
    final revision = _speechRevision;
    final cancel = CancelToken();
    _speechCancel = cancel;
    bool valid() => ref.mounted && revision == _speechRevision;
    StreamSubscription<void>? completeSub;
    var failed = false;
    voiceProgress.value = 0;
    _voiceDuration = Duration.zero;
    state = state.copyWith(
      speaking: true,
      loadingMessageId: messageId,
      clearLoadingMessageId: messageId == null,
      caption: requireSession ? text : null,
    );
    try {
      final service = ref.read(chatApiServiceProvider);
      final speechPrepared = language != 'en-US';
      var speech = tutorSpeechText(text);
      if (language == 'en-US') {
        speech = speech.replaceAllMapped(RegExp(r'\s+([.!?,;:])'), (match) => match.group(1)!);
      }
      if (speechPrepared) {
        final result = await service.prepareSamSpeech(speech, studentId, targetLanguage: language, subject: subject, cancelToken: cancel);
        if (!valid()) return;
        speech = (result['speechText'] as String? ?? '').trim();
        if (speech.isEmpty || speech.length > 2200) throw StateError('Sam returned an incomplete or overlong spoken explanation');
      } else if (speech.length > 2200) {
        speech = speech.substring(0, 2200);
      }
      final parts = speech.length <= 160 ? [speech] : splitSamSpeech(speech);
      if (parts.isEmpty) throw StateError('Sam returned an empty spoken explanation');
      final chunks = parts.length > 1 ? [parts.first, parts.skip(1).join(' ')] : parts;
      _spokenCharacters = 0;
      _totalCharacters = chunks.fold(0, (sum, chunk) => sum + chunk.length);
      final streaming = ref.read(samVoiceStreamServerProvider);
      Future<SamVoice> prepare(String chunk) => prepareSamVoice(service, streaming, chunk, studentId,
        targetLanguage: language, speed: 1, subject: subject, speechPrepared: speechPrepared, cancel: cancel);
      var pending = language == 'en-US' && voiceStart?['text'] == chunks.first
          ? Future<SamVoice>.value((
              tts: voiceStart,
              clip: null,
              error: voiceStart?['error'] != null ? StateError(voiceStart!['error'].toString()) : null,
            ))
          : prepare(chunks.first);
      for (var i = 0; i < chunks.length; i++) {
        final result = await pending;
        if (!valid()) return;
        if (result.error != null) throw result.error!;
        final access = ref.read(examAccessProvider);
        final aborted = !access.hasValue || access.value!.blocked ||
            (requireSession && !state.sessionActive);
        if (aborted) return;
        if (i + 1 < chunks.length) pending = prepare(chunks[i + 1]);
        _segmentCharacters = chunks[i].length;
        _voiceDuration = Duration.zero;
        state = state.copyWith(
          clearLoadingMessageId: true,
          playingMessageId: messageId,
          clearPlayingMessageId: messageId == null,
        );
        _envelope = null;
        _anchorPosition = Duration.zero;
        _anchorClock.reset();
        final completer = Completer<void>();
        _audioDone = completer;
        Object? playbackError;
        await completeSub?.cancel();
        completeSub = _player.onPlayerComplete.listen(
          (_) {
            if (!completer.isCompleted) completer.complete();
          },
          onError: (Object error, StackTrace stack) {
            playbackError = error;
            debugPrint('Sam audio playback failed: $error\n$stack');
            if (!completer.isCompleted) completer.complete();
          },
        );
        final source = await setSamVoiceSource(_player, streaming, result);
        if (!valid()) return;
        if (playbackError != null) throw playbackError!;
        // Streamed MP3 has no waveform to analyse; the avatar uses procedural lip-sync.
        _envelope = source is BytesSource && source.mimeType == 'audio/wav' ? VoiceEnvelope.fromWav(source.bytes) : null;
        await _player.setPlaybackRate(state.speechRate);
        if (!valid()) return;
        await _player.resume();
        if (i == 0) diagnostics.finish(startupTimer, stage: PerformanceStage.samVoiceStartup, outcome: PerformanceOutcome.success);
        await completer.future;
        if (!valid()) return;
        if (playbackError != null) throw playbackError!;
        final streamFailure = result.clip?.failure;
        if (streamFailure != null) throw streamFailure;
        _spokenCharacters += chunks[i].length;
        voiceProgress.value = _spokenCharacters / _totalCharacters;
        _envelope = null;
        _anchorClock.stop();
        state = state.copyWith(voicePlaying: false, error: state.error);
      }
    } catch (error, stack) {
      if (!valid()) return;
      debugPrint('Sam voice failed: $error\n$stack');
      failed = true;
      if (valid()) {
        _speakQueue.clear();
        state = state.copyWith(error: 'Sam’s voice is unavailable. You can still read the reply.');
        try {
          await _player.stop();
        } catch (stopError, stopStack) {
          debugPrint('Sam audio stop failed: $stopError\n$stopStack');
        }
      }
    } finally {
      cancel.cancel();
      if (identical(_speechCancel, cancel)) _speechCancel = null;
      diagnostics.finish(startupTimer, stage: PerformanceStage.samVoiceStartup,
        outcome: !valid() ? PerformanceOutcome.cancelled : failed ? PerformanceOutcome.error : PerformanceOutcome.cancelled);
      await completeSub?.cancel();
      if (valid()) {
        _audioDone = null;
        _envelope = null;
        _anchorClock.stop();
        state = state.copyWith(speaking: false, voicePlaying: false, clearLoadingMessageId: true, clearPlayingMessageId: true, error: state.error);
      }
    }
    if (!valid() || failed) return;
    if (_speakQueue.isNotEmpty) {
      final next = _speakQueue.removeAt(0);
      unawaited(_playSpeech(next.text, next.requireSession, next.messageId, next.language, next.subject, next.voiceStart));
    }
  }

  void stopSpeaking() {
    _speechRevision++;
    _speechCancel?.cancel();
    _speechCancel = null;
    if (!(_audioDone?.isCompleted ?? true)) _audioDone!.complete();
    _audioDone = null;
    _envelope = null;
    _anchorClock.stop();
    unawaited(_player.stop().catchError((Object error, StackTrace stack) {
      debugPrint('Sam audio stop failed: $error\n$stack');
      if (ref.mounted) state = state.copyWith(error: 'Unable to stop Sam’s voice. Please close Sam and try again.');
    }));
    _speakQueue.clear();
    state = state.copyWith(speaking: false, voicePlaying: false, clearLoadingMessageId: true, clearPlayingMessageId: true);
  }

  Future<void> startRecording() async {
    if (!state.sessionActive || state.recording || state.busy || ref.read(tutorProvider).sending) return;
    final revision = ++_inputRevision;
    final tutor = ref.read(tutorProvider);
    stopSpeaking();
    state = state.copyWith(busy: true, error: '');
    try {
      if (!await _activeRecorder.hasPermission()) {
        if (ref.mounted && revision == _inputRevision) {
          state = state.copyWith(busy: false, error: 'Microphone permission denied or unavailable.');
        }
        return;
      }
      if (!ref.mounted || revision != _inputRevision) return;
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
      if (!ref.mounted || revision != _inputRevision) {
        await _stopRecordingSilently();
        return;
      }
      final current = ref.read(tutorProvider);
      if (current.subject != tutor.subject || current.lesson?.id != tutor.lesson?.id) {
        await _stopRecordingSilently();
        if (ref.mounted && revision == _inputRevision) {
          state = state.copyWith(busy: false, error: 'The selected unit changed. Please record your question again.');
        }
        return;
      }
      _recordingContext = (subject: tutor.subject, lessonId: tutor.lesson?.id);
      state = state.copyWith(recording: true, busy: false, error: '');
      _recordingSub = stream.listen(_pcmBuffer.addAll);
    } catch (e) {
      if (ref.mounted && revision == _inputRevision) {
        state = state.copyWith(busy: false, error: 'Microphone permission denied or unavailable.');
      }
    }
  }

  Future<void> toggleRecording() async {
    if (state.recording) {
      await stopRecordingAndSend();
    } else if (state.busy || state.speaking || ref.read(tutorProvider).sending) {
      stopResponse();
    } else {
      await startRecording();
    }
  }

  Future<void> stopRecordingAndSend() async {
    if (!state.recording) return;
    final revision = _inputRevision;
    final context = _recordingContext;
    _recordingContext = null;
    state = state.copyWith(recording: false, busy: true);
    try {
      await _stopRecordingSilently(throwOnError: true);
      if (!ref.mounted || revision != _inputRevision || !state.sessionActive) return;
      final pcmBytes = Uint8List.fromList(_pcmBuffer);
      _pcmBuffer.clear();
      if (pcmBytes.isEmpty) {
        state = state.copyWith(busy: false, error: 'I could not catch that. Try again!');
        return;
      }
      final studentId = ref.read(sessionProvider).value?.userId ?? '';
      if (studentId.isEmpty) {
        state = state.copyWith(busy: false, error: 'Your session is unavailable. Please sign in again.');
        return;
      }
      final wavBytes = wrapPcm16AsWav(pcmBytes, sampleRate: 16000, numChannels: 1);
      final tutor = ref.read(tutorProvider);
      if (context == null || context.subject != tutor.subject || context.lessonId != tutor.lesson?.id) {
        state = state.copyWith(busy: false, error: 'The selected unit changed. Please record your question again.');
        return;
      }
      final res = await ref.read(chatApiServiceProvider).transcribeTutorAudio(studentId, {
        'audioBase64': base64Encode(wavBytes),
        'mimeType': 'audio/wav',
        'lessonId': tutor.lesson?.id,
        'lessonTitle': tutor.lesson?.title,
        'lessonSubject': tutor.subject,
      });
      if (!ref.mounted || revision != _inputRevision || !state.sessionActive) return;
      if (ref.read(tutorProvider).subject != tutor.subject || ref.read(tutorProvider).lesson?.id != tutor.lesson?.id) {
        state = state.copyWith(busy: false, error: 'The selected unit changed. Please record your question again.');
        return;
      }
      final text = (res['text'] as String? ?? '').trim();
      if (text.isEmpty) {
        state = state.copyWith(busy: false, error: 'I could not catch that. Try again!');
        return;
      }
      state = state.copyWith(busy: false);
      await sendVoiceQuestion(text);
    } catch (error, stack) {
      debugPrint('Sam voice input failed: $error\n$stack');
      if (ref.mounted && revision == _inputRevision) {
        state = state.copyWith(busy: false, error: 'Voice input failed. Please try again.');
      }
    }
  }

  Future<void> sendVoiceQuestion(String question) async {
    final text = question.trim();
    if (text.isEmpty || state.busy || state.recording || ref.read(tutorProvider).sending) return;
    final revision = ++_inputRevision;
    stopSpeaking();
    state = state.copyWith(caption: '');
    if (ref.read(tutorProvider).explainBackActive) {
      state = state.copyWith(open: false, sessionActive: false);
      await ref.read(tutorProvider.notifier).submitExplainBack(text);
      return;
    }
    Map<String, dynamic>? voiceStart;
    final reply = await ref.read(tutorProvider.notifier).sendMessage(text,
      prepareVoice: true, onVoiceStart: (value) => voiceStart = value);
    if (ref.mounted && revision == _inputRevision && state.sessionActive) {
      if (reply != null) {
        await speak(reply.text, requireSession: true, language: reply.speechLanguage, subject: reply.speechSubject, voiceStart: voiceStart);
      } else {
        final error = ref.read(tutorProvider).error;
        if (error != null) state = state.copyWith(error: error);
      }
    }
  }

  void stopResponse() {
    _inputRevision++;
    ref.read(tutorProvider.notifier).stopSending();
    stopSpeaking();
    state = state.copyWith(busy: false);
  }

  Future<void> _stopRecordingSilently({bool throwOnError = false}) async {
    try {
      await _recorder?.stop();
    } catch (error, stack) {
      debugPrint('Sam recording stop failed: $error\n$stack');
      if (throwOnError) rethrow;
    } finally {
      await _recordingSub?.cancel();
      _recordingSub = null;
    }
  }
}

/// A pending `speak()` call waiting for the current playback to finish.
class _QueuedSpeech {
  final String text;
  final bool requireSession;
  final String? messageId;
  final String language;
  final String subject;
  final Map<String, dynamic>? voiceStart;

  const _QueuedSpeech(this.text, this.requireSession, this.messageId, this.language, this.subject, this.voiceStart);
}

final talkToSamProvider = NotifierProvider<TalkToSamNotifier, TalkToSamState>(TalkToSamNotifier.new);
