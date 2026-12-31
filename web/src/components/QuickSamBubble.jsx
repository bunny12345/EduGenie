import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import SamAvatar from './SamAvatar';
import MathMarkdown from './MathMarkdown';
import { sendQuickSamChat, prepareSamSpeech, transcribeTutorAudio } from '../api';
import { prepareSamVoice, samVoiceUrl } from '../samVoiceStream';
import { splitSamSpeech } from '../samSpeechChunks';
export { splitSamSpeech } from '../samSpeechChunks';

// Floating "Sam" bubble on the student home page. Opens the full-screen Sam
// avatar for quick questions across ALL of the class's subjects (no subject or
// lesson filter). The conversation lives only in this component's state: it is
// never saved and is wiped as soon as the student closes Sam.

function toSpeech(raw) {
  return String(raw || '')
    .replace(/\$\$?([^$]+)\$\$?/g, '$1')
    .replace(/\\(frac)\{([^}]*)\}\{([^}]*)\}/g, '$2 over $3')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\*\*|`|^#+\s*/gm, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}]/gu, ' ')
    .replace(/([.!?:;,])[ \t]*\n+[ \t]*/g, '$1 ')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.!?,;:])/g, '$1')
    .trim();
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('Unable to read audio'));
    reader.readAsDataURL(blob);
  });
}

export const HOMEWORK_HELP_PROMPT = 'Help me understand this homework without giving the answer. Give me one small guiding hint for calculations or tasks, or explain the underlying theory as a short memorable story, then ask me to try the next step myself.';

export default function QuickSamBubble({ studentId, schoolName = '', greetingName = '', homeworkHelpRequest, onHomeworkHelpStarted, video = null, openRequest = 0 }) {
  const [open, setOpen] = useState(false);
  // "Ask Sam" on a video uses a small chat window so the lesson stays visible and usable.
  const [mini, setMini] = useState(false);
  const miniOpenRef = useRef(false);
  miniOpenRef.current = open && mini;
  const [messages, setMessages] = useState([]);
  const [followups, setFollowups] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [partialReply, setPartialReply] = useState('');
  const [error, setError] = useState('');
  const [voicePlaying, setVoicePlaying] = useState(false);
  const [speechActive, setSpeechActive] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speechRate, setSpeechRate] = useState(1);

  // Bumped on every close so late replies/audio from a closed session are dropped.
  const sessionRef = useRef(0);
  const homeworkIdRef = useRef(null);
  const sendRef = useRef(null);
  const speakRef = useRef(null);
  const abortRef = useRef(null);
  const audioRef = useRef(null);
  const audioUrlRef = useRef('');
  const audioCtxRef = useRef(null);
  const analyserRef = useRef(null);
  const levelBufRef = useRef(null);
  const freqBufRef = useRef(null);
  const levelLiveRef = useRef(false);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const mutedRef = useRef(false);
  const speechRateRef = useRef(1);
  const speechRevisionRef = useRef(0);
  const speechAbortRef = useRef(null);
  const finishAudioRef = useRef(null);
  const utteranceRef = useRef(null);
  const messagesRef = useRef([]);
  messagesRef.current = messages;
  // The paused Visual Learning moment this conversation is about.
  const videoRef = useRef(video);
  videoRef.current = video;
  const momentRef = useRef(null);
  const openRequestRef = useRef(openRequest);

  const firstName = String(greetingName || '').trim().split(/\s+/)[0] || '';

  const stopSpeaking = useCallback(() => {
    speechRevisionRef.current += 1;
    speechAbortRef.current?.abort();
    speechAbortRef.current = null;
    finishAudioRef.current?.();
    finishAudioRef.current = null;
    utteranceRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      try { audio.pause(); } catch { /* ignore */ }
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
    }
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = '';
    audioRef.current = null;
    levelLiveRef.current = false;
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
    setVoicePlaying(false);
    setSpeechActive(false);
  }, []);

  const stopRecorder = useCallback((discard) => {
    const rec = recorderRef.current;
    if (rec && discard) rec.ondataavailable = null;
    if (rec && rec.state !== 'inactive') {
      try { rec.stop(); } catch { /* ignore */ }
    }
    if (discard) {
      recorderRef.current = null;
      (streamRef.current?.getTracks() || []).forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      streamRef.current = null;
      setRecording(false);
    }
  }, []);

  async function attachAnalyser(audio) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtxRef.current) audioCtxRef.current = new Ctx();
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]);
      }
      if (ctx.state !== 'running') return;
      if (audioRef.current !== audio) return;
      if (!analyserRef.current) {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.connect(ctx.destination);
        analyserRef.current = analyser;
        levelBufRef.current = new Uint8Array(analyser.fftSize);
        freqBufRef.current = new Uint8Array(analyser.frequencyBinCount);
      }
      ctx.createMediaElementSource(audio).connect(analyserRef.current);
      levelLiveRef.current = true;
    } catch {
      /* the avatar falls back to a procedural mouth */
    }
  }

  // Same loudness/brightness signal the AI Tutor's Sam uses for lip sync.
  const getMouthLevel = useCallback(() => {
    const analyser = analyserRef.current;
    const buf = levelBufRef.current;
    const freq = freqBufRef.current;
    if (!analyser || !buf || !freq || !levelLiveRef.current) return null;
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i += 1) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    const level = Math.min(1, Math.sqrt(sum / buf.length) * 5);
    analyser.getByteFrequencyData(freq);
    let weighted = 0;
    let total = 0;
    for (let i = 1; i < freq.length; i += 1) {
      weighted += i * freq[i];
      total += freq[i];
    }
    const centroid = total > 0 ? weighted / total / freq.length : 0;
    return { level, bright: Math.min(1, Math.max(0, (centroid - 0.04) / 0.14)) };
  }, []);

  async function speak(text, language = 'en-US', subject = '', voiceStart) {
    let speech = toSpeech(text);
    if (!speech || mutedRef.current) return;
    const session = sessionRef.current;
    stopSpeaking();
    const revision = speechRevisionRef.current;
    const abort = new AbortController();
    speechAbortRef.current = abort;
    try {
      const valid = () => session === sessionRef.current && revision === speechRevisionRef.current && !mutedRef.current;
      setSpeechActive(true);
      const speechPrepared = language !== 'en-US';
      if (speechPrepared) {
        try {
          const result = await prepareSamSpeech(speech, language, studentId, subject, abort.signal);
          if (!valid()) return;
          speech = String(result?.speechText || '').trim();
          if (!speech) throw new Error('Sam returned an empty spoken explanation');
        } catch (error) {
          if (valid()) {
            console.warn('Quick Sam spoken explanation failed', error);
            setError(error?.message || 'Sam’s voice is unavailable. You can still read the reply.');
            setSpeechActive(false);
          }
          return;
        }
      }
      const chunks = splitSamSpeech(speech);
      // Prepare one short segment ahead while the current segment is speaking.
      // Capture failures here so a prefetched rejection can never go unhandled.
      const prepare = (chunk) => prepareSamVoice(chunk, language, studentId, 'shimmer', 1, subject, speechPrepared, abort.signal);
      let pending = language === 'en-US' && voiceStart?.text === chunks[0]
        ? Promise.resolve(voiceStart.error ? { error: new Error(voiceStart.error) } : { tts: voiceStart })
        : prepare(chunks[0]);
      for (let i = 0; i < chunks.length; i += 1) {
        const result = await pending;
        if (!valid()) return;
        pending = i + 1 < chunks.length ? prepare(chunks[i + 1]) : null;
        try {
          if (result.error) throw result.error;
          const url = samVoiceUrl(result);
          const audio = new Audio(url);
          audio.preload = 'auto';
          audio.playbackRate = speechRateRef.current;
          audioRef.current = audio;
          audioUrlRef.current = url;
          await new Promise((resolve, reject) => {
            finishAudioRef.current = resolve;
            audio.onplaying = () => { if (valid()) setVoicePlaying(true); };
            audio.onended = resolve;
            audio.onerror = () => reject(new Error('Sam audio playback failed'));
            // Lip-sync setup must not delay audio playback.
            attachAnalyser(audio);
            audio.play().catch(reject);
          });
        } catch (error) {
          if (!valid()) return;
          console.warn('Quick Sam voice playback failed', error);
          audioRef.current?.pause();
          if (!window.speechSynthesis || language !== 'en-US') {
            setError('Sam’s voice is unavailable. You can still read the reply.');
            setSpeechActive(false);
            return;
          }
          await new Promise((resolve) => {
            const u = new window.SpeechSynthesisUtterance(chunks[i]);
            utteranceRef.current = u;
            finishAudioRef.current = resolve;
            u.lang = 'en-US';
            u.rate = speechRateRef.current;
            u.pitch = 1.3;
            u.onstart = () => { if (valid()) setVoicePlaying(true); };
            u.onend = resolve;
            u.onerror = () => {
              if (valid()) setError('Sam’s voice is unavailable. You can still read the reply.');
              resolve();
            };
            window.speechSynthesis.speak(u);
          });
        } finally {
          if (valid()) {
            if (audioRef.current) {
              audioRef.current.onplaying = null;
              audioRef.current.onended = null;
              audioRef.current.onerror = null;
            }
            if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
            audioRef.current = null;
            audioUrlRef.current = '';
            finishAudioRef.current = null;
            utteranceRef.current = null;
            levelLiveRef.current = false;
            setVoicePlaying(false);
          }
        }
      }
      if (valid()) setSpeechActive(false);
    } finally {
      abort.abort();
      if (speechAbortRef.current === abort) speechAbortRef.current = null;
    }
  }

  function changeSpeechRate(event) {
    const rate = Number(event.target.value);
    speechRateRef.current = rate;
    setSpeechRate(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
    // SpeechSynthesis cannot change rate mid-utterance; apply it to the next segment.
    if (utteranceRef.current) utteranceRef.current.rate = rate;
  }

  async function send(raw) {
    const text = String(raw ?? input).trim();
    if (!text || busy) return;
    const session = sessionRef.current;
    const history = messagesRef.current
      .filter((m) => !m.local)
      .slice(-12)
      .map((m) => ({ role: m.role === 'ai' ? 'assistant' : 'user', content: m.text }));
    setInput('');
    setError('');
    setPartialReply('');
    setFollowups([]);
    setMessages((prev) => [...prev, { role: 'user', text }]);
    setBusy(true);
    abortRef.current?.abort();
    stopSpeaking();
    const revision = speechRevisionRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const valid = () => session === sessionRef.current && abortRef.current === controller && !controller.signal.aborted;
    let acceptedReply = false;
    const acceptReply = (res, voicePending) => {
      if (!valid() || acceptedReply) return;
      acceptedReply = true;
      setPartialReply('');
      setMessages((prev) => [...prev, { role: 'ai', text: res.reply }]);
      setFollowups(Array.isArray(res.followups) ? res.followups.slice(0, 3) : []);
      setBusy(false);
      if (voicePending && !mutedRef.current && revision === speechRevisionRef.current) setSpeechActive(true);
    };
    // The student can keep watching beside the small window, so answer about where the video is now.
    if (miniOpenRef.current) momentRef.current = videoRef.current?.getMoment() || null;
    try {
      const res = await sendQuickSamChat(studentId, text, history, controller.signal, homeworkIdRef.current || undefined, {
        onDelta: (chunk) => { if (valid() && !acceptedReply) setPartialReply((prev) => prev + chunk); },
        onReply: acceptReply,
        prepareVoice: !mutedRef.current,
        video: momentRef.current || undefined,
      });
      if (!valid()) return;
      const reply = String(res?.reply || '').trim() || "Sorry, I couldn't come up with an answer. Try asking in a different way.";
      acceptReply({ ...res, reply }, false);
      if (revision === speechRevisionRef.current) speak(reply, res.speechLanguage || 'en-US', res.speechSubject || '', res.voiceStart);
    } catch (e) {
      if (!valid() || e?.name === 'AbortError') return;
      setPartialReply('');
      stopSpeaking();
      console.warn('Quick Sam chat failed', e);
      setError(acceptedReply
        ? 'Sam’s voice was interrupted. You can still read the reply.'
        : e?.message || 'Sam could not answer right now. Please try again.');
    } finally {
      if (valid()) {
        setBusy(false);
        abortRef.current = null;
      }
    }
  }

  sendRef.current = send;
  speakRef.current = speak;

  async function toggleRecording() {
    if (busy || speechActive) {
      abortRef.current?.abort();
      abortRef.current = null;
      setPartialReply('');
      setBusy(false);
      stopSpeaking();
      return;
    }
    if (recording) {
      stopRecorder(false);
      return;
    }
    if (busy || transcribing) return;
    setError('');
    stopSpeaking();
    // Keep the lesson narration out of the microphone.
    if (miniOpenRef.current) videoRef.current?.getMoment();
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('unsupported');
      }
      const session = sessionRef.current;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session !== sessionRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const chunks = [];
      rec.ondataavailable = (ev) => { if (ev.data?.size) chunks.push(ev.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
        streamRef.current = null;
        recorderRef.current = null;
        setRecording(false);
        if (session !== sessionRef.current || !chunks.length) return;
        setTranscribing(true);
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          const audioBase64 = await blobToBase64(blob);
          const result = await transcribeTutorAudio(studentId, { audioBase64, mimeType: blob.type });
          if (session !== sessionRef.current) return;
          const heard = String(result?.text || '').trim();
          if (heard) send(heard);
          else setError("I couldn't catch that. Try again!");
        } catch {
          if (session === sessionRef.current) setError("I couldn't catch that. Try again!");
        } finally {
          if (session === sessionRef.current) setTranscribing(false);
        }
      };
      streamRef.current = stream;
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setError('Microphone is not available. You can type your question instead.');
    }
  }

  const openSam = useCallback((homeworkId = null, compact = false) => {
    setMini(compact);
    sessionRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    stopSpeaking();
    stopRecorder(true);
    homeworkIdRef.current = homeworkId;
    // Reading the moment also pauses the video.
    momentRef.current = homeworkId ? null : videoRef.current?.getMoment() || null;
    setOpen(true);
    const greeting = [{
      role: 'ai',
      local: true,
      text: momentRef.current
        ? `Hi${firstName ? ` ${firstName}` : ''}! 👋 I paused your video. What would you like me to explain?`
        : `Hi${firstName ? ` ${firstName}` : ''}! 👋 I'm Sam. What would you like to learn today? You can ask me about any of your class subjects — no need to pick a subject or unit.`,
    }];
    messagesRef.current = greeting;
    setMessages(greeting);
    setBusy(false);
    setPartialReply('');
    setTranscribing(false);
    setFollowups(momentRef.current ? ['Explain this part', 'Why is it like this?'] : []);
    setError('');
    setInput('');
    if (!homeworkId) speakRef.current(greeting[0].text);
  }, [firstName, stopSpeaking, stopRecorder]);

  useEffect(() => {
    if (!homeworkHelpRequest?.homeworkId) return undefined;
    openSam(homeworkHelpRequest.homeworkId);
    const timer = setTimeout(() => {
      if (homeworkIdRef.current === homeworkHelpRequest.homeworkId) sendRef.current(HOMEWORK_HELP_PROMPT);
      onHomeworkHelpStarted?.();
    }, 0);
    return () => clearTimeout(timer);
  }, [homeworkHelpRequest, onHomeworkHelpStarted, openSam]);

  // Closing wipes the whole conversation: nothing about it is kept.
  const closeSam = useCallback(() => {
    homeworkIdRef.current = null;
    sessionRef.current += 1;
    if (abortRef.current) {
      try { abortRef.current.abort(); } catch { /* ignore */ }
      abortRef.current = null;
    }
    stopSpeaking();
    stopRecorder(true);
    setOpen(false);
    setMessages([]);
    setFollowups([]);
    setInput('');
    setError('');
    setBusy(false);
    setPartialReply('');
    setTranscribing(false);
  }, [stopSpeaking, stopRecorder]);

  useEffect(() => {
    if (openRequest === openRequestRef.current) return;
    openRequestRef.current = openRequest;
    if (miniOpenRef.current) closeSam();
    else openSam(null, true);
  }, [openRequest, openSam, closeSam]);

  // Sam goes quiet when the lesson resumes beside the small window.
  useEffect(() => {
    if (!open || !mini) return undefined;
    const onPlay = () => { stopSpeaking(); stopRecorder(true); };
    document.addEventListener('play', onPlay, true);
    return () => document.removeEventListener('play', onPlay, true);
  }, [open, mini, stopSpeaking, stopRecorder]);

  function toggleMute() {
    const next = !muted;
    mutedRef.current = next;
    setMuted(next);
    if (next) stopSpeaking();
  }

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !miniOpenRef.current) closeSam(); };
    window.addEventListener('keydown', onKey);
    const t = setTimeout(() => inputRef.current?.focus(), 250);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(t);
    };
  }, [open, closeSam]);

  useEffect(() => {
    const box = listRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages, busy, partialReply]);

  // Leaving the home page (or logging out) unmounts the bubble: end everything.
  useEffect(() => () => {
    sessionRef.current += 1;
    if (abortRef.current) {
      try { abortRef.current.abort(); } catch { /* ignore */ }
    }
    stopSpeaking();
    stopRecorder(true);
    if (audioCtxRef.current) {
      try { audioCtxRef.current.close(); } catch { /* ignore */ }
    }
  }, [stopSpeaking, stopRecorder]);

  const thinking = busy || transcribing;
  const mode = voicePlaying ? 'speaking' : recording ? 'listening' : thinking ? 'thinking' : 'idle';
  const status = recording ? '🎙️ Listening… tap the mic again when you are done'
    : transcribing ? '💭 Catching what you said…'
    : busy ? partialReply ? '💭 Sam is replying… tap stop to interrupt' : '💭 Sam is thinking… tap stop to interrupt'
    : voicePlaying ? '🔊 Sam is talking… tap stop to interrupt'
    : speechActive ? '💭 Preparing Sam’s voice… tap stop to interrupt'
    : '✨ Ask me about any of your subjects';

  const subtitle = homeworkIdRef.current ? 'Homework help · hints & stories' : momentRef.current ? `Video help · ${video?.title || ''}` : 'Quick help · all your class subjects';

  const controls = (
    <div className="eg-sam-live-actions">
      <label className="eg-quick-sam-speed">
        <span>Speed</span>
        <select aria-label="Sam speaking speed" value={speechRate} onChange={changeSpeechRate}>
          {[1, 2].map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
        </select>
      </label>
      <button type="button" className="eg-sam-live-btn" onClick={toggleMute} title={muted ? 'Turn Sam\'s voice on' : 'Mute Sam'}>
        {muted ? '🔈 Unmute' : '🔇 Mute'}
      </button>
      <button type="button" className="eg-sam-live-btn eg-sam-live-end" onClick={closeSam} aria-label="Close Sam">✕ Close</button>
    </div>
  );

  const conversation = (
    <>
      <div className="eg-quick-sam-list" ref={listRef} aria-live="polite">
        {messages.map((m, i) => (
          <div key={i} className={`eg-quick-sam-msg ${m.role === 'ai' ? 'ai' : 'me'}`}>
            {m.role === 'ai'
              ? <MathMarkdown text={m.text} className="eg-sam-live-caption-md" />
              : m.text}
          </div>
        ))}
        {partialReply && (
          <div className="eg-quick-sam-msg ai" aria-label="Sam's reply in progress">
            <MathMarkdown text={partialReply} className="eg-sam-live-caption-md" />
          </div>
        )}
        {busy && !partialReply && (
          <div className="eg-quick-sam-msg ai eg-quick-sam-typing" aria-label="Sam is typing">
            <span /><span /><span />
          </div>
        )}
      </div>

      {followups.length > 0 && !busy && (
        <div className="eg-quick-sam-chips">
          {followups.map((f) => (
            <button key={f} type="button" className="eg-quick-sam-chip" onClick={() => send(f)}>{f}</button>
          ))}
        </div>
      )}

      <div className={`eg-quick-sam-status ${mode}`}>{status}</div>
      {error ? <p className="eg-quick-sam-error">{error}</p> : null}

      <form
        className="eg-quick-sam-input"
        onSubmit={(e) => { e.preventDefault(); send(); }}
      >
        <button
          type="button"
          className={`eg-quick-sam-mic ${recording ? 'on' : ''}`}
          onClick={toggleRecording}
          disabled={!speechActive && !busy && transcribing}
          aria-label={recording ? 'Stop and send' : busy ? 'Stop Sam replying' : speechActive ? 'Stop Sam speaking' : 'Ask by voice'}
          title={recording ? 'Stop and send' : busy ? 'Stop Sam replying' : speechActive ? 'Stop Sam speaking' : 'Ask by voice'}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false">
            {recording || speechActive || busy ? (
              <rect x="6" y="6" width="12" height="12" rx="2" />
            ) : (
              <path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0 1 1 0 0 0-2 0 7 7 0 0 0 6 6.92V20H9a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2h-2v-2.08A7 7 0 0 0 19 11a1 1 0 0 0-2 0Z" />
            )}
          </svg>
        </button>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={momentRef.current ? 'Ask Sam about this part of the video…' : 'Ask Sam anything from your units…'}
          maxLength={1000}
          disabled={recording}
        />
        <button type="submit" className="eg-quick-sam-send" disabled={busy || !input.trim()}>Send</button>
      </form>
    </>
  );

  return (
    <>
      {(!open || mini) && (
        <button type="button" className="eg-quick-sam-fab" onClick={() => (open ? closeSam() : openSam())}
          aria-label={open ? 'Close Sam chat' : 'Ask Sam a quick question'} title={open ? 'Close Sam chat' : 'Ask Sam a quick question'}>
          <span className="eg-quick-sam-ring" aria-hidden="true" />
          <span className="eg-quick-sam-core">Sam</span>
        </button>
      )}
      {open && mini && createPortal(
        <div className={`eg-quick-sam-mini ${mode}`} role="dialog" aria-label="Ask Sam">
          <header>
            <div className="eg-sam-live-title">
              <strong>Sam</strong>
              <span>{subtitle}</span>
            </div>
            {controls}
          </header>
          {conversation}
        </div>,
        document.body
      )}
      {open && !mini && createPortal(
        <div className={`eg-sam-live eg-quick-sam ${mode}`} role="dialog" aria-modal="true" aria-label="Ask Sam">
          <div className="eg-sam-live-bg" aria-hidden="true">
            <span /><span /><span /><span /><span /><span />
          </div>

          <header className="eg-sam-live-top">
            <div className="eg-sam-live-title">
              <strong>Sam</strong>
              <span>{subtitle}</span>
            </div>
            {schoolName ? <div className="eg-sam-live-school">🏫 {schoolName}</div> : <span />}
            {controls}
          </header>

          <div className="eg-sam-live-stage">
            <div className="eg-sam-live-glow" aria-hidden="true" />
            <SamAvatar mode={mode} schoolName={schoolName} getLevel={getMouthLevel} viewTop={96} viewHeight={590} />
          </div>

          <div className="eg-sam-live-panel eg-quick-sam-panel">
            {conversation}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
