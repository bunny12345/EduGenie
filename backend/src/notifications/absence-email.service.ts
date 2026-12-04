import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { EmailService } from '../auth/email.service';
import { normalizeProfileFields, StudentAuthService } from '../auth/student-auth.service';
import { SupabaseService } from '../supabase.service';
import { localClock, localDate } from './push-time';

const ZONE = 'Asia/Kolkata';
const TABLE = 'student_absence_email_deliveries';
const normalizeClass = (value: string) => value.trim().toLowerCase();
type Scope = { school_id: string; student_id: string };
type Mark = Scope & { class_key: string; present: boolean };
type Leave = Scope & { class_key: string; created_at: string };
type Delivery = { id: string; status: 'sending' | 'sent' | 'failed'; attempts: number; retry_at: string };
const htmlEscape = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

@Injectable()
export class AbsenceEmailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AbsenceEmailService.name);
  private static readonly mockClaims = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private work: Promise<void> | null = null;
  private running = false;

  constructor(
    private readonly db: SupabaseService,
    private readonly auth: StudentAuthService,
    private readonly email: EmailService,
  ) {}

  private get enabled() {
    return this.email.isConfigured() && process.env.ABSENCE_EMAIL_SCHEDULER_DISABLED !== 'true';
  }

  onModuleInit() {
    if (!this.enabled) {
      this.logger.warn('Absence emails are disabled or SMTP is not configured. WhatsApp and SMS attendance delivery are not enabled.');
      return;
    }
    this.dispatch();
    this.timer = setInterval(() => this.dispatch(), 60_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.work;
  }

  dispatch() {
    if (this.work) return;
    this.work = this.tick()
      .catch(() => this.logger.error('Absence email scan failed. Check attendance storage and the absence-email migration.'))
      .finally(() => { this.work = null; });
  }

  private async registeredEmail(scope: Scope) {
    const contact = await this.auth.schoolAccountContact(scope.school_id, 'student', scope.student_id);
    if (!contact.email) return null;
    try { return normalizeProfileFields({ email: contact.email }).email || null; }
    catch (error) {
      if (error instanceof BadRequestException) return null;
      throw error;
    }
  }

  async notice(studentId: string, schoolId: string) {
    try {
      const email = await this.registeredEmail({ student_id: studentId, school_id: schoolId });
      return {
        email,
        enabled: this.enabled && !!email,
        status: !email ? 'no_email' : this.enabled ? 'ready' : 'not_configured',
        message: !email
          ? 'No valid email address is registered for absence alerts. Ask your school admin to update your email.'
          : !this.enabled
            ? 'Absence email delivery is not enabled on the server yet.'
            : 'If you request leave or your teacher marks you absent, an email will be sent to your registered address on that day. Future leave notices are sent at 9:00 AM India time; absences recorded today are notified shortly after saving. If a mark is incorrect, contact your teacher.',
        messagingNote: 'WhatsApp and SMS absence alerts are not enabled yet.',
      };
    } catch {
      this.logger.error('Unable to load registered absence email details.');
      return {
        email: null, enabled: false, status: 'unavailable',
        message: 'Your absence email details could not be loaded. Please try again or contact your school admin.',
        messagingNote: 'WhatsApp and SMS absence alerts are not enabled yet.',
      };
    }
  }

  private async rows<T>(table: string, columns: string, dateColumn: string, date: string): Promise<T[]> {
    const rows: T[] = [];
    for (let offset = 0; ; offset += 500) {
      const result = await this.db.client.from(table).select(columns).eq(dateColumn, date)
        .order('school_id').order('student_id').order('class_key').range(offset, offset + 499);
      if (result.error) throw new Error('Unable to read absence records.');
      const page: T[] = result.data || [];
      rows.push(...page);
      if (page.length < 500) return rows;
    }
  }

  private leaveDue(leave: Leave, now: number) {
    return localClock(now, ZONE)!.minutes >= 9 * 60 || localDate(leave.created_at, ZONE) === localDate(now, ZONE);
  }

  private async absent(scope: Scope, date: string, className: string) {
    const marks = await this.db.client.from('class_attendance').select('present')
      .eq('school_id', scope.school_id).eq('student_id', scope.student_id)
      .eq('class_key', normalizeClass(className)).eq('attendance_date', date).limit(1);
    if (marks.error) throw new Error('Unable to verify current attendance.');
    if (marks.data?.length) return marks.data[0].present === false;
    const leaves = await this.db.client.from('student_leave_requests').select('created_at')
      .eq('school_id', scope.school_id).eq('student_id', scope.student_id)
      .eq('class_key', normalizeClass(className)).eq('leave_date', date).limit(1);
    if (leaves.error) throw new Error('Unable to verify current leave requests.');
    return !!leaves.data?.[0] && this.leaveDue(leaves.data[0], Date.now());
  }

  private async claim(scope: Scope, date: string): Promise<Delivery | null> {
    const id = createHash('sha256').update(JSON.stringify([scope.school_id, scope.student_id, date])).digest('hex');
    if (this.db.client.isMock && AbsenceEmailService.mockClaims.has(id)) return null;
    if (this.db.client.isMock) AbsenceEmailService.mockClaims.add(id);
    try {
      const existing = await this.db.client.from(TABLE).select('*').eq('id', id).limit(1);
      if (existing.error) throw new Error('Unable to read absence delivery state.');
      const current: Delivery | undefined = existing.data?.[0];
      const now = new Date(Date.now()).toISOString();
      if (current && (current.status !== 'failed' || current.retry_at > now)) return null;
      const row = {
        id, ...scope, absence_date: date, status: 'sending', attempts: (current?.attempts || 0) + 1,
        attempted_at: now, retry_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        sent_at: null, last_error: null,
      };
      const result = current
        ? await this.db.client.from(TABLE).update(row).eq('id', id).eq('status', 'failed')
          .eq('attempts', current.attempts).lte('retry_at', now).select()
        : await this.db.client.from(TABLE).insert([row]).select();
      if (result.error?.code === '23505') return null;
      if (result.error) throw new Error('Unable to claim absence delivery.');
      if (!current && result.data?.length !== 1) throw new Error('Absence delivery claim was not saved.');
      return result.data?.[0] || null;
    } finally {
      if (this.db.client.isMock) AbsenceEmailService.mockClaims.delete(id);
    }
  }

  private async deliver(scope: Scope, date: string) {
    const profile = await this.auth.resolveStudentProfile(scope.student_id);
    if (profile.schoolId !== scope.school_id || !profile.className || !(await this.absent(scope, date, profile.className))) return;
    const delivery = await this.claim(scope, date);
    if (!delivery) return;
    let accepted = false;
    try {
      const email = await this.registeredEmail(scope);
      if (!email) throw new Error('No valid registered email.');
      const school = await this.db.client.from('schools').select('school_name').eq('id', scope.school_id).limit(1);
      if (school.error) throw new Error('Unable to load the school name.');
      const schoolName = school.data?.[0]?.school_name
        || this.auth.listLocalSchools().find((item) => item.id === scope.school_id)?.schoolName;
      if (!schoolName) throw new Error('School name is unavailable.');
      if (localDate(Date.now(), ZONE) !== date || !(await this.absent(scope, date, profile.className))) {
        const cancelled = await this.db.client.from(TABLE).delete().eq('id', delivery.id).eq('status', 'sending');
        if (cancelled.error) throw new Error('Unable to release a cancelled absence notice.');
        return;
      }
      const label = new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', {
        day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
      });
      const text = `Hello ${profile.name || 'Student'},\n\nThis is an attendance notice from ${schoolName}.\n\n`
        + `${profile.name || 'The student'} (Class: ${profile.className}) is recorded as absent today, ${label}.\n\n`
        + 'This notice is sent for a recorded absence or leave request. If this is incorrect, please contact your teacher so the attendance record can be checked.\n\n'
        + `Kind regards,\n${schoolName}\nSent via AcademiX`;
      const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;border:1px solid #ded8ef;border-radius:16px">`
        + `<h2 style="color:#6046b5">${htmlEscape(schoolName)}</h2><h3>Absence notice</h3>`
        + text.split('\n\n').map((paragraph) => `<p style="line-height:1.6;white-space:pre-line">${htmlEscape(paragraph)}</p>`).join('') + '</div>';
      const result = await this.email.sendMail(email, `${schoolName} - Absence notice for ${label}`, html, text);
      if (!result.ok) throw new Error('Email provider did not accept the notice.');
      accepted = true;
      const saved = await this.db.client.from(TABLE).update({
        status: 'sent', sent_at: new Date(Date.now()).toISOString(), last_error: null,
      }).eq('id', delivery.id).eq('status', 'sending').select('id');
      if (saved.error || saved.data?.length !== 1) throw new Error('Unable to confirm the accepted email.');
    } catch {
      if (accepted) {
        // Retrying an accepted email after a storage failure could duplicate it.
        this.logger.error(`Absence email ${delivery.id} was accepted but could not be confirmed. Verify delivery before resetting its sending state.`);
        return;
      }
      this.logger.error(`Absence email ${delivery.id} failed. No WhatsApp/SMS provider is enabled; retrying only within the absence day.`);
      const failed = await this.db.client.from(TABLE).update({ status: 'failed', last_error: 'email_delivery_failed' })
        .eq('id', delivery.id).eq('status', 'sending').select('id');
      if (failed.error || failed.data?.length !== 1) throw new Error('Unable to record absence email failure.');
    }
  }

  async tick() {
    if (this.running || !this.enabled) return;
    this.running = true;
    try {
      const now = Date.now();
      const date = localDate(now, ZONE)!;
      const [marks, leaves] = await Promise.all([
        this.rows<Mark>('class_attendance', 'school_id,student_id,class_key,present', 'attendance_date', date),
        this.rows<Leave>('student_leave_requests', 'school_id,student_id,class_key,created_at', 'leave_date', date),
      ]);
      const candidates = new Map<string, Scope>();
      for (const row of [...marks.filter((mark) => mark.present === false), ...leaves.filter((leave) => this.leaveDue(leave, now))]) {
        candidates.set(JSON.stringify([row.school_id, row.student_id]), { school_id: row.school_id, student_id: row.student_id });
      }
      for (const scope of candidates.values()) {
        if (localDate(Date.now(), ZONE) !== date) break;
        try { await this.deliver(scope, date); }
        catch { this.logger.error('Unable to process an absence email. Check delivery storage and student/school records.'); }
      }
    } finally { this.running = false; }
  }
}
