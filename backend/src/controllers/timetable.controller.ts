import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Logger, Post, Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { requireStudentIdentity } from '../auth/student-identity';
import { StudentAuthService } from '../auth/student-auth.service';
import { localDate } from '../notifications/push-time';
import { LearningScoreService } from '../progress/learning-score.service';
import { ProgressPeriod } from '../progress/school-progress-period';
import { SupabaseService } from '../supabase.service';
import { TimetableSchedules, TimetableScope, timetableDate, timetableKey, timetableSlots, timetableWeek } from './timetable-rules';

type Request = { user?: { sub?: string; role?: string; schoolId?: string } };
type ScheduleRow = { schedules: TimetableSchedules; version: number };
type SaveBody = { className?: string; date?: string; scope?: string; slots?: unknown; version?: number; reset?: boolean };
const table = 'class_timetables';
const classKey = (name: string) => name.trim().toLowerCase();

@Controller()
@UseGuards(AuthGuard)
export class TimetableController {
  private readonly logger = new Logger(TimetableController.name);

  constructor(
    private readonly db: SupabaseService,
    private readonly auth: StudentAuthService,
    private readonly learning: LearningScoreService,
  ) {}

  private fail(error: { message?: string }) {
    this.logger.error(error.message || 'Timetable storage error');
    throw new ServiceUnavailableException('The timetable is unavailable right now. Please try again or contact your school.');
  }

  private async teacher(req: Request, requested?: string) {
    const user = req.user;
    if (user?.role !== 'teacher' || !user.sub || !user.schoolId) throw new ForbiddenException('Teacher access required.');
    const classes = await this.auth.resolveTeacherGrades(user.sub);
    const name = requested === undefined ? classes[0] : classes.find((item) => classKey(item) === classKey(requested));
    if (requested !== undefined && !name) throw new ForbiddenException('Timetables are only available for your assigned classes.');
    return { schoolId: user.schoolId, teacherId: user.sub, classes, className: name || null };
  }

  private async row(schoolId: string, name: string, period: ProgressPeriod): Promise<ScheduleRow | null> {
    const { data, error } = await this.db.client.from(table).select('schedules,version')
      .eq('school_id', schoolId).eq('class_key', classKey(name))
      .eq('period_start', period.startDate).eq('period_end', period.endDate).limit(1);
    if (error) this.fail(error);
    return data?.[0] || null;
  }

  private date(requested: string | undefined, period: ProgressPeriod) {
    if (requested !== undefined) return timetableDate(requested, period);
    const today = localDate(Date.now(), 'Asia/Kolkata')!;
    return today < period.startDate ? period.startDate : today > period.endDate ? period.endDate : today;
  }

  @Get('teacher/timetable')
  async teacherView(@Req() req: Request, @Query('className') className?: string, @Query('date') requestedDate?: string) {
    const ctx = await this.teacher(req, className);
    const period = await this.learning.getSchoolProgressPeriod(ctx.schoolId);
    if (!period || !ctx.className) return { success: true, classes: ctx.classes, className: ctx.className, period, date: null, days: [], subjects: [], version: 0 };
    const date = this.date(requestedDate, period);
    const [row, teachers] = await Promise.all([this.row(ctx.schoolId, ctx.className, period), this.auth.listClassTeachers(ctx.schoolId, ctx.className)]);
    const subjects = [...new Set(teachers.map((teacher) => teacher.subject.trim()).filter((subject) => subject && subject.toLowerCase() !== 'general'))];
    return { success: true, classes: ctx.classes, className: ctx.className, period, date, days: timetableWeek(row?.schedules || {}, date, period), subjects, version: row?.version || 0 };
  }

  @Get('progress/timetable')
  async studentView(@Req() req: Request, @Query('date') requestedDate?: string) {
    const id = requireStudentIdentity(req);
    const profile = await this.auth.resolveStudentProfile(id);
    if (!profile.schoolId || !profile.className) throw new ForbiddenException('Your student account is not linked to a school and class.');
    const period = await this.learning.getSchoolProgressPeriod(profile.schoolId);
    if (!period) return { success: true, className: profile.className, period: null, date: null, days: [] };
    const date = this.date(requestedDate, period);
    const row = await this.row(profile.schoolId, profile.className, period);
    return { success: true, className: profile.className, period, date, days: timetableWeek(row?.schedules || {}, date, period) };
  }

  @Post('teacher/timetable')
  async save(@Req() req: Request, @Body() body: SaveBody) {
    if (typeof body?.className !== 'string' || typeof body.date !== 'string' ||
        !['day', 'week', 'month', 'year'].includes(body.scope || '') ||
        !Number.isSafeInteger(body.version) || body.version! < 0 ||
        (body.reset !== undefined && typeof body.reset !== 'boolean')) {
      throw new BadRequestException('Choose a class, date and change duration, and refresh the timetable before saving.');
    }
    const ctx = await this.teacher(req, body.className);
    const period = await this.learning.getSchoolProgressPeriod(ctx.schoolId);
    if (!period) throw new BadRequestException('Ask your school admin to set the Progress Graph dates first.');
    const date = timetableDate(body.date, period);
    const scope = body.scope as TimetableScope;
    if (body.reset && scope === 'year') throw new BadRequestException('The yearly timetable cannot be reset. Save an empty day instead.');
    const slots = body.reset ? null : timetableSlots(body.slots);
    const previous = await this.row(ctx.schoolId, ctx.className!, period);
    if ((previous?.version || 0) !== body.version) throw new ConflictException('This timetable changed. Refresh before saving.');
    const schedules = { ...(previous?.schedules || {}) };
    const key = timetableKey(scope, date);
    if (slots) schedules[key] = slots;
    else delete schedules[key];
    const row = { school_id: ctx.schoolId, class_key: classKey(ctx.className!), period_start: period.startDate,
      period_end: period.endDate, schedules, version: body.version! + 1, updated_by: ctx.teacherId, updated_at: new Date().toISOString() };
    const result = previous
      ? await this.db.client.from(table).update(row).eq('school_id', row.school_id).eq('class_key', row.class_key)
        .eq('period_start', row.period_start).eq('period_end', row.period_end).eq('version', body.version).select()
      : await this.db.client.from(table).insert([row]).select();
    if (result.error?.code === '23505' || (!result.error && !result.data?.length)) throw new ConflictException('This timetable changed. Refresh before saving.');
    if (result.error) this.fail(result.error);
    return { success: true, version: row.version };
  }
}
