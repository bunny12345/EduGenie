import 'reflect-metadata';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Controller, Get, Module, Param } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RequestPerformance, RequestPerformanceInterceptor, measurePerformanceStage, recordModelUsage } from './request-performance';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('overlapping requests retain separate stages, usage and monotonic timings', async () => {
  const first = new RequestPerformance();
  const second = new RequestPerformance();
  await Promise.all([
    first.run(() => measurePerformanceStage('chat_model', async () => {
      await delay(25);
      recordModelUsage('fixture-mini', { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 50 }, text: 'private' });
    })),
    second.run(() => measurePerformanceStage('transcription', () => delay(5))),
  ]);
  const a = first.finish('ChatController.chat', 'success');
  const b = second.finish('ChatController.transcribeAudio', 'success');
  assert(a.durationMs >= 20);
  assert(a.stages.chat_model!.durationMs >= 20);
  assert.equal(a.stages.chat_model!.calls, 1);
  assert.deepEqual(a.models, [{ model: 'fixture-mini', inputTokens: 100, outputTokens: 20, cachedInputTokens: 50 }]);
  assert.equal(a.stages.transcription, undefined);
  assert.equal(b.stages.chat_model, undefined);
  assert.notEqual(a.id, b.id);
  assert(!JSON.stringify(a).includes('private'));
  first.run(() => recordModelUsage('ignored-background-work', {}));
  assert.equal(a.models.length, 1);
});

test('stage failures preserve the original error and still record elapsed time', async () => {
  const trace = new RequestPerformance();
  const failure = new Error('fixture failure');
  await assert.rejects(trace.run(() => measurePerformanceStage('homework_safety', async () => {
    await delay(5);
    throw failure;
  })), (error) => error === failure);
  assert.equal(trace.finish('ChatController.chat', 'error').stages.homework_safety!.calls, 1);
  const cancelled = new RequestPerformance();
  const stop = cancelled.start('chat_context');
  await delay(5);
  const record = cancelled.finish('ChatController.chat', 'cancelled');
  assert(record.stages.chat_context!.durationMs > 0);
  stop();
  assert.equal(record.stages.chat_context!.calls, 1);
});

@Controller('fixture')
class TraceController {
  @Get(':privateId')
  async response(@Param('privateId') privateId: string) {
    await measurePerformanceStage('chat_model', () => delay(5));
    recordModelUsage('fixture-mini', { prompt_tokens: 10, completion_tokens: 2 });
    return { success: false, error: `private-body-${privateId}` };
  }
}

@Module({ controllers: [TraceController] })
class TraceModule {}

test('HTTP diagnostics are opt-in and do not log identifiers, queries or response contents', async () => {
  const previous = process.env.PERFORMANCE_LOGGING;
  const originalLog = console.info;
  const logs: string[] = [];
  const app = await NestFactory.create(TraceModule, { logger: false });
  app.useGlobalInterceptors(new RequestPerformanceInterceptor());
  try {
    console.info = (message) => { logs.push(String(message)); };
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl();
    delete process.env.PERFORMANCE_LOGGING;
    const disabled = await fetch(`${url}/fixture/private-id?secret=private-query`);
    assert.equal(disabled.headers.get('server-timing'), null);
    assert.equal(logs.length, 0);
    process.env.PERFORMANCE_LOGGING = 'true';
    const enabled = await fetch(`${url}/fixture/private-id?secret=private-query`);
    const body = await enabled.json();
    assert.deepEqual(body, { success: false, error: 'private-body-private-id' });
    assert.match(enabled.headers.get('server-timing')!, /^handler;dur=\d/);
    const record = JSON.parse(logs[0]);
    assert.equal(record.id, enabled.headers.get('x-performance-id'));
    assert.equal(record.handler, 'TraceController.response');
    assert.equal(record.outcome, 'error');
    assert.equal(record.stages.chat_model.calls, 1);
    assert(!logs.join('').includes('private-'));
  } finally {
    console.info = originalLog;
    if (previous === undefined) delete process.env.PERFORMANCE_LOGGING;
    else process.env.PERFORMANCE_LOGGING = previous;
    await app.close();
  }
});
