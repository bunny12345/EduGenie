import { AsyncLocalStorage } from 'async_hooks';
import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor, ServiceUnavailableException } from '@nestjs/common';
import { Observable } from 'rxjs';
import { SupabaseService } from '../supabase.service';

const usageScope = new AsyncLocalStorage<(input: number, output: number) => void>();
const validCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function recordSchoolTokenUsage(input: unknown, output: unknown): void {
  if (validCount(input) && validCount(output) && (input > 0 || output > 0)) {
    usageScope.getStore()?.(input, output);
  }
}

@Injectable()
export class SchoolTokenUsage {
  private readonly logger = new Logger(SchoolTokenUsage.name);
  private lastWarning = 0;

  constructor(private readonly db: SupabaseService) {}

  get enabled() {
    return !this.db.client.isMock && Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
  }

  async add(schoolId: string, input: number, output: number) {
    try {
      const { error } = await this.db.client.rpc('add_school_token_usage', {
        p_school_id: schoolId, p_input_tokens: input, p_output_tokens: output,
      }).abortSignal(AbortSignal.timeout(5_000));
      if (error) throw new Error(error.code || 'database error');
    } catch (error) {
      if (Date.now() - this.lastWarning >= 60_000) {
        this.lastWarning = Date.now();
        this.logger.warn(`Could not record school token usage (${error instanceof Error ? error.message : 'unknown error'}).`);
      }
    }
  }

  async summary() {
    if (!this.enabled) throw new ServiceUnavailableException('School token tracking is not configured.');
    const { data, error } = await this.db.client.rpc('summarize_school_token_usage')
      .abortSignal(AbortSignal.timeout(5_000));
    if (error || !Array.isArray(data) || data.some((row) =>
      typeof row?.school_id !== 'string' || !validCount(row.input_tokens) || !validCount(row.output_tokens))) {
      this.logger.warn(`Could not read school token usage (${error?.code || 'invalid response'}).`);
      throw new ServiceUnavailableException('School token usage is unavailable. Try refreshing.');
    }
    return data.map((row: { school_id: string; input_tokens: number; output_tokens: number }) => ({
      schoolId: row.school_id, inputTokens: row.input_tokens, outputTokens: row.output_tokens,
    }));
  }
}

@Injectable()
export class SchoolTokenUsageInterceptor implements NestInterceptor {
  constructor(private readonly usage: SchoolTokenUsage) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { usageSchoolId } = context.switchToHttp().getRequest<{ usageSchoolId?: string }>();
    if (!usageSchoolId || !this.usage.enabled) return next.handle();
    return new Observable((subscriber) => usageScope.run(
      (input, output) => { void this.usage.add(usageSchoolId, input, output); },
      () => next.handle().subscribe(subscriber),
    ));
  }
}
