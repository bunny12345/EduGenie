import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Readable } from 'stream';
import { Response } from 'node-fetch';
import { LlmIncompleteResponseError, LlmService } from './llm.service';

test('Luna uses compatible chat parameters for text, streaming, JSON and image requests while overrides retain their parameters', async () => {
  const oldKey = process.env.OPENAI_API_KEY;
  const oldModel = process.env.OPENAI_CHAT_MODEL;
  const oldProvider = process.env.LLM_PROVIDER;
  const oldOllama = process.env.OLLAMA_ONLY;
  process.env.OPENAI_API_KEY = 'fixture-key';
  delete process.env.OPENAI_CHAT_MODEL;
  delete process.env.LLM_PROVIDER;
  delete process.env.OLLAMA_ONLY;
  try {
    const llm = new LlmService();
    const requests: Record<string, any>[] = [];
    llm['requestOpenAiChat'] = async (body, signal) => {
      signal?.throwIfAborted();
      requests.push(body);
      if (body.stream) {
        return new Response(Readable.from([
          'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n',
        ]));
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"safe":true}' } }] }));
    };

    await llm.query('Hello');
    let delta = '';
    assert.equal(await llm.query('Hello', { onDelta: async (text) => { delta += text; } }), 'Hello');
    assert.equal(delta, 'Hello');
    await llm.query('Review this', { responseFormat: 'json', requireModelResponse: true, imageBase64: Buffer.from('image').toString('base64') });

    for (const body of requests) {
      assert.equal(body.model, 'gpt-6-luna');
      assert.equal(body.reasoning_effort, 'none');
      assert.equal(body.max_completion_tokens, 512);
      assert.equal(body.max_tokens, undefined);
    }
    assert.equal(requests[0].temperature, 0.7);
    assert.equal(requests[2].temperature, 0);
    assert.equal(requests[1].stream, true);
    assert.deepEqual(requests[2].response_format, { type: 'json_object' });
    assert.equal(requests[2].messages[0].content[1].type, 'image_url');

    await llm.query('Verify the homework reasoning.', {
      responseFormat: 'json', requireModelResponse: true, reasoningEffort: 'medium', maxOutputTokens: 4096,
    });

    assert.equal(requests[3].reasoning_effort, 'medium');
    assert.equal(requests[3].max_completion_tokens, 4096);
    assert.equal(requests[3].temperature, undefined, 'Reasoning mode must not send incompatible temperature settings');
    assert.deepEqual(requests[3].response_format, { type: 'json_object' });

    process.env.OPENAI_CHAT_MODEL = 'gpt-4o-mini';
    const overridden = new LlmService();
    overridden['requestOpenAiChat'] = llm['requestOpenAiChat'];
    await overridden.query('Review this', { responseFormat: 'json' });
    assert.equal(requests[4].model, 'gpt-4o-mini');
    assert.equal(requests[4].temperature, 0);
    assert.equal(requests[4].max_tokens, 512);
    assert.equal(requests[4].reasoning_effort, undefined);
    assert.equal(requests[4].max_completion_tokens, undefined);

    const jsonSchema = { name: 'example', schema: { type: 'object', properties: {}, required: [], additionalProperties: false } };
    await llm.query('Return JSON.', { responseFormat: 'json', jsonSchema });
    assert.deepEqual(requests[5].response_format, { type: 'json_schema', json_schema: { ...jsonSchema, strict: true } });
  } finally {
    for (const [name, value] of Object.entries({
      OPENAI_API_KEY: oldKey,
      OPENAI_CHAT_MODEL: oldModel,
      LLM_PROVIDER: oldProvider,
      OLLAMA_ONLY: oldOllama,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('complete-response callers distinguish truncated, refused and empty AI responses', async () => {
  const old = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OLLAMA_ONLY: process.env.OLLAMA_ONLY,
    LLM_PROVIDER: process.env.LLM_PROVIDER,
  };
  process.env.OPENAI_API_KEY = 'fixture-key';
  delete process.env.OLLAMA_ONLY;
  delete process.env.LLM_PROVIDER;
  try {
    const llm = new LlmService();
    for (const [choice, reason] of [
      [{ finish_reason: 'length', message: { content: null } }, 'length'],
      [{ finish_reason: 'length', message: { content: '{"partial":true}' } }, 'length'],
      [{ finish_reason: 'stop', message: { content: null, refusal: 'declined' } }, 'refused'],
      [{ finish_reason: 'stop', message: { content: '' } }, 'empty'],
    ] as const) {
      llm['requestOpenAiChat'] = async () => new Response(JSON.stringify({ choices: [choice] }));
      await assert.rejects(llm.query('Fixture', { requireModelResponse: true, requireCompleteResponse: true }),
        (error: unknown) => error instanceof LlmIncompleteResponseError && error.reason === reason);
    }
    llm['requestOpenAiChat'] = async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
    }));
    assert.equal(await llm.query('Fixture', { requireCompleteResponse: true }), '{"ok":true}');
  } finally {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
