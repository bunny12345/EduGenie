import { strict as assert } from 'node:assert';
import { test, TestContext } from 'node:test';
import { EmailService } from '../auth/email.service';
import { StudentAuthService } from '../auth/student-auth.service';
import { SupabaseService } from '../supabase.service';
import { AbsenceEmailService } from './absence-email.service';

type Row = Record<string, unknown>;
const DAY = '2026-12-05';
const TABLE = 'student_absence_email_deliveries';

function fixture(t: TestContext) {
  const clock = { now: Date.parse(`${DAY}T04:30:00Z`) };
  t.mock.method(Date, 'now', () => clock.now);
  const tables: Record<string, Row[]> = {
    class_attendance: [], student_leave_requests: [], [TABLE]: [],
    schools: [{ id: 'school', school_name: 'Oak & Pine School' }],
  };
  const state = { configured: true, failMail: false, failSentWrite: false };
  const sent: Array<{ to: string; subject: string; html: string; text?: string }> = [];
  const contacts = new Map<string, string>([['a', 'alex@example.test'], ['b', 'blair@example.test']]);
  const db = Object.create(SupabaseService.prototype) as SupabaseService;
  db.client = { from: (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let changes: Row | null = null;
    let inserted: Row[] | null = null;
    let deleting = false;
    let start = 0;
    let end = Infinity;
    const query = {
      select: () => query,
      order: () => query,
      eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query; },
      lte: (key: string, value: string) => { filters.push((row) => String(row[key]) <= value); return query; },
      range: (first: number, last: number) => { start = first; end = last + 1; return query; },
      limit: (count: number) => { end = count; return query; },
      insert: (rows: Row[]) => { inserted = rows; return query; },
      update: (row: Row) => { changes = row; return query; },
      delete: () => { deleting = true; return query; },
      then: (resolve: (result: unknown) => void) => {
        if (state.failSentWrite && changes?.status === 'sent') {
          resolve({ data: [], error: { code: 'storage_failure' } });
          return;
        }
        if (inserted) {
          if (inserted.some((row) => tables[table].some((existing) => existing.id === row.id))) {
            resolve({ data: [], error: { code: '23505' } });
            return;
          }
          tables[table].push(...inserted);
          resolve({ data: inserted, error: null });
          return;
        }
        const matching = tables[table].filter((row) => filters.every((filter) => filter(row)));
        if (changes) matching.forEach((row) => Object.assign(row, changes));
        if (deleting) tables[table] = tables[table].filter((row) => !matching.includes(row));
        resolve({ data: matching.slice(start, end), error: null });
      },
    };
    return query;
  } };
  const auth = Object.create(StudentAuthService.prototype) as StudentAuthService;
  auth.resolveStudentProfile = async (id) => ({
    id, schoolId: 'school', className: 'Class 8', name: id === 'a' ? 'Alex <Test>' : 'Blair', teacherId: '',
  });
  auth.schoolAccountContact = async (_school, _role, id) => ({ email: contacts.get(id) || '', phone: '+919999999999' });
  auth.listLocalSchools = () => [];
  const email = Object.create(EmailService.prototype) as EmailService;
  email.isConfigured = () => state.configured;
  email.sendMail = async (to, subject, html, text) => {
    sent.push({ to, subject, html, text });
    return { ok: !state.failMail };
  };
  const service = new AbsenceEmailService(db, auth, email);
  const mark = (studentId = 'a', present = false, date = DAY, schoolId = 'school', classKey = 'class 8') =>
    tables.class_attendance.push({ student_id: studentId, school_id: schoolId, class_key: classKey, attendance_date: date, present });
  const leave = (studentId = 'a', date = DAY, createdAt = '2026-12-04T06:00:00Z') =>
    tables.student_leave_requests.push({ student_id: studentId, school_id: 'school', class_key: 'class 8', leave_date: date, created_at: createdAt });
  return { service, db, auth, email, state, sent, tables, clock, contacts, mark, leave };
}

test('only actual current-day absences notify the registered email with school and class details', async (t) => {
  const f = fixture(t);
  f.mark();
  f.mark('b', true);
  f.mark('b', false, DAY, 'school', 'old class');
  f.mark('a', false, DAY, 'another-school');
  f.mark('b', false, '2026-12-04');
  f.mark('b', false, '2026-12-06');
  f.leave('a');
  f.leave('b');
  await f.service.tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'alex@example.test');
  assert.match(f.sent[0].text!, /Oak & Pine School/);
  assert.match(f.sent[0].text!, /Class 8.*absent today, 5 December 2026/);
  assert.match(f.sent[0].html, /Alex &lt;Test&gt;/);
  assert.match(f.sent[0].html, /Oak &amp; Pine School/);
  assert.equal(f.tables[TABLE][0].status, 'sent');
});

test('future leaves wait until 9 AM India time on that date; a request made today notifies immediately', async (t) => {
  const f = fixture(t);
  f.leave('a');
  f.leave('b', DAY, `${DAY}T02:00:00Z`);
  f.leave('a', '2026-12-06');
  f.clock.now = Date.parse(`${DAY}T03:29:00Z`);
  await f.service.tick();
  assert.deepEqual(f.sent.map((mail) => mail.to), ['blair@example.test']);
  f.clock.now += 60_000;
  await f.service.tick();
  assert.deepEqual(f.sent.map((mail) => mail.to), ['blair@example.test', 'alex@example.test']);
  f.clock.now = Date.parse('2026-12-06T03:29:00Z');
  await f.service.tick();
  assert.equal(f.sent.length, 2);
  f.clock.now += 60_000;
  await f.service.tick();
  assert.equal(f.sent.length, 3);
  assert.match(f.sent[2].text!, /absent today, 6 December 2026/);
});

test('database claims suppress duplicate notices across concurrent workers, edits and restarts', async (t) => {
  const f = fixture(t);
  f.mark();
  f.leave();
  const other = new AbsenceEmailService(f.db, f.auth, f.email);
  await Promise.all([f.service.tick(), other.tick(), f.service.tick()]);
  assert.equal(f.sent.length, 1);
  f.tables.class_attendance[0].present = true;
  await other.tick();
  f.tables.class_attendance[0].present = false;
  await new AbsenceEmailService(f.db, f.auth, f.email).tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.tables[TABLE].length, 1);
});

test('failed email delivery retries after 15 minutes, but never on a later school date', async (t) => {
  const f = fixture(t);
  f.mark();
  f.state.failMail = true;
  await f.service.tick();
  assert.equal(f.tables[TABLE][0].status, 'failed');
  await f.service.tick();
  assert.equal(f.sent.length, 1);
  f.clock.now += 15 * 60_000;
  f.state.failMail = false;
  await f.service.tick();
  assert.equal(f.sent.length, 2);
  assert.equal(f.tables[TABLE][0].status, 'sent');
  assert.equal(f.tables[TABLE][0].attempts, 2);
  f.mark('b');
  f.state.failMail = true;
  await f.service.tick();
  assert.equal(f.sent.length, 3);
  f.clock.now = Date.parse('2026-12-06T04:30:00Z');
  await f.service.tick();
  assert.equal(f.sent.length, 3);
});

test('a correction while preparing the email cancels it and a later real absence can still notify', async (t) => {
  const f = fixture(t);
  f.mark();
  const contact = f.auth.schoolAccountContact.bind(f.auth);
  f.auth.schoolAccountContact = async (...args) => {
    f.tables.class_attendance[0].present = true;
    return contact(...args);
  };
  await f.service.tick();
  assert.equal(f.sent.length, 0);
  assert.equal(f.tables[TABLE].length, 0);
  f.auth.schoolAccountContact = contact;
  f.tables.class_attendance[0].present = false;
  await f.service.tick();
  assert.equal(f.sent.length, 1);
});

test('a school-date rollover during email preparation does not send the previous day notice', async (t) => {
  const f = fixture(t);
  f.mark();
  const contact = f.auth.schoolAccountContact.bind(f.auth);
  f.auth.schoolAccountContact = async (...args) => {
    f.clock.now = Date.parse('2026-12-05T18:30:00Z');
    return contact(...args);
  };
  await f.service.tick();
  assert.equal(f.sent.length, 0);
  assert.equal(f.tables[TABLE].length, 0);
});

test('missing email, disabled SMTP and contact failures are visible without pretending WhatsApp is enabled', async (t) => {
  const f = fixture(t);
  const ready = await f.service.notice('a', 'school');
  assert.equal(ready.email, 'alex@example.test');
  assert(ready.enabled);
  assert.match(ready.messagingNote, /not enabled/);
  f.contacts.set('a', 'invalid');
  assert.equal((await f.service.notice('a', 'school')).status, 'no_email');
  f.mark();
  await f.service.tick();
  assert.equal(f.sent.length, 0);
  assert.equal(f.tables[TABLE][0].status, 'failed');
  f.contacts.set('a', 'alex@example.test');
  f.state.configured = false;
  assert.equal((await f.service.notice('a', 'school')).status, 'not_configured');
  f.auth.schoolAccountContact = async () => { throw new Error('Contact storage unavailable'); };
  assert.equal((await f.service.notice('a', 'school')).status, 'unavailable');
  await f.service.tick();
  assert.equal(f.sent.length, 0);
});

test('accepted emails with an uncertain confirmation are not automatically resent', async (t) => {
  const f = fixture(t);
  f.mark();
  f.state.failSentWrite = true;
  await f.service.tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.tables[TABLE][0].status, 'sending');
  f.state.failSentWrite = false;
  f.clock.now += 16 * 60_000;
  await new AbsenceEmailService(f.db, f.auth, f.email).tick();
  assert.equal(f.sent.length, 1);
});
