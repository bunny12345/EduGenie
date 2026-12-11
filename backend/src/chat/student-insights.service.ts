import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { StudentAuthService } from '../auth/student-auth.service';
import { AttendanceController } from '../controllers/attendance.controller';
import { CalendarController } from '../controllers/calendar.controller';
import { DashboardController } from '../controllers/dashboard.controller';
import { ReportCardsController } from '../controllers/report-cards.controller';
import { RewardsController } from '../controllers/rewards.controller';
import { TimetableController } from '../controllers/timetable.controller';
import { LlmService } from '../llm/llm.service';
import { normalizeSubjectKey } from '../orchard/orchard.constants';
import { OrchardService } from '../orchard/orchard.service';
import { LearningScoreService } from '../progress/learning-score.service';
import { latestCompletedTests, mergeTestAttempts, testPercentage } from '../progress/test-results.util';
import { LocalFeedService } from '../shared/local-feed.service';
import { SupabaseService } from '../supabase.service';
import { SupportController } from '../support/support.controller';

/** A Unit is coached when its latest teacher-graded homework is below this percentage. */
export const WEAK_UNIT_THRESHOLD = 75;
export const MASTERY_MIN_CORRECT = 4;
const MASTERY_WINDOW = 5;
const RECORD_TTL_MS = 90_000;

export type GradedUnit = {
  key: string; lessonId: string; title: string; subject: string; percent: number;
  homeworkId: string; homeworkTitle: string; gradedAt: number; feedback: string;
};
export type SamCoachState = {
  lessonId: string; lessonTitle: string; subject: string; homeworkId: string;
  correct: number; attempts: number; recent: boolean[]; mastered: boolean;
  masteredAt: string | null; updatedAt: string; lastConcept?: string;
};
export type StudentRecord = {
  text: string;
  units: GradedUnit[];
  weakUnits: GradedUnit[];
  weakSubjects: string[];
  strongSubjects: string[];
  coach: SamCoachState[];
};

const clean = (value: unknown, max = 160) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const time = (value: unknown) => { const t = Date.parse(String(value || '')); return Number.isFinite(t) ? t : 0; };
const norm = (value: unknown) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
const pct = (value: number) => `${Math.round(value)}%`;

/** Teacher homework grades are entered out of 100; accept "17/20" or "85%" defensively. */
export function homeworkGradePercent(grade: unknown): number | null {
  if (grade === null || grade === undefined || grade === '') return null;
  if (typeof grade === 'number') return Number.isFinite(grade) && grade >= 0 ? Math.min(grade, 100) : null;
  const text = String(grade).trim();
  const fraction = text.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fraction) return Number(fraction[2]) > 0 ? Math.min(100, Number(fraction[1]) / Number(fraction[2]) * 100) : null;
  const value = Number(text.replace(/%$/, ''));
  return Number.isFinite(value) && value >= 0 ? Math.min(value, 100) : null;
}

/** Latest graded homework per Unit, newest first. Homework with no linked Unit is keyed by subject. */
export function gradedUnitsFromHomework(rows: any[]): GradedUnit[] {
  const latest = new Map<string, GradedUnit>();
  for (const row of rows) {
    const percent = homeworkGradePercent(row?.grade);
    if (percent === null) continue;
    const meta = row?.tasks?.meta || {};
    const ids: string[] = Array.isArray(meta.lessonIds) ? meta.lessonIds.map((id: unknown) => String(id || '').trim()) : [];
    const titles: string[] = Array.isArray(meta.lessonTitles) ? meta.lessonTitles.map((title: unknown) => clean(title, 120)) : [];
    const subject = clean(row?.subject, 60) || 'General';
    const gradedAt = time(row?.updated_at) || time(row?.due_at) || time(row?.created_at);
    const count = Math.max(ids.length, titles.length, 1);
    for (let i = 0; i < count; i += 1) {
      const lessonId = ids[i] || '';
      const title = titles[i] || (lessonId ? '' : `${subject} homework`);
      const key = lessonId ? `id:${lessonId}` : titles[i] ? `title:${norm(subject)}:${norm(title)}` : `subject:${norm(subject)}`;
      const entry: GradedUnit = {
        key, lessonId, title: title || 'Unit', subject, percent, homeworkId: String(row?.id || ''),
        homeworkTitle: clean(row?.title, 120) || 'Homework', gradedAt, feedback: clean(row?.feedback, 280),
      };
      const previous = latest.get(key);
      if (!previous || gradedAt >= previous.gradedAt) latest.set(key, entry);
    }
  }
  return [...latest.values()].sort((a, b) => b.gradedAt - a.gradedAt);
}

/** Pure mastery update so it can be tested without a model. */
export function advanceCoachState(previous: SamCoachState | null, base: Omit<SamCoachState, 'correct' | 'attempts' | 'recent' | 'mastered' | 'masteredAt' | 'updatedAt'>,
  correct: boolean, concept?: string, now = new Date()): SamCoachState {
  const fresh = !previous || previous.homeworkId !== base.homeworkId;
  const prior = fresh ? null : previous;
  const recent = [...(prior?.recent || []), correct].slice(-MASTERY_WINDOW);
  const total = (prior?.correct || 0) + (correct ? 1 : 0);
  const mastered = !!prior?.mastered || (total >= MASTERY_MIN_CORRECT && recent.filter(Boolean).length >= MASTERY_MIN_CORRECT);
  return {
    ...base, correct: total, attempts: (prior?.attempts || 0) + 1, recent, mastered,
    masteredAt: prior?.masteredAt || (mastered ? now.toISOString() : null), updatedAt: now.toISOString(),
    ...(concept ? { lastConcept: clean(concept, 120) } : prior?.lastConcept ? { lastConcept: prior.lastConcept } : {}),
  };
}

export function readCoachState(metadata: unknown): SamCoachState | null {
  const state = metadata && typeof metadata === 'object' ? (metadata as any).samCoach : null;
  if (!state || typeof state !== 'object' || !state.lessonId) return null;
  return {
    lessonId: String(state.lessonId), lessonTitle: clean(state.lessonTitle, 120), subject: clean(state.subject, 60),
    homeworkId: String(state.homeworkId || ''), correct: Number(state.correct) || 0, attempts: Number(state.attempts) || 0,
    recent: Array.isArray(state.recent) ? state.recent.map(Boolean).slice(-MASTERY_WINDOW) : [],
    mastered: !!state.mastered, masteredAt: state.masteredAt ? String(state.masteredAt) : null,
    updatedAt: String(state.updatedAt || ''), ...(state.lastConcept ? { lastConcept: clean(state.lastConcept, 120) } : {}),
  };
}

/**
 * Builds a private, read-only study record for one student so Sam can analyse
 * strengths and weaknesses. Every source is the student's own data; peer marks,
 * names and teacher-only grading guidance are never included.
 */
@Injectable()
export class StudentInsightsService {
  private readonly logger = new Logger(StudentInsightsService.name);
  private static readonly records = new Map<string, { expiresAt: number; value: Promise<StudentRecord> }>();
  private static readonly coachCache = new Map<string, SamCoachState>();

  constructor(
    private readonly db: SupabaseService,
    private readonly auth: StudentAuthService,
    private readonly feed: LocalFeedService,
    private readonly learning: LearningScoreService,
    private readonly orchard: OrchardService,
    private readonly llm: LlmService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  invalidate(studentId: string) {
    StudentInsightsService.records.delete(studentId);
  }

  studentRecord(studentId: string): Promise<StudentRecord> {
    const now = Date.now();
    const cached = StudentInsightsService.records.get(studentId);
    if (cached && cached.expiresAt > now) return cached.value;
    const value = this.buildRecord(studentId);
    StudentInsightsService.records.set(studentId, { expiresAt: now + RECORD_TTL_MS, value });
    value.catch(() => StudentInsightsService.records.delete(studentId));
    if (StudentInsightsService.records.size > 500) {
      for (const [key, entry] of StudentInsightsService.records) if (entry.expiresAt <= now) StudentInsightsService.records.delete(key);
    }
    return value;
  }

  /** Resolves within `ms`; a slow or failed read yields null so Sam still answers. */
  async studentRecordWithin(studentId: string, ms: number): Promise<StudentRecord | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.studentRecord(studentId),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
      ]);
    } catch (error) {
      this.logger.warn(`Student record unavailable: ${(error as Error)?.message || error}`);
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Controllers live in AppModule; reuse their student-scoped read handlers.
  private controller<T>(name: string, type: any): T | null {
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(type, { strict: false }) as T;
    } catch {
      this.logger.debug(`${name} is not available to Sam insights.`);
      return null;
    }
  }

  private async studentRows(table: string, columns: string, studentId: string): Promise<any[]> {
    const rows: any[] = [];
    for (let offset = 0; offset < 5000; offset += 500) {
      const { data, error } = await this.db.client.from(table).select(columns).eq('student_id', studentId)
        .order('id').range(offset, offset + 499);
      if (error) throw new Error(`Unable to read ${table}: ${error.message}`);
      const page: any[] = data || [];
      rows.push(...page);
      if (page.length < 500) break;
    }
    return rows;
  }

  async coachStates(studentId: string): Promise<SamCoachState[]> {
    const states = new Map<string, SamCoachState>();
    const keep = (state: SamCoachState | null) => {
      if (!state) return;
      const previous = states.get(state.lessonId);
      if (!previous || time(state.updatedAt) >= time(previous.updatedAt)) states.set(state.lessonId, state);
    };
    const res: any = await this.db.client.from('messages').select('conversation_id,message_metadata,created_at')
      .eq('student_id', studentId).eq('role', 'ai').order('created_at', { ascending: false }).limit(400);
    for (const row of (Array.isArray(res?.data) ? res.data : [])) keep(readCoachState(row?.message_metadata));
    for (const [key, state] of StudentInsightsService.coachCache) if (key.startsWith(`${studentId}|`)) keep(state);
    return [...states.values()];
  }

  coachStateFor(studentId: string, lessonId: string, rows: any[]): SamCoachState | null {
    let found: SamCoachState | null = null;
    for (const row of rows) {
      if (row?.role !== 'ai') continue;
      const state = readCoachState(row?.message_metadata);
      if (state?.lessonId === lessonId && (!found || time(state.updatedAt) > time(found.updatedAt))) found = state;
    }
    const local = StudentInsightsService.coachCache.get(`${studentId}|${lessonId}`) || null;
    return local && (!found || time(local.updatedAt) >= time(found.updatedAt)) ? local : found;
  }

  rememberCoachState(studentId: string, state: SamCoachState) {
    StudentInsightsService.coachCache.set(`${studentId}|${state.lessonId}`, state);
    if (StudentInsightsService.coachCache.size > 5000) {
      const oldest = StudentInsightsService.coachCache.keys().next().value;
      if (oldest) StudentInsightsService.coachCache.delete(oldest);
    }
    this.invalidate(studentId);
  }

  /** Judges whether the student's latest message correctly answered Sam's previous check question. */
  async evaluateCheckAnswer(params: { question: string; answer: string; reply: string; unit: string; subject: string }) {
    const question = clean(params.question, 1200);
    const answer = clean(params.answer, 800);
    if (!question.includes('?') || !answer) return null;
    try {
      const raw = String(await this.llm.query([
        { role: 'system', content: 'You grade a school tutoring exchange. Decide if the STUDENT message is an attempt to answer the TUTOR check question, ' +
          'and whether it is correct according to the tutor follow-up reply. Partial answers with the key idea count as correct; guesses, "I don\'t know", ' +
          'requests for help or unrelated questions are not answers. Return JSON only: {"answeredCheck":boolean,"correct":boolean,"concept":"short concept name"}.' },
        { role: 'user', content: `UNIT: ${clean(params.unit, 120)} (${clean(params.subject, 60)})\nTUTOR QUESTION: ${question}\nSTUDENT: ${answer}\nTUTOR FOLLOW-UP: ${clean(params.reply, 1200)}` },
      ], { responseFormat: 'json', maxOutputTokens: 120 }) || '');
      const parsed = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
      if (!parsed?.answeredCheck) return null;
      return { correct: parsed.correct === true, concept: clean(parsed.concept, 120) };
    } catch (error) {
      this.logger.debug(`Check-answer evaluation skipped: ${(error as Error)?.message || error}`);
      return null;
    }
  }

  private async buildRecord(studentId: string): Promise<StudentRecord> {
    const profile = await this.auth.resolveStudentProfile(studentId);
    const className = clean(profile?.className, 60);
    const schoolId = String(profile?.schoolId || '').trim();
    const req = { user: { sub: studentId, role: 'student' }, studentId, actorId: studentId, actorRole: 'student' };
    const unavailable: string[] = [];
    const settle = async <T>(label: string, read: () => Promise<T> | T | null): Promise<T | null> => {
      try {
        return await read();
      } catch (error) {
        unavailable.push(label);
        this.logger.debug(`Sam insights could not read ${label}: ${(error as Error)?.message || error}`);
        return null;
      }
    };

    const dashboardCtrl = this.controller<any>('Dashboard', DashboardController);
    const reportCtrl = this.controller<any>('Report cards', ReportCardsController);
    const rewardsCtrl = this.controller<any>('Rewards', RewardsController);
    const attendanceCtrl = this.controller<any>('Attendance', AttendanceController);
    const timetableCtrl = this.controller<any>('Timetable', TimetableController);
    const calendarCtrl = this.controller<any>('Calendar', CalendarController);
    const supportCtrl = this.controller<any>('Support', SupportController);

    const [homeworkDb, homeworkAttempts, tests, testAttempts, learning, orchard, dashboard, reports, rewards,
      attendance, leaves, timetable, calendar, support, coach] = await Promise.all([
      settle('homework', () => this.studentRows('homework', '*', studentId)),
      settle('homework submissions', () => this.studentRows('homework_attempts', 'id,homework_id,created_at', studentId)),
      settle('mock tests', () => this.learning.listAssignedTests(schoolId, className)),
      settle('mock-test attempts', () => this.studentRows('test_attempts', 'id,test_id,score,max_score,created_at,submitted_at,finished_at', studentId)),
      settle('progress', () => this.learning.getLearningScore(studentId)),
      settle('Orchard', () => this.orchard.getOrchard(studentId)),
      settle('dashboard', () => dashboardCtrl?.getDashboard(req, studentId) ?? null),
      settle('report cards', () => reportCtrl && className
        ? reportCtrl.cardsForStudent(studentId, { className, schoolId }, { withLeaderboard: true }) : null),
      settle('rewards', () => rewardsCtrl?.getRewards(req, studentId) ?? null),
      settle('attendance', () => attendanceCtrl?.student(req) ?? null),
      settle('leave requests', () => attendanceCtrl?.studentLeaves(req) ?? null),
      settle('timetable', () => timetableCtrl?.studentView(req) ?? null),
      settle('calendar', () => calendarCtrl?.list(req, studentId) ?? null),
      settle('support requests', () => supportCtrl?.list(req) ?? null),
      settle('Sam coaching history', () => this.coachStates(studentId)),
    ]);

    const now = Date.now();
    const lines: string[] = [];
    const push = (title: string, body: string[]) => { if (body.length) lines.push(`${title}:`, ...body.map((line) => `- ${line}`)); };

    push('Profile', [
      `Class ${className || 'not set'}${dashboard?.schoolName ? ` at ${clean(dashboard.schoolName, 80)}` : ''}.`,
      ...(Array.isArray(dashboard?.classTeachers) && dashboard.classTeachers.length
        ? [`Teachers: ${dashboard.classTeachers.slice(0, 10).map((t: any) => `${clean(t.subject, 40) || 'Class'} — ${clean(t.name, 60)}`).join('; ')}.`] : []),
    ]);

    // Homework: teacher grades and student-visible feedback only (never grading guidance).
    const homeworkById = new Map<string, any>();
    for (const row of this.feed.listHomeworkForStudent(studentId) || []) if (row?.id) homeworkById.set(String(row.id), row);
    for (const row of homeworkDb || []) if (row?.id) homeworkById.set(String(row.id), row);
    const visibleHomework = [...homeworkById.values()].filter((row) => !(time(row?.start_at || row?.tasks?.meta?.startAt) > now)
      && (!row?.class_name || norm(row.class_name) === norm(className)) && (!row?.school_id || !schoolId || row.school_id === schoolId));
    const submittedIds = new Set((homeworkAttempts || []).map((row: any) => String(row?.homework_id || '')));
    const units = gradedUnitsFromHomework(visibleHomework);
    const weakUnits = units.filter((unit) => unit.percent < WEAK_UNIT_THRESHOLD).sort((a, b) => a.percent - b.percent);
    const graded = visibleHomework.filter((row) => homeworkGradePercent(row?.grade) !== null)
      .sort((a, b) => (time(b.updated_at) || time(b.due_at)) - (time(a.updated_at) || time(a.due_at)));
    const pending = visibleHomework.filter((row) => !submittedIds.has(String(row.id)) && !row.submitted_at
      && !/^(submitted|resubmitted|graded|completed)$/.test(norm(row.status)) && !(now - time(row.due_at) > 4 * 86_400_000));
    const unitLabel = (row: any) => {
      const titles = Array.isArray(row?.tasks?.meta?.lessonTitles) ? row.tasks.meta.lessonTitles.map((t: unknown) => clean(t, 80)).filter(Boolean) : [];
      return titles.length ? ` (Unit: ${titles.join(', ')})` : '';
    };
    if (homeworkDb) {
      push('Homework graded by teachers (latest first, marks out of 100)', graded.slice(0, 12).map((row) =>
        `${clean(row.subject, 40) || 'General'}: ${clean(row.title, 100) || 'Homework'}${unitLabel(row)} — ${pct(homeworkGradePercent(row.grade)!)}` +
        `${row.feedback ? `; teacher feedback: "${clean(row.feedback, 240)}"` : ''}`));
      push('Homework still to submit', pending.slice(0, 8).map((row) =>
        `${clean(row.subject, 40) || 'General'}: ${clean(row.title, 100) || 'Homework'}${unitLabel(row)}${row.due_at ? ` — due ${String(row.due_at).slice(0, 10)}` : ''}`));
      if (!graded.length && !pending.length) lines.push('Homework: no graded or pending homework yet.');
    }
    push(`Weak Units from teacher-graded homework (below ${WEAK_UNIT_THRESHOLD}%)`, weakUnits.slice(0, 8).map((unit) =>
      `${unit.subject} → ${unit.title}: ${pct(unit.percent)} in "${unit.homeworkTitle}"`));

    // Mock tests: the student's own completed scores.
    const subjectScores = new Map<string, number[]>();
    const addScore = (subject: unknown, value: number) => {
      const key = clean(subject, 60);
      if (!key || !Number.isFinite(value)) return;
      subjectScores.set(key, [...(subjectScores.get(key) || []), value]);
    };
    for (const unit of units) addScore(unit.subject, unit.percent);
    if (tests) {
      const merged = mergeTestAttempts(testAttempts || [], this.feed.listAttemptsForStudent(studentId));
      const completed = new Map(latestCompletedTests(merged, now).map((row: any) => [row.test_id, row]));
      const done = tests.filter((test: any) => completed.has(test.id))
        .sort((a: any, b: any) => time(completed.get(b.id)?.finished_at || completed.get(b.id)?.created_at)
          - time(completed.get(a.id)?.finished_at || completed.get(a.id)?.created_at));
      const open = tests.filter((test: any) => !completed.has(test.id) && !(time(test.end_at) <= now));
      for (const test of done) addScore(test.subject, testPercentage(completed.get(test.id)!));
      push('Mock tests completed (own score)', done.slice(0, 10).map((test: any) =>
        `${clean(test.subject, 40) || 'General'}: ${clean(test.title, 100) || 'Mock test'} — ${pct(testPercentage(completed.get(test.id)!))}`));
      push('Mock tests pending', open.slice(0, 5).map((test: any) =>
        `${clean(test.subject, 40) || 'General'}: ${clean(test.title, 100) || 'Mock test'}${time(test.start_at) > now ? ` — opens ${String(test.start_at).slice(0, 10)}` : ' — open now'}`));
    }

    // Report cards and the student's own leaderboard position (no peer details).
    const cards: any[] = Array.isArray(reports?.reportCards) ? reports.reportCards : [];
    push('Report cards (released exams, own marks)', cards.slice(0, 4).map((card) => {
      for (const s of card.subjects || []) addScore(s.subject, Number(s.percentage));
      return `${clean(card.examName, 80)}: overall ${pct(Number(card.percentage) || 0)} (${clean(card.grade, 10)}) — ` +
        (card.subjects || []).map((s: any) => `${clean(s.subject, 40)} ${s.marks}/${s.maxMarks ?? card.maxMarks ?? 100}${s.remarks ? ` ("${clean(s.remarks, 80)}")` : ''}`).join(', ');
    }));
    const board = reports?.leaderboard;
    if (board && Number.isFinite(Number(board.ownRank))) {
      lines.push(`Class leaderboard (${clean(board.examName, 80)}): rank ${board.ownRank} of ${board.classSize} with ${pct(Number(board.ownPercentage) || 0)}. Never reveal other students' names or marks.`);
    }

    // Progress page.
    if (learning?.hasData) {
      const subjects = (learning.subjects || []).filter((s: any) => s.status !== 'not-started');
      push('Progress page (Learning Power)', [
        `Score ${learning.score}/${learning.maxScore} (${clean(learning.grade?.label || learning.grade, 30)})${Number.isFinite(learning.momentumDelta) ? `, momentum ${learning.momentumDelta >= 0 ? '+' : ''}${learning.momentumDelta}` : ''}.`,
        ...(subjects.length ? [`Subjects: ${subjects.map((s: any) => `${clean(s.name, 40)} ${s.score}% (${clean(s.statusLabel || s.status, 30)})`).join(', ')}.`] : []),
        ...(learning.strengths?.length ? [`Strong habits: ${learning.strengths.map((d: any) => clean(d.label || d.key, 40)).join(', ')}.`] : []),
        ...(learning.focusAreas?.length ? [`Habits to improve: ${learning.focusAreas.map((d: any) => clean(d.label || d.key, 40)).join(', ')}.`] : []),
        ...(learning.alert?.message ? [`Alert: ${clean(learning.alert.message, 200)}`] : []),
      ]);
    } else if (learning) lines.push('Progress page: not enough activity for a learning trend yet.');

    // Orchard.
    if (orchard?.trees?.length) {
      push('My Orchard', [
        `Overall ${orchard.overallProgress ?? 0}%; water ${orchard.profile?.waterDrops ?? 0}, sunshine ${orchard.profile?.sunshine ?? 0}, gems ${orchard.profile?.gems ?? 0}.`,
        ...orchard.trees.slice(0, 10).map((tree: any) => `${clean(tree.subject, 40)}: ${clean(tree.stageLabel, 30)}, ${tree.completedChapters ?? 0}/${tree.totalChapters ?? 0} Units completed, ` +
          `${tree.masteredChapters ?? 0} mastered, health ${clean(tree.health, 20)}${tree.dueReviewCount ? `, ${tree.dueReviewCount} reviews due` : ''}` +
          `${Number.isFinite(tree.daysSinceLast) ? `, last studied ${tree.daysSinceLast} days ago` : ''}`),
      ]);
    }

    // Sam coaching history from AI Tutor.
    if (coach?.length) {
      push('Sam AI Tutor coaching', coach.slice(0, 10).map((state) =>
        `${state.subject} → ${state.lessonTitle}: ${state.mastered ? `mastered with Sam on ${String(state.masteredAt || '').slice(0, 10)}` : `practising (${state.correct} correct of ${state.attempts} checks)`}`));
    }

    // Engagement and school services.
    const engagement: string[] = [];
    if (dashboard?.streak) engagement.push(`Learning streak ${dashboard.streak.days} days (longest ${dashboard.streak.longest})${dashboard.streak.activeToday ? ', active today' : dashboard.streak.atRisk ? ', at risk today' : ''}.`);
    if (rewards) engagement.push(`Rewards: ${rewards.coins ?? 0} coins${rewards.badges?.length ? `; badges ${rewards.badges.slice(0, 6).map((b: unknown) => clean(b, 40)).join(', ')}` : ''}.`);
    push('Streak and rewards', engagement);

    const services: string[] = [];
    if (attendance?.recordedDays) services.push(`Attendance: ${attendance.presentDays}/${attendance.recordedDays} days present (${attendance.percentage}%), ${attendance.absentDays} absent.`);
    else if (attendance) services.push('Attendance: no days recorded yet this term.');
    const leaveRows: any[] = Array.isArray(leaves?.requests) ? leaves.requests : [];
    if (leaves) services.push(leaveRows.length ? `Leave requests: ${leaveRows.slice(0, 4).map((r) => `${r.date}${r.message ? ` ("${clean(r.message, 60)}")` : ''}`).join('; ')}.` : 'Leave requests: none this term.');
    const today = (timetable?.days || []).find((day: any) => day.date === timetable?.date) || null;
    if (timetable?.days) services.push(today?.slots?.length
      ? `Class schedule for ${today.date}: ${today.slots.map((slot: any) => `${slot.start}-${slot.end} ${clean(slot.subject, 40)}`).join(', ')}.`
      : 'Class schedule: no periods set for today.');
    const events: any[] = (calendar?.events || []).filter((event: any) => time(event.starts_at || event.startsAt) >= now - 86_400_000)
      .sort((a: any, b: any) => time(a.starts_at || a.startsAt) - time(b.starts_at || b.startsAt));
    if (events.length) services.push(`Upcoming calendar: ${events.slice(0, 5).map((e: any) => `${clean(e.title, 60)} on ${String(e.starts_at || e.startsAt).slice(0, 10)}`).join('; ')}.`);
    const tickets: any[] = Array.isArray(support?.tickets) ? support.tickets : [];
    if (support) services.push(tickets.length ? `Technical queries: ${tickets.slice(0, 4).map((t) => `"${clean(t.subject, 60)}" (${clean(t.status, 20)})`).join('; ')}.` : 'Technical queries: none open.');
    services.push('Student Info, Fee, Transport, Medical Info and My Room services are not set up in AcademiX yet.');
    push('School services', services);

    const announcements: any[] = Array.isArray(dashboard?.announcements) ? dashboard.announcements : [];
    push('Recent announcements', announcements.slice(0, 4).map((a) => `${clean(a.title, 80)}: ${clean(a.message, 160)}`));
    if (unavailable.length) lines.push(`Unavailable right now (do not guess these): ${[...new Set(unavailable)].join(', ')}.`);

    const averages = [...subjectScores].map(([subject, values]) => ({ subject, avg: values.reduce((a, b) => a + b, 0) / values.length }))
      .sort((a, b) => a.avg - b.avg);
    const weakSubjects = averages.filter((row) => row.avg < 60).map((row) => row.subject);
    const strongSubjects = [...averages].reverse().filter((row) => row.avg >= 80).map((row) => row.subject);
    if (averages.length) {
      lines.push(`Subject averages from homework, mock tests and report cards: ${averages.map((row) => `${row.subject} ${pct(row.avg)}`).join(', ')}.`);
    }

    const mastered = new Set((coach || []).filter((state) => state.mastered).map((state) => state.lessonId));
    return {
      text: lines.join('\n').slice(0, 9000),
      units,
      weakUnits: weakUnits.filter((unit) => !unit.lessonId || !mastered.has(unit.lessonId)
        || (coach || []).some((state) => state.lessonId === unit.lessonId && state.homeworkId !== unit.homeworkId)),
      weakSubjects,
      strongSubjects,
      coach: coach || [],
    };
  }
}

export function sameSubject(a: string, b: string) {
  return (normalizeSubjectKey(a) || norm(a)) === (normalizeSubjectKey(b) || norm(b));
}
