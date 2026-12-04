import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { StudentAuthService } from '../auth/student-auth.service';
import { LearningScoreService } from '../progress/learning-score.service';
import { SupabaseService } from '../supabase.service';
import { localDate } from '../notifications/push-time';
import { AttendanceController } from './attendance.controller';
import { AbsenceEmailService } from '../notifications/absence-email.service';

type Row = Record<string, unknown>;
const period = { startDate: '2000-01-10', endDate: '2000-01-31' };
const teacher = (sub = 'teacher') => ({ user: { role: 'teacher', sub, schoolId: 'school' } });
const student = (sub = 'a') => ({ user: { role: 'student', sub } });

function fixture() {
  const rows: Row[] = [];
  const leaves: Row[] = [];
  const photos: Row[] = [];
  const faults = { photoInsert: false };
  const db = Object.create(SupabaseService.prototype) as SupabaseService;
  const store = (incoming: Row[]) => {
    for (const mark of incoming) {
      const i = rows.findIndex((row) => ['school_id', 'class_key', 'attendance_date', 'student_id'].every((key) => row[key] === mark[key]));
      if (i < 0) rows.push(mark);
      else rows[i] = mark;
    }
    return { error: null };
  };
  db.client = { isMock: true, from: (table: string) => {
    const data = table === 'student_leave_requests' ? leaves : table === 'student_leave_photos' ? photos : rows;
    const filters: Array<(row: Row) => boolean> = [];
    let update: Row | null = null;
    let deleting = false;
    const query = {
      select: () => query,
      order: () => query,
      eq: (key: string, value: string) => { filters.push((row) => row[key] === value); return query; },
      in: (key: string, values: string[]) => { filters.push((row) => values.includes(String(row[key]))); return query; },
      limit: () => query,
      delete: () => { deleting = true; return query; },
      gte: (key: string, value: string) => { filters.push((row) => String(row[key]) >= value); return query; },
      lte: (key: string, value: string) => { filters.push((row) => String(row[key]) <= value); return query; },
      range: async (start: number, end: number) => ({ data: data.filter((row) => filters.every((filter) => filter(row))).slice(start, end + 1), error: null }),
      insert: (marks: Row[]) => ({
        select: async () => {
          if (table === 'student_leave_photos') {
            if (faults.photoInsert) return { data: [], error: { message: 'Photo storage failed' } };
            photos.push(...marks);
            return { data: marks, error: null };
          }
          if (table === 'student_leave_requests') {
            const inserted = marks.map((mark) => ({ ...mark, id: `leave-${leaves.length + 1}` }));
            leaves.push(...inserted);
            return { data: inserted, error: null };
          }
          store(marks);
          return { data: marks, error: null };
        },
      }),
      update: (changes: Row) => { update = changes; return query; },
      then: (resolve: (result: unknown) => void) => {
        const matching = data.filter((item) => filters.every((filter) => filter(item)));
        if (update) for (const row of matching) Object.assign(row, update);
        if (deleting) for (const row of matching) data.splice(data.indexOf(row), 1);
        resolve({ data: matching, error: null });
      },
      upsert: async (marks: Row[]) => store(marks),
    };
    return query;
  } };
  const auth = Object.create(StudentAuthService.prototype) as StudentAuthService;
  auth.resolveTeacherGrades = async (id) => id === 'other-teacher' ? ['Class 9'] : ['Class 8'];
  auth.listSchoolProgressStudents = async () => [
    { id: 'a', name: 'Student A', className: 'Class 8' },
    { id: 'b', name: 'Student B', className: 'Class 8' },
    { id: 'c', name: 'Student C', className: 'Class 9' },
  ];
  auth.resolveStudentProfile = async (id) => ({ id, name: '', schoolId: 'school', className: 'Class 8', teacherId: '' });
  const learning = Object.create(LearningScoreService.prototype) as LearningScoreService;
  learning.getSchoolProgressPeriod = async () => period;
  let dispatches = 0;
  const emails = Object.create(AbsenceEmailService.prototype) as AbsenceEmailService;
  emails.dispatch = () => { dispatches++; };
  emails.notice = async () => ({
    email: 'student@example.test', enabled: true, status: 'ready',
    message: 'Absence notice', messagingNote: 'WhatsApp and SMS are not enabled.',
  });
  return { db, rows, leaves, photos, faults, learning, emails, dispatches: () => dispatches, controller: new AttendanceController(db, auth, learning, emails) };
}

const photo = { fileName: 'request.png', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' };
const signature = [[{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.7 }]];

test('a photo can replace the typed message and is private to the student and assigned school/class teachers', async () => {
  const f = fixture();
  await f.controller.save(teacher(), {
    className: 'Class 8', date: '2000-01-11', saved: false,
    entries: [{ studentId: 'a', present: true }, { studentId: 'b', present: true }],
  });
  await f.controller.submitLeave(student(), { date: '2000-01-11', message: '', signature, photo });
  assert.equal(f.rows.find((row) => row.student_id === 'a')?.present, false);
  const own = (await f.controller.studentLeaves(student())).requests[0];
  assert(own.hasPhoto);
  assert.equal(own.message, 'Handwritten leave request attached.');
  assert(!('dataUrl' in own));
  assert.deepEqual((await f.controller.studentPhoto(student(), own.id)).photo, photo);
  assert.deepEqual((await f.controller.teacherPhoto(teacher(), own.id)).photo, photo);
  assert((await f.controller.register(teacher(), 'Class 8', '2000-01-11')).students[0].leaveRequests[0].hasPhoto);
  await assert.rejects(f.controller.studentPhoto(student('b'), own.id), /not available/);
  await assert.rejects(f.controller.teacherPhoto(teacher('other-teacher'), own.id), /not available/);
  await assert.rejects(f.controller.teacherPhoto({ user: { role: 'teacher', sub: 'teacher', schoolId: 'other-school' } }, own.id), /not available/);
  await assert.rejects(f.controller.submitLeave(student(), { date: '2000-01-11', signature, photo }), /already exists/);
  assert.equal(f.photos.length, 1);
  assert.equal(f.dispatches(), 2);
  await f.controller.submitLeave(student('b'), { date: '2000-01-12', signature, photo });
  const unsaved = await f.controller.register(teacher(), 'Class 8', '2000-01-12');
  assert.equal(unsaved.saved, false);
  assert.deepEqual(unsaved.students.map((item) => item.present), [true, false]);
});

test('photo leave requests still require a parent signature and reject malformed, spoofed or oversized images before writing', async () => {
  const f = fixture();
  await assert.rejects(f.controller.submitLeave(student(), { date: '2000-01-11', photo }), /signature/);
  for (const dataUrl of ['data:image/svg+xml;base64,PHN2Zy8+', 'data:image/jpeg;base64,SGVsbG8=', 'https://example.test/photo.png',
    `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(2 * 1024 * 1024)]).toString('base64')}`]) {
    await assert.rejects(f.controller.submitLeave(student(), { date: '2000-01-11', signature, photo: { ...photo, dataUrl } }), /photo/i);
  }
  assert.equal(f.leaves.length, 0);
  assert.equal(f.rows.length, 0);
  assert.equal(f.dispatches(), 0);
});

test('photo storage failure keeps the original saved attendance and rolls back the mock request', async () => {
  const f = fixture();
  await f.controller.save(teacher(), {
    className: 'Class 8', date: '2000-01-11', saved: false,
    entries: [{ studentId: 'a', present: true }, { studentId: 'b', present: true }],
  });
  f.faults.photoInsert = true;
  await assert.rejects(f.controller.submitLeave(student(), { date: '2000-01-11', signature, photo }), /Attendance is unavailable/);
  assert.equal(f.leaves.length, 0);
  assert.equal(f.photos.length, 0);
  assert(f.rows.every((row) => row.present));
  assert.equal(f.dispatches(), 1);
});

test('photo size is limited to exactly 2 MiB of decoded bytes', async () => {
  const bytes = Buffer.alloc(2 * 1024 * 1024);
  Buffer.from(photo.dataUrl.split(',')[1], 'base64').copy(bytes);
  const accepted = fixture();
  await accepted.controller.submitLeave(student(), { date: '2000-01-11', signature,
    photo: { ...photo, dataUrl: `data:image/png;base64,${bytes.toString('base64')}` } });
  assert.equal(accepted.photos.length, 1);
  const rejected = fixture();
  await assert.rejects(rejected.controller.submitLeave(student(), { date: '2000-01-11', signature,
    photo: { ...photo, dataUrl: `data:image/png;base64,${Buffer.concat([bytes, Buffer.alloc(1)]).toString('base64')}` } }), /photo/i);
  assert.equal(rejected.leaves.length, 0);
  assert.equal(rejected.dispatches(), 0);
});

test('production photo requests use the atomic RPC without changing the existing text-only contract', async () => {
  const f = fixture();
  f.db.client.isMock = false;
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  f.db.client.rpc = async (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return { error: null }; };
  await f.controller.submitLeave(student(), { date: '2000-01-11', signature, photo });
  await f.controller.submitLeave(student(), { date: '2000-01-12', message: 'Please excuse me', signature });
  assert.deepEqual(calls.map((call) => call.name), ['submit_student_leave_with_photo', 'submit_student_leave']);
  assert.equal(calls[0].args.p_photo_data_url, photo.dataUrl);
  assert.equal(calls[0].args.p_photo_name, 'request.png');
  assert.equal(calls[0].args.p_message, 'Handwritten leave request attached.');
  assert(!('p_photo_data_url' in calls[1].args));
  f.db.client.rpc = async () => ({ error: { message: 'Photo storage failed' } });
  await assert.rejects(f.controller.submitLeave(student(), { date: '2000-01-13', signature, photo }), /Attendance is unavailable/);
  assert.equal(f.dispatches(), 2);
});

test('only saved marks count, and another assigned teacher can correct one student without changing the others', async () => {
  const { controller, rows } = fixture();
  const day = '2000-01-11';
  const draft = await controller.register(teacher(), 'Class 8', day);
  assert.deepEqual(draft.students.map(({ id, present }) => [id, present]), [['a', true], ['b', true]]);
  assert.equal(draft.saved, false);
  assert.equal((await controller.student(student())).percentage, null);
  await controller.save(teacher(), { className: 'Class 8', date: day, saved: false, entries: [
    { studentId: 'a', present: false }, { studentId: 'b', present: false },
  ] });
  const register = await controller.register(teacher('second'), 'Class 8', day);
  assert(register.saved);
  assert(register.students.every((mark) => mark.recorded && !mark.present));
  await controller.save(teacher('second'), { className: 'Class 8', date: day, saved: true, entries: [{ studentId: 'a', present: true }] });
  await controller.save(teacher(), { className: 'Class 8', date: '2000-01-13', saved: false, entries: [
    { studentId: 'a', present: false }, { studentId: 'b', present: true },
  ] });
  rows.push({ school_id: 'school', class_key: 'class 8', attendance_date: '2000-01-09', student_id: 'a', present: false });
  rows.push({ school_id: 'another-school', class_key: 'class 8', attendance_date: '2000-01-12', student_id: 'a', present: false });
  const result = await controller.student(student());
  assert.equal(result.percentage, 50);
  assert.deepEqual(result.records, [{ date: '2000-01-13', present: false }, { date: day, present: true }]);
  assert.deepEqual((await controller.student(student('b'))).records.at(-1), { date: day, present: false });
});

test('leave requests update saved marks, default unsaved marks to absent, and remain class scoped', async () => {
  const { controller, rows } = fixture();
  const signature = [[{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.7 }]];
  const entries = [{ studentId: 'a', present: true }, { studentId: 'b', present: true }];
  await controller.save(teacher(), { className: 'Class 8', date: '2000-01-11', saved: false, entries });
  await controller.submitLeave(student(), { date: '2000-01-11', message: 'Please excuse me', signature });
  assert.equal(rows.find((row) => row.student_id === 'a')?.present, false);
  assert.equal((await controller.student(student())).percentage, 0);
  assert.equal((await controller.studentLeaves(student())).requests[0].message, 'Please excuse me');
  const saved = await controller.register(teacher(), 'Class 8', '2000-01-11');
  assert.equal(saved.students[0].present, false);
  assert.equal(saved.students[0].leaveRequests.length, 1);
  assert.equal((await controller.register(teacher('other-teacher'), 'Class 9', '2000-01-11')).students[0].leaveRequests.length, 0);
  await assert.rejects(controller.save(teacher(), { className: 'Class 8', date: '2000-01-11', saved: true, entries: [{ studentId: 'a', present: true }] }), /leave requests changed/);
  await controller.save(teacher(), { className: 'Class 8', date: '2000-01-11', saved: true, leaveIds: saved.leaveIds, entries: [{ studentId: 'a', present: true }] });
  assert.equal((await controller.student(student())).percentage, 100);
  await controller.submitLeave(student('b'), { date: '2000-01-12', message: 'Please excuse me', signature });
  const unsaved = await controller.register(teacher(), 'Class 8', '2000-01-12');
  assert.equal(unsaved.saved, false);
  assert.deepEqual(unsaved.students.map((item) => item.present), [true, false]);
  assert.equal((await controller.student(student('b'))).percentage, 100);
  await assert.rejects(controller.submitLeave(student(), { date: '2000-01-11', message: 'Again', signature }), /already exists/);
  await assert.rejects(controller.submitLeave(teacher(), { date: '2000-01-12', message: 'No', signature }), /Student access/);
  await assert.rejects(controller.submitLeave(student(), { date: '2000-01-13', message: 'No', signature: [[{ x: 2, y: 0 }]] }), /Invalid signature/);
});

test('concurrent mock requests cannot create duplicate leaves or overwrite a new request', async () => {
  const { controller, leaves, rows } = fixture();
  const signature = [[{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.7 }]];
  const body = { date: '2000-01-11', message: 'Please excuse me', signature };
  const results = await Promise.allSettled([controller.submitLeave(student(), body), controller.submitLeave(student(), body)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(leaves.length, 1);
  await assert.rejects(controller.save(teacher(), {
    className: 'Class 8', date: body.date, saved: false,
    entries: [{ studentId: 'a', present: true }, { studentId: 'b', present: true }],
  }), /leave requests changed/);
  assert.equal(rows.length, 0);
});

test('duplicate dates are rejected even if a student changed class', async () => {
  const { controller, leaves } = fixture();
  leaves.push({ id: 'existing', school_id: 'school', class_key: 'old class', student_id: 'a', leave_date: '2000-01-11' });
  await assert.rejects(controller.submitLeave(student(), {
    date: '2000-01-11', message: 'Please excuse me',
    signature: [[{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.7 }]],
  }), /already exists/);
  assert.equal(leaves.length, 1);
});

test('successful attendance and leave writes dispatch notices and students receive only their own contact guidance', async () => {
  const f = fixture();
  await f.controller.save(teacher(), {
    className: 'Class 8', date: '2000-01-11', saved: false,
    entries: [{ studentId: 'a', present: false }, { studentId: 'b', present: true }],
  });
  assert.equal(f.dispatches(), 1);
  await f.controller.submitLeave(student(), {
    date: '2000-01-12', message: 'Please excuse me',
    signature: [[{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.7 }]],
  });
  assert.equal(f.dispatches(), 2);
  f.emails.notice = async (id, schoolId) => {
    assert.equal(id, 'a');
    assert.equal(schoolId, 'school');
    return { email: 'student@example.test', enabled: true, status: 'ready', message: 'Notice', messagingNote: 'Email only' };
  };
  assert.equal((await f.controller.studentLeaves(student())).notifications.email, 'student@example.test');
  await assert.rejects(f.controller.submitLeave(student(), { date: '2000-01-12' }));
  assert.equal(f.dispatches(), 2);
});

test('teacher register retains yesterday notifications and historical request details', async () => {
  const { controller, leaves, learning } = fixture();
  const today = localDate(Date.now(), 'Asia/Kolkata')!;
  const dateAt = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  learning.getSchoolProgressPeriod = async () => ({ startDate: dateAt(-5), endDate: dateAt(5) });
  for (const offset of [-2, -1, 0, 1]) {
    leaves.push({ id: `leave-${offset}`, school_id: 'school', class_key: 'class 8', student_id: 'a',
      leave_date: dateAt(offset), message: 'Leave', signature: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]] });
  }
  const current = await controller.register(teacher(), 'Class 8', today);
  assert.deepEqual(current.students[0].leaveRequests.map((item) => item.date), [dateAt(-1), today, dateAt(1)]);
  const historic = await controller.register(teacher(), 'Class 8', dateAt(-2));
  assert(historic.students[0].leaveRequests.some((item) => item.date === dateAt(-2)));
});

test('upcoming requests are visible before the school period starts', async () => {
  const { controller, leaves, learning } = fixture();
  const today = localDate(Date.now(), 'Asia/Kolkata')!;
  const future = new Date(`${today}T00:00:00Z`);
  future.setUTCDate(future.getUTCDate() + 1);
  const date = future.toISOString().slice(0, 10);
  learning.getSchoolProgressPeriod = async () => ({ startDate: date, endDate: date });
  leaves.push({ id: 'upcoming', school_id: 'school', class_key: 'class 8', student_id: 'a', leave_date: date,
    message: 'Upcoming', signature: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]] });
  const register = await controller.register(teacher(), 'Class 8');
  assert.equal(register.date, null);
  assert.equal(register.students[0].leaveRequests[0].id, 'upcoming');
});

test('rejects unauthorized classes and students, wrong dates and incomplete initial registers', async () => {
  const { controller } = fixture();
  const body = { className: 'Class 8', date: '2000-01-11', saved: false, entries: [{ studentId: 'a', present: true }] };
  await assert.rejects(controller.save(teacher('other-teacher'), body), /assigned classes/);
  await assert.rejects(controller.save(student(), body), /Teacher access/);
  await assert.rejects(controller.student(teacher()), /Student access/);
  await assert.rejects(controller.save(teacher(), { ...body, date: '2000-02-01' }), /within the school progress period/);
  await assert.rejects(controller.save(teacher(), { ...body, entries: [{ studentId: 'c', present: true }] }), /not in this class/);
  await assert.rejects(controller.save(teacher(), body), /register or roster changed/);
});
