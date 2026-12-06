import { ReadableStream } from 'stream/web';
import { TextEncoder, TextDecoder } from 'util';
import { waitFor } from '@testing-library/react';
import { sendChat, sendQuickSamChat, setRuntimeDevToken } from './api';

jest.mock('./supabaseClient', () => ({ auth: { getSession: jest.fn() } }));

const encoder = new TextEncoder();
const done = JSON.stringify({ type: 'done', result: { success: true, reply: 'Final answer', followups: ['Explain again'], conversationId: 'conv-student' } }) + '\n';
const send = (onDelta, signal) => sendChat('student', 'Explain', 'Friendly', 'conv-student', [], undefined, [], [], 'unit', 'Plants', 'Science', signal, onDelta);
const response = (body) => ({ ok: true, headers: new Headers({ 'content-type': 'application/x-ndjson' }), body });

beforeEach(() => {
  setRuntimeDevToken('fixture-token');
});

test('fragmented deltas render before completion, preserving Unicode and final metadata', async () => {
  const oldFetch = global.fetch;
  const oldDecoder = global.TextDecoder;
  global.TextDecoder = TextDecoder;
  let controller;
  const stream = new ReadableStream({ start(value) { controller = value; } });
  global.fetch = jest.fn().mockResolvedValue(response(stream));
  const onDelta = jest.fn();
  let complete = false;
  try {
    const request = send(onDelta).then((value) => { complete = true; return value; });
    const bytes = encoder.encode(JSON.stringify({ type: 'delta', text: 'Leaves \u{1f331}' }) + '\n');
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    await waitFor(() => expect(onDelta).toHaveBeenCalledWith('Leaves \u{1f331}'));
    expect(complete).toBe(false);
    controller.enqueue(encoder.encode(done));
    controller.close();
    const result = await request;
    expect(result.reply).toBe('Final answer');
    expect(result.followups).toEqual(['Explain again']);
    expect(global.fetch.mock.calls[0][0]).toMatch(/\/chat\/stream$/);
    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer fixture-token');
  } finally {
    global.fetch = oldFetch;
    global.TextDecoder = oldDecoder;
  }
});

test.each([
  [JSON.stringify({ type: 'delta', text: 'Partial' }) + '\n', /interrupted/],
  ['{"type":"unknown"}\n', /invalid response/],
  ['{"type":"error","error":"Review unavailable"}\n', /Review unavailable/],
])('incomplete or failed streams never return a successful answer', async (text, error) => {
  const oldFetch = global.fetch;
  const oldDecoder = global.TextDecoder;
  global.TextDecoder = TextDecoder;
  global.fetch = jest.fn().mockResolvedValue(response(new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode(text)); controller.close(); },
  })));
  try { await expect(send(jest.fn())).rejects.toThrow(error); }
  finally { global.fetch = oldFetch; global.TextDecoder = oldDecoder; }
});

test('Stop during a chunk prevents queued deltas and completion from being accepted', async () => {
  const oldFetch = global.fetch;
  const oldDecoder = global.TextDecoder;
  global.TextDecoder = TextDecoder;
  const abort = new AbortController();
  const onDelta = jest.fn(() => abort.abort());
  global.fetch = jest.fn().mockResolvedValue(response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('{"type":"delta","text":"First"}\n{"type":"delta","text":"Second"}\n' + done));
      controller.close();
    },
  })));
  try {
    await expect(send(onDelta, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(onDelta).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][1].signal).toBe(abort.signal);
  } finally {
    global.fetch = oldFetch;
    global.TextDecoder = oldDecoder;
  }
});

test('streaming authorization errors preserve the server notice', async () => {
  const oldFetch = global.fetch;
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({ message: 'Sam is unavailable during this exam.' }),
  });
  try { await expect(send(jest.fn())).rejects.toThrow('Sam is unavailable during this exam.'); }
  finally { global.fetch = oldFetch; }
});

test.each(['home', 'tutor'])('%s Sam delivers approved text before opening audio, preserving its bounded larger payload', async (portal) => {
    const oldFetch = global.fetch;
    const oldDecoder = global.TextDecoder;
    global.TextDecoder = TextDecoder;
    let controller;
    const stream = new ReadableStream({ start(value) { controller = value; } });
    global.fetch = jest.fn().mockResolvedValue(response(stream));
    const onDelta = jest.fn();
    const onReply = jest.fn();
    const result = { success: true, reply: 'Approved answer', speechLanguage: 'en-US', followups: ['Explain again'] };
    let completed = false;
    try {
      const options = { onDelta, onReply, prepareVoice: true };
      const pending = portal === 'home' ? sendQuickSamChat('student', 'Explain', [], undefined, 'homework', options)
        : sendChat('student', 'Explain', 'Friendly', 'conv-student', [], undefined, [], [], 'unit', 'Plants', 'Science', undefined, onDelta, options);
      const request = pending.then((value) => { completed = true; return value; });
      controller.enqueue(encoder.encode('{"type":"delta","text":"Partial answer"}\n'));
      await waitFor(() => expect(onDelta).toHaveBeenCalledWith('Partial answer'));
      controller.enqueue(encoder.encode(JSON.stringify({ type: 'reply', result, voicePending: true }) + '\n'));
      await waitFor(() => expect(onReply).toHaveBeenCalledWith(result, true));
      expect(completed).toBe(false);
      const voiceStart = { text: 'Approved answer', audioBase64: 'A'.repeat(96 * 1024), mimeType: 'audio/mpeg' };
      controller.enqueue(encoder.encode(JSON.stringify({ type: 'done', result: { ...result, voiceStart } }) + '\n'));
      controller.close();
      expect((await request).voiceStart).toEqual(voiceStart);
      expect(global.fetch.mock.calls[0][0]).toMatch(portal === 'home' ? /\/chat\/quick-stream$/ : /\/chat\/stream$/);
      expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toMatchObject({ prepareVoice: true });
    } finally { global.fetch = oldFetch; global.TextDecoder = oldDecoder; }
});
