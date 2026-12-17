import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CallHandler, ExecutionContext } from '@nestjs/common';
import { defer, firstValueFrom } from 'rxjs';
import { AuthGuard } from '../auth/auth.guard';
import { ExamControlService } from '../exams/exam-control.service';
import { SupabaseService } from '../supabase.service';
import { recordModelUsage } from './request-performance';
import { recordSchoolTokenUsage, SchoolTokenUsage, SchoolTokenUsageInterceptor } from './school-token-usage';

test('school usage is isolated across overlapping requests and trusts database membership, not claims or body', async (t) => {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only';
  t.after(() => {
    if (key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = key;
  });
  const writes: object[] = [];
  const db = Object.create(SupabaseService.prototype) as SupabaseService;
  db.verifyJwt = (token) => ({ sub: token, role: 'student', schoolId: 'untrusted-claim' });
  db.client = {
    from(table: string) {
      assert.equal(table, 'students');
      return { select: () => ({ eq: (_: string, id: string) => ({
        limit: async () => ({ data: [{ id, school_id: id === 'unlinked' ? null : `school-${id}` }] }),
      }) }) };
    },
    rpc(name: string, args: object) {
      assert.equal(name, 'add_school_token_usage');
      writes.push(args);
      return { abortSignal: async () => ({ error: null }) };
    },
  };
  const guard = new AuthGuard(db, Object.create(ExamControlService.prototype));
  const interceptor = new SchoolTokenUsageInterceptor(new SchoolTokenUsage(db));
  async function run(id: string, input: number, authenticated = true) {
    const request = { headers: { authorization: id }, body: { schoolId: 'untrusted-body' } };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as ExecutionContext;
    if (authenticated) await guard.canActivate(context);
    const handler: CallHandler = { handle: () => defer(async () => {
      await new Promise((resolve) => setTimeout(resolve, input));
      recordModelUsage('test-model', { prompt_tokens: input, completion_tokens: 2 });
      recordSchoolTokenUsage(-1, 5);
      return 'unchanged';
    }) };
    assert.equal(await firstValueFrom(interceptor.intercept(context, handler)), 'unchanged');
  }
  await Promise.all([run('a', 10), run('b', 3), run('unlinked', 5), run('public', 6, false)]);
  assert.deepEqual(writes, [
    { p_school_id: 'school-b', p_input_tokens: 3, p_output_tokens: 2 },
    { p_school_id: 'school-a', p_input_tokens: 10, p_output_tokens: 2 },
  ]);
});

test('a failed usage summary read is not reported as zero usage', async (t) => {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only';
  t.after(() => {
    if (key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = key;
  });
  const db = Object.create(SupabaseService.prototype) as SupabaseService;
  let response: object = { data: [{ school_id: 'school-a', input_tokens: 100, output_tokens: 20 }] };
  db.client = { rpc: () => ({ abortSignal: async () => response }) };
  const usage = new SchoolTokenUsage(db);
  assert.deepEqual(await usage.summary(), [{ schoolId: 'school-a', inputTokens: 100, outputTokens: 20 }]);
  response = { error: { code: 'PGRST202' }, data: null };
  await assert.rejects(usage.summary(), /School token usage is unavailable/);
});

test('teacher usage is attributed from the teacher record even without a school claim', async () => {
  const db = Object.create(SupabaseService.prototype) as SupabaseService;
  db.verifyJwt = () => ({ sub: 'teacher-1', role: 'teacher' });
  db.client = { from: () => ({ select: () => ({ eq: () => ({
    limit: async () => ({ data: [{ id: 'teacher-1', school_id: 'school-t' }] }),
  }) }) }) };
  const request: { headers: object; usageSchoolId?: string } = { headers: { authorization: 'Bearer t' } };
  const context = { switchToHttp: () => ({ getRequest: () => request }) } as ExecutionContext;
  await new AuthGuard(db, Object.create(ExamControlService.prototype)).canActivate(context);
  assert.equal(request.usageSchoolId, 'school-t');
});
