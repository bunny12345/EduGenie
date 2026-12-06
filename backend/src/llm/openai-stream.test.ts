import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Readable } from 'stream';
import { readOpenAiStream } from './openai-stream';
import { RequestPerformance } from '../shared/request-performance';

const frame = (text: string, finish: string | null = null) => `data: ${JSON.stringify({
  choices: [{ delta: { content: text }, finish_reason: finish }],
})}\r\n\r\n`;

test('OpenAI deltas arrive before completion, preserve fragmented UTF-8 and retain token usage', async () => {
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => { finish = resolve; });
  let first!: () => void;
  const delivered = new Promise<void>((resolve) => { first = resolve; });
  const text = 'Leaves \u{1f331} use sunlight.';
  const bytes = Buffer.from(frame(text));
  const body = Readable.from((async function* () {
    for (let i = 0; i < bytes.length; i++) yield bytes.subarray(i, i + 1);
    await hold;
    yield frame('', 'stop');
    yield 'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":7}}\n\n';
    yield 'data: [DONE]\n\n';
  })());
  const trace = new RequestPerformance();
  let completed = false;
  const deltas: string[] = [];
  const reply = trace.run(() => readOpenAiStream(body, 'fixture-mini', async (delta) => {
    deltas.push(delta);
    first();
  })).then((value) => { completed = true; return value; });
  await delivered;
  assert.equal(deltas.join(''), text);
  assert.equal(completed, false);
  finish();
  assert.equal(await reply, text);
  assert.deepEqual(trace.finish('ChatController.stream', 'success').models,
    [{ model: 'fixture-mini', inputTokens: 42, outputTokens: 7, cachedInputTokens: undefined }]);
});

test('truncated, invalid and filtered provider streams cannot become successful replies', async () => {
  for (const text of [
    frame('Partial reply'),
    frame('Partial reply', 'stop'),
    'data: not-json\n\n',
    'data: {"error":{"message":"provider failed"}}\n\n',
    frame('Partial reply', 'content_filter') + 'data: [DONE]\n\n',
  ]) {
    await assert.rejects(readOpenAiStream(Readable.from([text]), 'fixture-mini', async () => {}), /retry/i);
  }
});

test('cancelling while consuming deltas stops provider consumption', async () => {
  const controller = new AbortController();
  let calls = 0;
  const body = Readable.from([frame('First') + frame('Second') + frame('', 'stop') + 'data: [DONE]\n\n']);
  await assert.rejects(readOpenAiStream(body, 'fixture-mini', async () => {
    calls++;
    controller.abort();
  }, controller.signal), (error: Error) => error.name === 'AbortError');
  assert.equal(calls, 1);
  assert.equal(body.destroyed, true);
});
