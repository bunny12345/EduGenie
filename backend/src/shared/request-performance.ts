import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import { performance } from 'perf_hooks';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, finalize, tap } from 'rxjs';
import { Response } from 'express';
import { recordSchoolTokenUsage } from './school-token-usage';

type Stage = 'chat_context' | 'chat_model' | 'homework_safety' | 'speech_script' |
  'speech_verification' | 'tts_audio' | 'transcription' | 'history_reads' |
  'lesson_reads' | 'homework_context' | 'input_embedding' | 'profile_read';
type Outcome = 'success' | 'error' | 'cancelled';

const storage = new AsyncLocalStorage<RequestPerformance>();
const milliseconds = (start: number) => Math.round((performance.now() - start) * 100) / 100;

export class RequestPerformance {
  readonly id = randomUUID();
  private readonly started = performance.now();
  private closed = false;
  private readonly active = new Set<() => void>();
  private readonly stages: Partial<Record<Stage, { calls: number; durationMs: number }>> = {};
  private readonly models: Array<{ model: string; inputTokens?: number; outputTokens?: number; cachedInputTokens?: number }> = [];

  run<T>(work: () => T): T {
    return storage.run(this, work);
  }

  start(stage: Stage): () => void {
    if (this.closed) return () => {};
    const started = performance.now();
    let stopped = false;
    const finish = () => {
      if (stopped || this.closed) return;
      stopped = true;
      this.active.delete(finish);
      const previous = this.stages[stage] || { calls: 0, durationMs: 0 };
      this.stages[stage] = {
        calls: previous.calls + 1,
        durationMs: Math.round((previous.durationMs + milliseconds(started)) * 100) / 100,
      };
    };
    this.active.add(finish);
    return finish;
  }

  modelUsage(model: string, usage: unknown): void {
    if (this.closed) return;
    const data = usage && typeof usage === 'object' ? usage as Record<string, unknown> : {};
    const details = data.prompt_tokens_details;
    const cached = details && typeof details === 'object' ? (details as Record<string, unknown>).cached_tokens : undefined;
    const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    this.models.push({
      model: /^[a-zA-Z0-9_.:-]{1,100}$/.test(model) ? model : 'configured-model',
      inputTokens: count(data.prompt_tokens),
      outputTokens: count(data.completion_tokens),
      cachedInputTokens: count(cached),
    });
  }

  serverTiming(): string {
    return [`handler;dur=${milliseconds(this.started)}`,
      ...Object.entries(this.stages).map(([name, value]) => `${name};dur=${value.durationMs}`),
    ].join(', ');
  }

  finish(handler: string, outcome: Outcome) {
    for (const stop of this.active) stop();
    this.closed = true;
    return { event: 'request_performance', id: this.id, handler, outcome,
      durationMs: milliseconds(this.started), stages: this.stages, models: this.models };
  }
}

export function startPerformanceStage(stage: Stage): () => void {
  return storage.getStore()?.start(stage) || (() => {});
}

export async function measurePerformanceStage<T>(stage: Stage, work: () => PromiseLike<T>): Promise<T> {
  const finish = startPerformanceStage(stage);
  try { return await work(); }
  finally { finish(); }
}

export function recordModelUsage(model: string, usage: unknown): void {
  if (usage && typeof usage === 'object') {
    const data = usage as Record<string, unknown>;
    recordSchoolTokenUsage(data.prompt_tokens, data.completion_tokens);
  }
  storage.getStore()?.modelUsage(model, usage);
}

@Injectable()
export class RequestPerformanceInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (process.env.PERFORMANCE_LOGGING !== 'true' && process.env.PERFORMANCE_LOGGING !== '1') return next.handle();
    const trace = new RequestPerformance();
    const response = context.switchToHttp().getResponse<Response>();
    const handler = `${context.getClass().name}.${context.getHandler().name}`;
    let outcome: Outcome = 'cancelled';
    return new Observable((subscriber) => trace.run(() => next.handle().pipe(
      tap({
        next: (value) => {
          outcome = value && typeof value === 'object' && 'success' in value && value.success === false ? 'error' : 'success';
          if (!response.headersSent) {
            response.setHeader('Server-Timing', trace.serverTiming());
            response.setHeader('X-Performance-Id', trace.id);
          }
        },
        error: () => { outcome = 'error'; },
      }),
      finalize(() => {
        console.info(JSON.stringify(trace.finish(handler, response.destroyed ? 'cancelled' : outcome)));
      }),
    ).subscribe(subscriber)));
  }
}
