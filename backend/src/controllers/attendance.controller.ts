import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Logger, NotFoundException, Param, Post, Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { StudentAuthService } from '../auth/student-auth.service';
import { requireStudentIdentity } from '../auth/student-identity';
import { localDate } from '../notifications/push-time';
import { AbsenceEmailService } from '../notifications/absence-email.service';
import { LearningScoreService } from '../progress/learning-score.service';
import { ProgressPeriod, validateProgressPeriod } from '../progress/school-progress-period';
import { SupabaseService } from '../supabase.service';

type AttendanceRequest = { user?: { sub?: string; role?: string; schoolId?: string } };
type AttendanceRow = { student_id: string; attendance_date: string; present: boolean; class_key: string };
type Entry = { studentId: string; present: boolean };
type Point = { x: number; y: number };
type LeaveRow = { id: string; student_id: string; leave_date: string; message: string; signature: Point[][]; created_at: string };
type LeavePhoto = { fileName: string; dataUrl: string };
const table = 'class_attendance';
const leaveTable = 'student_leave_requests';
const photoTable = 'student_leave_photos';
const classKey = (value: string) => value.trim().toLowerCase();
const schoolToday = () => localDate(Date.now(), 'Asia/Kolkata')!;
const mockLocks = new Map<string, Promise<void>>();

function validatePhoto(value: unknown): LeavePhoto | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Attach a JPEG, PNG or WebP photo up to 2 MB.');
  const { fileName, dataUrl } = value as Record<string, unknown>;
  if (typeof fileName !== 'string' || !fileName.trim() || fileName.length > 120 || /[\u0000-\u001f\u007f]/.test(fileName)
    || typeof dataUrl !== 'string' || dataUrl.length > 2_800_000) {
    throw new BadRequestException('Attach a JPEG, PNG or WebP photo up to 2 MB.');
  }
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new BadRequestException('Attach a JPEG, PNG or WebP photo up to 2 MB.');
  const bytes = Buffer.from(match[2], 'base64');
  const valid = match[1] === 'jpeg' ? bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    : match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!valid || bytes.length < 12 || bytes.length > 2 * 1024 * 1024 || bytes.toString('base64') !== match[2]) {
    throw new BadRequestException('The photo is invalid or too large. Attach a JPEG, PNG or WebP photo up to 2 MB.');
  }
  return { fileName: fileName.trim(), dataUrl };
}

async function withMockLock<T>(schoolId: string, scope: 'class' | 'student', key: string, date: string, action: () => Promise<T>): Promise<T> {
  const lockKey = JSON.stringify([schoolId, scope, key, date]);
  const previous = mockLocks.get(lockKey);
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  mockLocks.set(lockKey, current);
  if (previous) await previous;
  try { return await action(); }
  finally {
    release();
    if (mockLocks.get(lockKey) === current) mockLocks.delete(lockKey);
  }
}

function validateSignature(value: unknown): Point[][] {
  if (!Array.isArray(value) || !value.length || value.length > 100) throw new BadRequestException('Please draw a signature.');
  let count = 0;
  const strokes = value.map((stroke: unknown) => {
    if (!Array.isArray(stroke) || !stroke.length) throw new BadRequestException('Invalid signature.');
    return stroke.map((point: unknown) => {
      count++;
      if (!point || typeof point !== 'object') throw new BadRequestException('Invalid signature.');
      const { x, y } = point as Record<string, unknown>;
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
        throw new BadRequestException('Invalid signature.');
      }
      return { x, y };
    });
  });
  if (count < 2 || count > 2000 || !strokes.some((stroke) => stroke.some((point) => point.x !== stroke[0].x || point.y !== stroke[0].y))) {
    throw new BadRequestException('Please draw a signature with fewer strokes.');
  }
  return strokes;
}

@Controller()
@UseGuards(AuthGuard)
export class AttendanceController {
  private readonly logger = new Logger(AttendanceController.name);

  constructor(
    private readonly db: SupabaseService,
    private readonly auth: StudentAuthService,
    private readonly learning: LearningScoreService,
    private readonly absenceEmails: AbsenceEmailService,
  ) {}

  private async teacher(req: AttendanceRequest, requested?: string) {
    const user = req.user;
    if (user?.role !== 'teacher' || !user.sub || !user.schoolId) throw new ForbiddenException('Teacher access required.');
    const classes = await this.auth.resolveTeacherGrades(user.sub);
    const className = requested === undefined ? classes[0] : classes.find((name) => classKey(name) === classKey(requested));
    if (requested !== undefined && !className) throw new ForbiddenException('Attendance is only available for your assigned classes.');
    const period = await this.learning.getSchoolProgressPeriod(user.schoolId);
    return { teacherId: user.sub, schoolId: user.schoolId, classes, className: className || null, period };
  }

  private validateDate(date: unknown, period: ProgressPeriod | null, today: string) {
    if (!period) throw new BadRequestException('Ask your school admin to set the Progress Graph dates first.');
    const { startDate } = validateProgressPeriod({ startDate: date, endDate: date });
    if (startDate < period.startDate || startDate > period.endDate || startDate > today) {
      throw new BadRequestException('Select a date within the school progress period that is not in the future.');
    }
    return startDate;
  }

  private fail(error: { message?: string }) {
    this.logger.error(error.message || 'Attendance storage error');
    throw new ServiceUnavailableException('Attendance is unavailable right now. Please try again or contact your school.');
  }

  private async readRows(apply: (query: ReturnType<SupabaseService['client']['from']>) => unknown): Promise<AttendanceRow[]> {
    const rows: AttendanceRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const query = this.db.client.from(table).select('student_id,attendance_date,present,class_key');
      apply(query);
      const { data, error } = await query.order('attendance_date', { ascending: false }).order('student_id').order('class_key').range(offset, offset + 499);
      if (error) this.fail(error);
      const page: AttendanceRow[] = data || [];
      rows.push(...page);
      if (page.length < 500) return rows;
    }
  }

  private async readLeaves(apply: (query: ReturnType<SupabaseService['client']['from']>) => unknown): Promise<LeaveRow[]> {
    const rows: LeaveRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const query = this.db.client.from(leaveTable).select('id,student_id,leave_date,message,signature,created_at');
      apply(query);
      const { data, error } = await query.order('leave_date').order('id').range(offset, offset + 499);
      if (error) this.fail(error);
      const page: LeaveRow[] = data || [];
      rows.push(...page);
      if (page.length < 500) return rows;
    }
  }

  private async roster(schoolId: string, className: string) {
    const students = await this.auth.listSchoolProgressStudents(schoolId);
    return students.filter((student) => classKey(student.className) === classKey(className));
  }

  private async photoIds(schoolId: string, leaves: LeaveRow[]) {
    const ids = new Set<string>();
    for (let offset = 0; offset < leaves.length; offset += 100) {
      const result = await this.db.client.from(photoTable).select('leave_id')
        .eq('school_id', schoolId).in('leave_id', leaves.slice(offset, offset + 100).map((leave) => leave.id));
      if (result.error) this.fail(result.error);
      for (const row of result.data || []) ids.add(row.leave_id);
    }
    return ids;
  }

  private async readPhoto(leaveId: string, schoolId: string, allowed: (query: ReturnType<SupabaseService['client']['from']>) => unknown) {
    const query = this.db.client.from(leaveTable).select('id').eq('id', leaveId).eq('school_id', schoolId);
    allowed(query);
    const leave = await query.limit(1);
    if (leave.error) this.fail(leave.error);
    if (!leave.data?.length) throw new NotFoundException('This request photo is not available.');
    const result = await this.db.client.from(photoTable).select('file_name,data_url')
      .eq('leave_id', leaveId).eq('school_id', schoolId).limit(1);
    if (result.error) this.fail(result.error);
    if (!result.data?.[0]) throw new NotFoundException('This request has no photo.');
    return { success: true, photo: { fileName: result.data[0].file_name, dataUrl: result.data[0].data_url } };
  }

  @Get('teacher/attendance/leave/:leaveId/photo')
  @Header('Cache-Control', 'private, no-store')
  async teacherPhoto(@Req() req: AttendanceRequest, @Param('leaveId') leaveId: string) {
    const ctx = await this.teacher(req);
    return this.readPhoto(leaveId, ctx.schoolId, (q) => q.in('class_key', ctx.classes.map(classKey)));
  }

  @Get('progress/leave/:leaveId/photo')
  @Header('Cache-Control', 'private, no-store')
  async studentPhoto(@Req() req: AttendanceRequest, @Param('leaveId') leaveId: string) {
    const id = requireStudentIdentity(req);
    const profile = await this.auth.resolveStudentProfile(id);
    if (!profile.schoolId) throw new ForbiddenException('Your student account is not linked to a school.');
    return this.readPhoto(leaveId, profile.schoolId, (q) => q.eq('student_id', id));
  }

  @Get('teacher/attendance')
  async register(@Req() req: AttendanceRequest, @Query('className') className?: string, @Query('date') requestedDate?: string) {
    const ctx = await this.teacher(req, className);
    const today = schoolToday();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const latest = ctx.period && ctx.period.endDate < today ? ctx.period.endDate : today;
    const date = requestedDate !== undefined ? this.validateDate(requestedDate, ctx.period, today)
      : ctx.period && latest >= ctx.period.startDate ? latest : null;
    const base = { success: true, classes: ctx.classes, className: ctx.className, period: ctx.period, today, date };
    if (!ctx.className || !ctx.period) return { ...base, saved: false, leaveIds: [], students: [] };
    const key = classKey(ctx.className);
    const [roster, rows, leaves] = await Promise.all([
      this.roster(ctx.schoolId, ctx.className),
      date ? this.readRows((q) => q.eq('school_id', ctx.schoolId).eq('class_key', key).eq('attendance_date', date)) : Promise.resolve([]),
      this.readLeaves((q) => q.eq('school_id', ctx.schoolId).eq('class_key', key)
        .gte('leave_date', date && date < yesterday ? date : yesterday).lte('leave_date', ctx.period!.endDate)),
    ]);
    const photos = await this.photoIds(ctx.schoolId, leaves);
    const byId = new Map(rows.map((row) => [row.student_id, row.present]));
    const currentLeaves = leaves.filter((leave) => leave.leave_date === date);
    return {
      ...base, saved: rows.length > 0, leaveIds: currentLeaves.map((leave) => leave.id).sort(),
      students: roster.filter(({ id }) => date || leaves.some((leave) => leave.student_id === id)).map(({ id, name }) => ({
        id, name, present: byId.get(id) ?? !currentLeaves.some((leave) => leave.student_id === id),
        recorded: byId.has(id),
        leaveRequests: leaves.filter((leave) => leave.student_id === id && (leave.leave_date === date || leave.leave_date >= yesterday))
          .map(({ id: leaveId, leave_date, message, signature, created_at }) => ({
            id: leaveId, date: leave_date, message, signature, createdAt: created_at, hasPhoto: photos.has(leaveId),
          })),
      })),
    };
  }

  @Post('teacher/attendance')
  async save(@Req() req: AttendanceRequest, @Body() body: { className?: string; date?: string; saved?: boolean; entries?: Entry[]; leaveIds?: string[] }) {
    if (typeof body?.className !== 'string' || typeof body.saved !== 'boolean' || !Array.isArray(body.entries) || !body.entries.length) {
      throw new BadRequestException('Choose a class, date and at least one student.');
    }
    const ctx = await this.teacher(req, body.className);
    const date = this.validateDate(body.date, ctx.period, schoolToday());
    const key = classKey(ctx.className!);
    const roster = await this.roster(ctx.schoolId, ctx.className!);
    const allowed = new Set(roster.map((student) => student.id));
    const entries = new Map<string, boolean>();
    for (const entry of body.entries) {
      if (!entry || typeof entry.studentId !== 'string' || typeof entry.present !== 'boolean' || entries.has(entry.studentId)) {
        throw new BadRequestException('Each student must have one valid attendance mark.');
      }
      if (!allowed.has(entry.studentId)) throw new ForbiddenException('A student is not in this class roster.');
      entries.set(entry.studentId, entry.present);
    }
    const existing = await this.readRows((q) => q.eq('school_id', ctx.schoolId).eq('class_key', key).eq('attendance_date', date));
    if (body.saved !== (existing.length > 0) || (!body.saved && entries.size !== allowed.size)) {
      throw new ConflictException('The register or roster changed. Refresh before saving attendance.');
    }
    if (body.leaveIds !== undefined && (!Array.isArray(body.leaveIds) || body.leaveIds.some((id) => typeof id !== 'string'))) {
      throw new BadRequestException('Refresh the register before saving attendance.');
    }
    const now = new Date().toISOString();
    const rows = [...entries].map(([student_id, present]) => ({
      school_id: ctx.schoolId, class_key: key, attendance_date: date, student_id, present,
      updated_by: ctx.teacherId, updated_at: now,
    }));
    if (this.db.client.isMock) {
      await withMockLock(ctx.schoolId, 'class', key, date, async () => {
        const [current, marks] = await Promise.all([
          this.readLeaves((q) => q.eq('school_id', ctx.schoolId).eq('class_key', key).eq('leave_date', date)),
          this.readRows((q) => q.eq('school_id', ctx.schoolId).eq('class_key', key).eq('attendance_date', date)),
        ]);
        if (body.saved !== (marks.length > 0) || JSON.stringify(current.map((leave) => leave.id).sort()) !== JSON.stringify([...(body.leaveIds || [])].sort())) {
          throw new ConflictException('Attendance or leave requests changed. Refresh before saving.');
        }
        for (const row of rows) {
          const result = marks.some((mark) => mark.student_id === row.student_id)
            ? await this.db.client.from(table).update(row).eq('school_id', row.school_id).eq('class_key', key).eq('attendance_date', date).eq('student_id', row.student_id)
            : await this.db.client.from(table).insert([row]).select();
          if (result.error) this.fail(result.error);
        }
      });
    } else {
      const result = await this.db.client.rpc('save_class_attendance_with_leaves', {
        p_school_id: ctx.schoolId, p_class_key: key, p_date: date, p_teacher_id: ctx.teacherId,
        p_saved: body.saved, p_leave_ids: [...(body.leaveIds || [])].sort(), p_entries: [...entries].map(([studentId, present]) => ({ studentId, present })),
      });
      if (result.error?.code === 'P0001' || result.error?.code === '23505') throw new ConflictException('Attendance or leave requests changed. Refresh before saving.');
      if (result.error) this.fail(result.error);
    }
    this.absenceEmails.dispatch();
    return { success: true };
  }

  @Get('progress/leave')
  async studentLeaves(@Req() req: AttendanceRequest) {
    const id = requireStudentIdentity(req);
    const profile = await this.auth.resolveStudentProfile(id);
    if (!profile.schoolId || !profile.className) throw new ForbiddenException('Your student account is not linked to a school and class.');
    const period = await this.learning.getSchoolProgressPeriod(profile.schoolId);
    const rows = period ? await this.readLeaves((q) => q.eq('school_id', profile.schoolId).eq('student_id', id)
      .gte('leave_date', period.startDate).lte('leave_date', period.endDate)) : [];
    const notifications = await this.absenceEmails.notice(id, profile.schoolId);
    const photos = await this.photoIds(profile.schoolId, rows);
    return { success: true, period, today: schoolToday(), notifications, requests: rows.map(({ id: leaveId, leave_date, message, signature, created_at }) =>
      ({ id: leaveId, date: leave_date, message, signature, createdAt: created_at, hasPhoto: photos.has(leaveId) })) };
  }

  @Post('progress/leave')
  async submitLeave(@Req() req: AttendanceRequest, @Body() body: { date?: unknown; message?: unknown; signature?: unknown; photo?: unknown }) {
    const id = requireStudentIdentity(req);
    const profile = await this.auth.resolveStudentProfile(id);
    if (!profile.schoolId || !profile.className) throw new ForbiddenException('Your student account is not linked to a school and class.');
    const period = await this.learning.getSchoolProgressPeriod(profile.schoolId);
    if (!period) throw new BadRequestException('Ask your school admin to set the Progress Graph dates first.');
    const { startDate: date } = validateProgressPeriod({ startDate: body?.date, endDate: body?.date });
    if (date < period.startDate || date > period.endDate) throw new BadRequestException('Choose a date within the school period.');
    const photo = validatePhoto(body.photo);
    if ((body.message !== undefined && typeof body.message !== 'string')
      || (typeof body.message === 'string' && body.message.trim().length > 2000)
      || (!photo && (typeof body.message !== 'string' || !body.message.trim()))) {
      throw new BadRequestException('Write a request of up to 2000 characters or attach a photo.');
    }
    const message = (typeof body.message === 'string' ? body.message.trim() : '') || 'Handwritten leave request attached.';
    const signature = validateSignature(body.signature);
    const key = classKey(profile.className);
    if (this.db.client.isMock) {
      await withMockLock(profile.schoolId, 'student', id, date, () => withMockLock(profile.schoolId, 'class', key, date, async () => {
        const existing = await this.readLeaves((q) => q.eq('school_id', profile.schoolId).eq('student_id', id).eq('leave_date', date));
        if (existing.length) throw new ConflictException('A leave request already exists for this date.');
        const result = await this.db.client.from(leaveTable).insert([{
          school_id: profile.schoolId, class_key: key, student_id: id, leave_date: date,
          message, signature, created_at: new Date().toISOString(),
        }]).select();
        if (result.error) this.fail(result.error);
        const leaveId = result.data[0].id;
        const rollback = async () => {
          const removedPhoto = await this.db.client.from(photoTable).delete().eq('leave_id', leaveId);
          const removedLeave = await this.db.client.from(leaveTable).delete().eq('id', leaveId);
          if (removedPhoto.error || removedLeave.error) this.logger.error('Unable to roll back a failed mock photo leave request.');
        };
        if (photo) {
          const savedPhoto = await this.db.client.from(photoTable).insert([{
            leave_id: leaveId, school_id: profile.schoolId, file_name: photo.fileName, data_url: photo.dataUrl,
          }]).select();
          if (savedPhoto.error) {
            await rollback();
            this.fail(savedPhoto.error);
          }
        }
        const updated = await this.db.client.from(table).update({ present: false, updated_by: id, updated_at: new Date().toISOString() })
          .eq('school_id', profile.schoolId).eq('class_key', key).eq('attendance_date', date).eq('student_id', id);
        if (updated.error) {
          await rollback();
          this.fail(updated.error);
        }
      }));
    } else {
      const existing = await this.readLeaves((q) => q.eq('school_id', profile.schoolId).eq('student_id', id).eq('leave_date', date));
      if (existing.length) throw new ConflictException('A leave request already exists for this date.');
      const result = await this.db.client.rpc(photo ? 'submit_student_leave_with_photo' : 'submit_student_leave', {
        p_school_id: profile.schoolId, p_class_key: key, p_student_id: id, p_date: date,
        p_message: message, p_signature: signature,
        ...(photo ? { p_photo_name: photo.fileName, p_photo_data_url: photo.dataUrl } : {}),
      });
      if (result.error?.code === '23505') throw new ConflictException('A leave request already exists for this date.');
      if (result.error) this.fail(result.error);
    }
    this.absenceEmails.dispatch();
    return { success: true };
  }

  @Get('progress/attendance')
  async student(@Req() req: AttendanceRequest) {
    const id = requireStudentIdentity(req);
    const profile = await this.auth.resolveStudentProfile(id);
    if (!profile.schoolId) throw new ForbiddenException('Your student account is not linked to a school.');
    const period = await this.learning.getSchoolProgressPeriod(profile.schoolId);
    const today = schoolToday();
    const rows = period ? await this.readRows((q) => q.eq('school_id', profile.schoolId).eq('student_id', id)
      .gte('attendance_date', period.startDate).lte('attendance_date', period.endDate < today ? period.endDate : today)) : [];
    // A transfer can leave two marks on the same day. Prefer the student's current class.
    const days = new Map<string, boolean>();
    for (const row of rows) {
      if (!days.has(row.attendance_date) || row.class_key === classKey(profile.className || '')) days.set(row.attendance_date, row.present);
    }
    const records = [...days].sort(([a], [b]) => b.localeCompare(a)).map(([date, present]) => ({ date, present }));
    const present = records.filter((row) => row.present).length;
    return { success: true, period, recordedDays: records.length, presentDays: present, absentDays: records.length - present,
      percentage: records.length ? Math.round(1000 * present / records.length) / 10 : null, records };
  }
}
