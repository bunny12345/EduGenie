import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AuthGuard } from '../auth/auth.guard';
import { StudentAuthService } from '../auth/student-auth.service';
import { ExamControlService } from '../exams/exam-control.service';
import { LearningScoreService } from '../progress/learning-score.service';
import { SupabaseService } from '../supabase.service';
import { TimetableController } from './timetable.controller';

type Row = Record<string, any>;
const period = { startDate: '2026-01-01', endDate: '2026-12-31' };
const teacher = (sub = 'teacher', schoolId = 'school') => ({ user: { sub, schoolId, role: 'teacher' } });
const student = (sub = 'student') => ({ user: { sub, role: 'student' } });
const maths = [{ subject: 'Mathematics', start: '09:00', end: '10:00' }];
const science = [{ subject: 'Science', start: '09:00', end: '10:00' }];

function fixture() {
  const rows: Row[] = [];
  const db = Object.create(SupabaseService.prototype) as SupabaseService;
  db.client = { from: () => {
    let matches: Array<(row: Row) => boolean> = [];
    let operation = 'read';
    let values: Row | null = null;
    const result = () => {
      const selected = rows.filter((row) => matches.every((match) => match(row)));
      if (operation === 'insert') {
        if (rows.some((row) => ['school_id', 'class_key', 'period_start', 'period_end'].every((key) => row[key] === values![key]))) {
          return { data: null, error: { code: '23505' } };
        }
        rows.push(values!);
        return { data: [values], error: null };
      }
      if (operation === 'update') for (const row of selected) Object.assign(row, values);
      return { data: selected, error: null };
    };
    const query = {
      select: () => query,
      insert: (input: Row[]) => { operation = 'insert'; values = input[0]; return query; },
      update: (input: Row) => { operation = 'update'; values = input; return query; },
      eq: (key: string, value: unknown) => { matches.push((row) => row[key] === value); return query; },
      limit: () => query,
      then: (resolve: (value: unknown) => void) => resolve(result()),
    };
    return query;
  } };
  const auth = Object.create(StudentAuthService.prototype) as StudentAuthService;
  auth.resolveTeacherGrades = async (id) => id === 'other' ? ['Class 9'] : ['Class 8'];
  auth.listClassTeachers = async () => [{ id: 't', name: 'Teacher', subject: 'Mathematics' }];
  auth.resolveStudentProfile = async (id) => ({ id, name: '', schoolId: id === 'other' ? 'other-school' : 'school', className: 'Class 8', teacherId: '' });
  const learning = Object.create(LearningScoreService.prototype) as LearningScoreService;
  learning.getSchoolProgressPeriod = async () => period;
  return { controller: new TimetableController(db, auth, learning), db, auth, learning };
}

test('applies day, week, month and year precedence and exposes the same schedule to students', async () => {
  const { controller } = fixture();
  const save = (date: string, scope: string, version: number, slots: unknown, reset = false) =>
    controller.save(teacher(), { className: 'Class 8', date, scope, version, slots, reset });
  await save('2026-03-02', 'year', 0, maths);
  await save('2026-03-02', 'month', 1, science);
  await save('2026-03-02', 'week', 2, maths);
  await save('2026-03-02', 'day', 3, []);
  const view = await controller.teacherView(teacher(), 'Class 8', '2026-03-02');
  assert.deepEqual(view.subjects, ['Mathematics']);
  assert.deepEqual(view.days[0].slots, []);
  assert.equal(view.days[0].scope, 'day');
  assert.deepEqual((await controller.studentView(student(), '2026-03-02')).days, view.days);
  await save('2026-03-02', 'day', 4, undefined, true);
  assert.equal((await controller.studentView(student(), '2026-03-02')).days[0].scope, 'week');
  assert.equal((await controller.studentView(student(), '2026-03-09')).days[0].scope, 'month');
  assert.equal((await controller.studentView(student(), '2026-04-06')).days[0].scope, 'year');
  assert.deepEqual((await controller.studentView(student('other'), '2026-03-02')).days[0].slots, []);
});

test('rejects unauthorized access, stale saves, invalid dates and overlapping entries', async () => {
  const { controller } = fixture();
  const valid = { className: 'Class 8', date: '2026-03-02', scope: 'year', version: 0, slots: maths };
  await assert.rejects(controller.save(teacher('other'), valid), /assigned classes/);
  await assert.rejects(controller.save(student(), valid), /Teacher access/);
  await assert.rejects(controller.studentView(teacher()), /Student access/);
  await assert.rejects(controller.save(teacher(), { ...valid, date: '2027-01-01' }), /within the school progress period/);
  await assert.rejects(controller.save(teacher(), { ...valid, slots: [...maths, { subject: 'Science', start: '09:30', end: '10:30' }] }), /overlap/);
  await controller.save(teacher(), valid);
  await assert.rejects(controller.save(teacher(), valid), /changed/);
});

test('simultaneous initial saves cannot overwrite each other', async () => {
  const { controller } = fixture();
  const body = { className: 'Class 8', date: '2026-03-02', scope: 'year', version: 0 };
  const results = await Promise.allSettled([
    controller.save(teacher(), { ...body, slots: maths }),
    controller.save(teacher('second'), { ...body, slots: science }),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
  const view = await controller.studentView(student(), '2026-03-02');
  assert.equal(view.days[0].slots.length, 1);
});

test('authenticated HTTP requests share saved schedules and enforce role access', async (t) => {
  const { db, auth, learning } = fixture();
  auth.onModuleInit = () => {};
  db.client.isMock = true;
  db.verifyJwt = (token?: string) => {
    if (token === 'Bearer teacher') return teacher().user;
    if (token === 'Bearer student') return student().user;
    if (token === 'Bearer other') return teacher('other').user;
    return null;
  };
  @Module({
    controllers: [TimetableController],
    providers: [
      AuthGuard,
      { provide: SupabaseService, useValue: db },
      { provide: StudentAuthService, useValue: auth },
      { provide: LearningScoreService, useValue: learning },
      { provide: ExamControlService, useValue: {} },
    ],
  })
  class TimetableTestModule {}
  const app = await NestFactory.create(TimetableTestModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const base = await app.getUrl();
  const request = (path: string, token: string, body?: unknown) => fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal((await request('/teacher/timetable', 'student')).status, 403);
  assert.equal((await request('/teacher/timetable?className=Class%208', 'other')).status, 403);
  assert.equal((await request('/progress/timetable', 'invalid')).status, 401);
  const saved = await request('/teacher/timetable', 'teacher', {
    className: 'Class 8', date: '2026-03-02', scope: 'year', version: 0, slots: maths,
  });
  assert.equal(saved.status, 201);
  const response = await request('/progress/timetable?date=2026-03-02', 'student');
  assert.equal(response.status, 200);
  const payload = await response.json() as { days: Array<{ slots: typeof maths }> };
  assert.deepEqual(payload.days[0].slots, maths);
});
