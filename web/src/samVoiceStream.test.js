import { generateLocalTtsAudio, streamLocalTtsAudio } from './api';
import { prepareSamVoice, samVoiceUrl } from './samVoiceStream';

jest.mock('./api', () => ({ generateLocalTtsAudio: jest.fn(), streamLocalTtsAudio: jest.fn() }));

function controlledBody() {
  const reads = [];
  let pending = [];
  const reader = {
    read: () => new Promise((resolve, reject) => {
      if (reads.length) resolve(reads.shift());
      else pending.push({ resolve, reject });
    }),
  };
  const push = (result) => { const next = pending.shift(); if (next) next.resolve(result); else reads.push(result); };
  return {
    response: { body: { getReader: () => reader } },
    send: (bytes) => push({ done: false, value: new Uint8Array(bytes) }),
    end: () => push({ done: true }),
    fail: (error) => pending.shift()?.reject(error),
  };
}

class FakeSourceBuffer extends EventTarget {
  constructor() { super(); this.appended = []; }
  appendBuffer(bytes) {
    this.appended.push([...bytes]);
    setTimeout(() => this.dispatchEvent(new Event('updateend')));
  }
}

class FakeMediaSource extends EventTarget {
  static isTypeSupported(type) { return type === 'audio/mpeg'; }
  constructor() { super(); this.readyState = 'closed'; this.ended = null; FakeMediaSource.last = this; }
  addSourceBuffer() { this.buffer = new FakeSourceBuffer(); return this.buffer; }
  endOfStream(reason = 'complete') { this.ended = reason; this.readyState = 'ended'; }
  open() { this.readyState = 'open'; this.dispatchEvent(new Event('sourceopen')); }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
  jest.clearAllMocks();
  window.MediaSource = FakeMediaSource;
  URL.createObjectURL = jest.fn(() => 'blob:sam');
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  delete window.MediaSource;
  console.warn.mockRestore();
});

test('Sam voice plays from the first streamed bytes and appends the rest as they arrive', async () => {
  const body = controlledBody();
  streamLocalTtsAudio.mockResolvedValue(body.response);
  const ready = prepareSamVoice('Leaves make food.', 'en-US', 's1', 'shimmer', 1.15, 'Science', false, undefined);
  body.send([1, 2]);
  const result = await ready;
  expect(result.clip).toBeTruthy();
  expect(streamLocalTtsAudio).toHaveBeenCalledWith('Leaves make food.', 'en-US', 's1', 'shimmer', 1.15, 'Science', false, undefined);
  expect(generateLocalTtsAudio).not.toHaveBeenCalled();

  expect(samVoiceUrl(result)).toBe('blob:sam');
  const source = FakeMediaSource.last;
  source.open();
  await flush();
  expect(source.buffer.appended).toEqual([[1, 2]]);
  expect(source.ended).toBeNull();
  body.send([3]);
  body.end();
  await flush();
  expect(source.buffer.appended).toEqual([[1, 2], [3]]);
  expect(source.ended).toBe('complete');
});

test('a stream that fails before audio falls back to whole audio, but a mid-stream failure ends playback as an error', async () => {
  streamLocalTtsAudio.mockRejectedValueOnce(new Error('route unavailable'));
  generateLocalTtsAudio.mockResolvedValueOnce({ audioBase64: 'AAAA', mimeType: 'audio/mpeg' });
  const fallback = await prepareSamVoice('Hi', 'en-US', 's1', 'shimmer', 1, '', false, undefined);
  expect(fallback.tts.audioBase64).toBe('AAAA');

  const body = controlledBody();
  streamLocalTtsAudio.mockResolvedValueOnce(body.response);
  const ready = prepareSamVoice('Hi', 'en-US', 's1', 'shimmer', 1, '', false, undefined);
  body.send([9]);
  samVoiceUrl(await ready);
  FakeMediaSource.last.open();
  await flush();
  body.fail(new Error('connection reset'));
  await flush();
  expect(FakeMediaSource.last.ended).toBe('network');
  expect(generateLocalTtsAudio).toHaveBeenCalledTimes(1);
});

test('Stop does not retry the whole clip, and browsers without MP3 streaming keep the whole-audio path', async () => {
  const abort = new AbortController();
  abort.abort();
  streamLocalTtsAudio.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
  expect((await prepareSamVoice('Hi', 'en-US', 's1', 'shimmer', 1, '', false, abort.signal)).error).toBeTruthy();
  expect(generateLocalTtsAudio).not.toHaveBeenCalled();

  delete window.MediaSource;
  generateLocalTtsAudio.mockResolvedValueOnce({ audioBase64: 'AAAA', mimeType: 'audio/mpeg' });
  expect((await prepareSamVoice('Hi', 'en-US', 's1', 'shimmer', 1, '', false, undefined)).tts).toBeTruthy();
  expect(streamLocalTtsAudio).toHaveBeenCalledTimes(1);
});
