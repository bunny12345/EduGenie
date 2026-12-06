import { generateLocalTtsAudio, streamLocalTtsAudio } from './api';

export function canStreamSamVoice() {
  const Source = typeof window !== 'undefined' ? window.MediaSource : undefined;
  return typeof Source === 'function' && typeof Source.isTypeSupported === 'function' && Source.isTypeSupported('audio/mpeg');
}

// Keeps downloading the MP3 in the background so a clip prepared ahead of time
// can start playing from the bytes received so far.
export async function bufferSamVoice(response) {
  const reader = response.body.getReader();
  const first = await reader.read();
  if (first.done || !first.value?.length) throw new Error('Sam returned empty voice audio');
  const clip = { chunks: [first.value], done: false, error: null };
  let waiters = [];
  clip.next = () => new Promise((resolve) => { waiters.push(resolve); });
  const wake = () => {
    const pending = waiters;
    waiters = [];
    pending.forEach((resolve) => resolve());
  };
  (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.length) clip.chunks.push(value);
        wake();
      }
      clip.done = true;
    } catch (error) {
      clip.error = error;
    }
    wake();
  })();
  return clip;
}

function appendBytes(buffer, bytes) {
  return new Promise((resolve, reject) => {
    const done = () => { buffer.removeEventListener('error', fail); resolve(); };
    const fail = () => { buffer.removeEventListener('updateend', done); reject(new Error('Sam audio could not be buffered')); };
    buffer.addEventListener('updateend', done, { once: true });
    buffer.addEventListener('error', fail, { once: true });
    buffer.appendBuffer(bytes);
  });
}

export function samVoiceStreamUrl(clip) {
  const source = new window.MediaSource();
  const url = URL.createObjectURL(source);
  source.addEventListener('sourceopen', async () => {
    try {
      const buffer = source.addSourceBuffer('audio/mpeg');
      let sent = 0;
      for (;;) {
        if (sent < clip.chunks.length) {
          const pending = clip.chunks.slice(sent);
          sent = clip.chunks.length;
          const bytes = new Uint8Array(pending.reduce((size, chunk) => size + chunk.length, 0));
          pending.reduce((offset, chunk) => { bytes.set(chunk, offset); return offset + chunk.length; }, 0);
          await appendBytes(buffer, bytes);
        } else if (clip.error) {
          throw clip.error;
        } else if (clip.done) {
          break;
        } else {
          await clip.next();
        }
      }
      if (source.readyState === 'open') source.endOfStream();
    } catch {
      if (source.readyState === 'open') {
        try { source.endOfStream('network'); } catch { /* the element was already detached */ }
      }
    }
  }, { once: true });
  return url;
}

function base64ToBlob(base64, mimeType) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || 'audio/mpeg' });
}

// Resolves to { clip } (streamed), { tts } (whole clip) or { error }; never rejects.
export function prepareSamVoice(text, language, studentId, voice, speed, subject, speechPrepared, signal) {
  const whole = () => generateLocalTtsAudio(text, language, studentId, voice, speed, subject, speechPrepared, signal).then((tts) => ({ tts }));
  const attempt = canStreamSamVoice()
    ? streamLocalTtsAudio(text, language, studentId, voice, speed, subject, speechPrepared, signal)
      .then(bufferSamVoice)
      .then((clip) => ({ clip }), (error) => {
        if (signal?.aborted) throw error;
        console.warn('Sam streamed voice failed; using whole audio', error);
        return whole();
      })
    : whole();
  return attempt.catch((error) => ({ error }));
}

export function samVoiceUrl(result) {
  if (result?.clip) return samVoiceStreamUrl(result.clip);
  const audioBase64 = String(result?.tts?.audioBase64 || '').trim();
  if (!audioBase64) throw new Error('Sam returned empty voice audio');
  return URL.createObjectURL(base64ToBlob(audioBase64, result.tts?.mimeType || 'audio/mpeg'));
}
