import { BadRequestException, ForbiddenException, Injectable, Logger, OnModuleInit, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { randomBytes, randomUUID, createHash, randomInt } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { SupabaseService } from '../supabase.service';
import { EmailService } from './email.service';
import * as fs from 'fs';
import * as path from 'path';
import { jwtSecret } from './jwt-secret';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { normalizeSchoolSyllabus } from './school-syllabus';

type ProfileFields = { phone?: string; email?: string; gender?: string; dateOfBirth?: string };
type StoredProfileFields = {
  phone?: string | null; email?: string | null; gender?: string | null; date_of_birth?: string | null;
};
type StudentProfileRow = StoredProfileFields & { student_id: string; school_id: string; login_id?: string };

const normalizeLoginId = (value: string) => String(value || '').trim().toLowerCase();
function subjectKey(value?: string) {
  const key = String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return ['math', 'maths', 'mathamatics'].includes(key) ? 'mathematics' : key;
}
const loginIdConflict = (role: 'teacher' | 'student') =>
  `This ${role} login ID is already in use. Choose a different login ID.`;
const teacherEmailConflict = 'This email is already in use by a teacher in this school. Enter a different email address.';

function storedProfile(row?: StoredProfileFields | null): ProfileFields {
  return { phone: row?.phone, email: row?.email, gender: row?.gender, dateOfBirth: row?.date_of_birth };
}

function mergeAccountProfile(...sources: Array<ProfileFields | null | undefined>): ProfileFields {
  const profile: ProfileFields = {};
  for (const key of ['phone', 'email', 'gender', 'dateOfBirth'] as const) {
    profile[key] = sources.map((source) => source?.[key]).find((value) => typeof value === 'string' && value.trim())?.trim();
  }
  return profile;
}

export function normalizeProfileFields(payload: ProfileFields) {
  const fields: ProfileFields = {};
  if (payload.phone !== undefined) {
    const phone = typeof payload.phone === 'string' ? parsePhoneNumberFromString(payload.phone) : undefined;
    if (!phone?.isValid() || !['MOBILE', 'FIXED_LINE_OR_MOBILE'].includes(phone.getType() || '')) {
      throw new BadRequestException('Enter a valid mobile number with its country code.');
    }
    fields.phone = phone.number;
  }
  if (payload.email !== undefined) {
    if (typeof payload.email !== 'string' || payload.email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(payload.email.trim())) {
      throw new BadRequestException('Enter a valid email address. Existing contact details cannot be cleared.');
    }
    fields.email = payload.email.trim().toLowerCase();
  }
  if (payload.gender !== undefined) {
    if (typeof payload.gender !== 'string' || !['', 'male', 'female', 'other'].includes(payload.gender)) {
      throw new BadRequestException('Select a valid gender.');
    }
    fields.gender = payload.gender;
  }
  if (payload.dateOfBirth !== undefined) {
    const dob = payload.dateOfBirth;
    const date = typeof dob === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dob) ? new Date(`${dob}T00:00:00Z`) : null;
    if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== dob || dob > new Date().toISOString().slice(0, 10)) {
      throw new BadRequestException('Enter a valid date of birth that is not in the future.');
    }
    fields.dateOfBirth = dob;
  }
  return fields;
}

export type PasswordResetAccount = {
  role: 'teacher' | 'student' | 'school';
  accountId: string;
  schoolId: string;
  loginId: string;
  phones: string[];
  emails: string[];
  credentials: Array<{ salt: string; hash: string }>;
};

function resetPhones(values: unknown[]) {
  const phones = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const phone = parsePhoneNumberFromString(value.trim(), value.trim().startsWith('+') ? undefined : 'IN');
    if (phone?.isValid()) phones.add(phone.number);
  }
  return Array.from(phones);
}

// Teacher rows may store a per-teacher alias (`name+<loginId>@domain` or
// `<loginId>@teachers.local`) to satisfy a per-school unique constraint. Only
// real, deliverable addresses count as registered recovery emails.
function resetEmails(values: unknown[], loginId: string) {
  const emails = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    let email = value.trim().toLowerCase();
    const alias = email.match(/^(.+)\+(.+)@([^@]+)$/);
    if (alias && alias[2] === loginId) email = `${alias[1]}@${alias[3]}`;
    if (email.endsWith('@teachers.local') || email.length > 254) continue;
    if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) emails.add(email);
  }
  return Array.from(emails);
}

export function passwordPolicyError(password: unknown) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128
    || !/[A-Za-z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9\s]/.test(password)) {
    return 'Password must be 8–128 characters and include at least one letter, one number and one special character.';
  }
  return '';
}

function profileColumns(fields: ProfileFields) {
  return {
    ...(fields.phone !== undefined ? { phone: fields.phone } : {}),
    ...(fields.email !== undefined ? { email: fields.email } : {}),
    ...(fields.gender !== undefined ? { gender: fields.gender || null } : {}),
    ...(fields.dateOfBirth !== undefined ? { date_of_birth: fields.dateOfBirth } : {})
  };
}

const ACCOUNTS_DIR = path.join(process.cwd(), 'local-data');
const STUDENT_ACCOUNTS_FILE = path.join(ACCOUNTS_DIR, 'student-accounts.json');
const TEACHER_ACCOUNTS_FILE = path.join(ACCOUNTS_DIR, 'teacher-accounts.json');

type StudentAccount = {
  studentId: string;
  loginId: string;
  passwordSalt: string;
  passwordHash: string;
  name?: string;
  className?: string;
  teacherId?: string;
  schoolId?: string;
  gender?: string;
  dateOfBirth?: string;
  phone?: string;
  email?: string;
};

type TeacherAccount = {
  teacherId: string;
  loginId: string;
  email: string;
  passwordSalt: string;
  passwordHash: string;
  name?: string;
  subject?: string;
  gender?: string;
  phone?: string;
  dateOfBirth?: string;
  schoolId: string;
  grades?: string[];
};

/**
 * Normalize a list of grade selections into canonical class names.
 * Accepts inputs like 5, "5", "Class 5", "5th", "grade 5" and keeps only
 * grades 5..12, returning e.g. ["Class 5", "Class 9"] sorted ascending.
 */
export function normalizeGrades(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : input == null ? [] : [input];
  const nums = new Set<number>();
  for (const item of raw) {
    const match = String(item ?? '').match(/\d+/);
    if (!match) continue;
    const n = Number(match[0]);
    if (Number.isInteger(n) && n >= 5 && n <= 12) nums.add(n);
  }
  return Array.from(nums)
    .sort((a, b) => a - b)
    .map((n) => `Class ${n}`);
}

type SchoolAccount = {
  schoolId: string;
  email: string;
  schoolName: string;
  branch: string;
  location: string;
  syllabus?: string;
  phone?: string;
  passwordSalt: string;
  passwordHash: string;
};

type InviteRecord = {
  token: string;
  role: 'teacher' | 'student';
  schoolId: string;
  createdBy: string;
  teacherId?: string;
  expiresAt: number;
  consumed: boolean;
  revoked?: boolean;
  revokedAt?: number;
  revokedBy?: string;
};

@Injectable()
export class StudentAuthService implements OnModuleInit {
  private static localAccounts = new Map<string, StudentAccount>();
  private static teacherAccounts = new Map<string, TeacherAccount>();
  private static schoolAccounts = new Map<string, SchoolAccount>();
  private static invites = new Map<string, InviteRecord>();
  // Pending school-registration OTPs, keyed by lowercased email. Holds the
  // hashed code plus the registration payload so verifyOtp can finish creating
  // the account without asking the admin to re-enter everything.
  private static pendingSchoolOtps = new Map<string, {
    ownerId: string;
    otpSalt: string;
    otpHash: string;
    expiresAt: number;
    attempts: number;
    lastSentAt: number;
    payload: { schoolName: string; branch: string; location: string; syllabus: string; passwordSalt: string; passwordHash: string; phone: string; country: string };
  }>();

  // Bumped on every teacher add / edit / removal. Cached, teacher-derived
  // responses (e.g. the student dashboard) key off this so a newly registered
  // subject shows up immediately instead of after the cache TTL.
  private static rosterVersionValue = 0;

  static get rosterVersion() {
    return StudentAuthService.rosterVersionValue;
  }

  private static bumpRosterVersion() {
    StudentAuthService.rosterVersionValue += 1;
  }

  constructor(private readonly db: SupabaseService, private readonly email: EmailService) {}

  onModuleInit() {
    // Restore persisted local accounts so logins work after server restart
    try {
      if (fs.existsSync(STUDENT_ACCOUNTS_FILE)) {
        const list: StudentAccount[] = JSON.parse(fs.readFileSync(STUDENT_ACCOUNTS_FILE, 'utf8'));
        if (Array.isArray(list)) {
          list.forEach((a) => StudentAuthService.localAccounts.set(a.loginId.toLowerCase(), a));
          // eslint-disable-next-line no-console
          console.log(`[auth] Loaded ${list.length} persisted student accounts`);
        }
      }
    } catch (_e) { /* corrupt/missing file */ }
    try {
      if (fs.existsSync(TEACHER_ACCOUNTS_FILE)) {
        const list: TeacherAccount[] = JSON.parse(fs.readFileSync(TEACHER_ACCOUNTS_FILE, 'utf8'));
        if (Array.isArray(list)) {
          list.forEach((a) => StudentAuthService.teacherAccounts.set(a.loginId.toLowerCase(), a));
          // eslint-disable-next-line no-console
          console.log(`[auth] Loaded ${list.length} persisted teacher accounts`);
        }
      }
    } catch (_e) { /* corrupt/missing file */ }

    // Reconcile the local store with the database so accounts registered while
    // the DB was unavailable (or rejected by a constraint) still get their rows.
    void this.backfillLocalAccountsToDb();
  }

  private persistStudentAccounts() {
    try {
      if (!fs.existsSync(ACCOUNTS_DIR)) fs.mkdirSync(ACCOUNTS_DIR, { recursive: true });
      const list = Array.from(StudentAuthService.localAccounts.values());
      fs.writeFileSync(STUDENT_ACCOUNTS_FILE, JSON.stringify(list, null, 2), 'utf8');
    } catch (_e) { /* non-fatal */ }
  }

  private persistTeacherAccounts() {
    try {
      if (!fs.existsSync(ACCOUNTS_DIR)) fs.mkdirSync(ACCOUNTS_DIR, { recursive: true });
      const list = Array.from(StudentAuthService.teacherAccounts.values());
      fs.writeFileSync(TEACHER_ACCOUNTS_FILE, JSON.stringify(list, null, 2), 'utf8');
    } catch (_e) { /* non-fatal */ }
  }

  // ─── keeping the DB in step with locally-registered accounts ────────────────
  // The `students` row is what every class-scoped feature (homework, orchard,
  // curriculum, games, progress) keys off. Registration can fail to write it —
  // most often because `teacher_id` points at a teacher that only exists in the
  // local store — which would leave the student invisible to those features.
  // This guarantees the row exists, dropping only the optional columns that
  // caused the rejection.
  private async ensureStudentRowInDb(input: {
    studentId: string;
    name: string;
    className: string;
    schoolId?: string;
    teacherId?: string;
    createdBy?: string;
  }): Promise<boolean> {
    const id = String(input.studentId || '').trim();
    if (!id) return false;
    try {
      const existing = await this.db.client.from('students').select('id').eq('id', id).limit(1);
      if (Array.isArray((existing as any)?.data) && (existing as any).data.length) return true;
    } catch (_e) {
      return false;
    }

    // Try progressively simpler rows: full → without teacher_id → without
    // created_by → the bare minimum that still carries school + class.
    const candidates: Array<Record<string, any>> = [
      { id, name: input.name, class_name: input.className, school_id: input.schoolId || null, teacher_id: input.teacherId || null, created_by: input.createdBy || null },
      { id, name: input.name, class_name: input.className, school_id: input.schoolId || null, created_by: input.createdBy || null },
      { id, name: input.name, class_name: input.className, school_id: input.schoolId || null },
      { id, name: input.name, class_name: input.className },
    ];
    for (const row of candidates) {
      try {
        const res: any = await this.db.client.from('students').insert([row]);
        if (!res || !res.error) return true;
      } catch (_e) {
        /* try the next, simpler shape */
      }
    }
    // eslint-disable-next-line no-console
    console.warn(`[auth] could not persist students row for ${id}; local store remains the fallback`);
    return false;
  }

  private async ensureTeacherRowInDb(account: TeacherAccount): Promise<boolean> {
    const id = String(account.teacherId || '').trim();
    if (!id) return false;
    try {
      const existing = await this.db.client.from('teachers').select('id,grades').eq('id', id).limit(1);
      const row = Array.isArray((existing as any)?.data) ? (existing as any).data[0] : null;
      if (row) {
        // Row exists — make sure the grades it teaches are in step with the
        // local record, otherwise class rosters silently miss this teacher.
        const localGrades = normalizeGrades(account.grades);
        const dbGrades = normalizeGrades(row.grades);
        if (localGrades.length && !dbGrades.length) {
          try {
            await this.db.client.from('teachers').update({ grades: localGrades }).eq('id', id);
          } catch (_e) {
            /* grades column may not be migrated yet */
          }
        }
        return true;
      }
    } catch (_e) {
      return false;
    }
    const base: Record<string, any> = {
      id,
      school_id: account.schoolId || null,
      name: account.name || 'Teacher',
      email: account.email || null,
      ...(account.phone ? { phone: account.phone } : {}),
      ...(account.gender ? { gender: account.gender } : {}),
      ...(account.dateOfBirth ? { date_of_birth: account.dateOfBirth } : {}),
      subject: account.subject || 'General',
      login_id: account.loginId,
      password_salt: account.passwordSalt,
      password_hash: account.passwordHash,
      created_at: new Date().toISOString()
    };
    // Schools often reuse one contact address for several teachers, but the
    // database keeps e-mail unique per school. Login is by login_id, so fall
    // back to a per-teacher alias rather than leaving the teacher unsaved —
    // an unsaved teacher breaks lesson uploads and student assignment.
    const aliasEmail = (() => {
      const raw = String(account.email || '').trim();
      if (!raw.includes('@')) return `${account.loginId}@teachers.local`;
      const [local, domain] = raw.split('@');
      return `${local}+${account.loginId}@${domain}`;
    })();
    const grades = normalizeGrades(account.grades);
    const candidates: Array<Record<string, any>> = [
      { ...base, grades },
      base,
      { ...base, email: aliasEmail, grades },
      { ...base, email: aliasEmail },
    ];
    for (const row of candidates) {
      try {
        const res: any = await this.db.client.from('teachers').insert([row]);
        if (!res || !res.error) return true;
      } catch (_e) {
        /* try the next shape */
      }
    }
    return false;
  }

  // Push any locally-registered accounts that never made it into the database
  // into it on boot, so both long-standing and brand-new accounts behave the
  // same across every feature. Teachers go first — students reference them.
  private async backfillLocalAccountsToDb(): Promise<void> {
    try {
      for (const account of StudentAuthService.teacherAccounts.values()) {
        if (!account.schoolId) continue;
        await this.ensureTeacherRowInDb(account);
      }
      for (const account of StudentAuthService.localAccounts.values()) {
        if (!account.schoolId || !account.className) continue;
        await this.ensureStudentRowInDb({
          studentId: account.studentId,
          name: account.name || 'Student',
          className: account.className,
          schoolId: account.schoolId,
          teacherId: account.teacherId
        });
      }
    } catch (_e) {
      /* best effort — local store still backs every read path */
    }
  }

  private hashPassword(password: string, salt: string) {
    return createHash('sha256').update(`${salt}:${password}`).digest('hex');
  }

  private makeToken(studentId: string) {
    const secret = jwtSecret();
    return jwt.sign({ sub: studentId, role: 'student' }, secret, { expiresIn: '48h' });
  }

  private makeRoleToken(sub: string, role: string, extras?: Record<string, any>) {
    const secret = jwtSecret();
    const payload = { sub, role, ...(extras || {}) };
    return jwt.sign(payload, secret, { expiresIn: '48h' });
  }

  renewSession(user: { sub: string; role: string; schoolId?: string }) {
    if (user.role === 'student') return this.makeToken(user.sub);
    if (user.role === 'teacher' || user.role === 'school_admin') {
      return this.makeRoleToken(user.sub, user.role, user.schoolId ? { schoolId: user.schoolId } : undefined);
    }
    throw new UnauthorizedException('Invalid session role');
  }

  private remember(account: StudentAccount) {
    StudentAuthService.localAccounts.set(account.loginId.toLowerCase(), account);
    this.persistStudentAccounts();
  }

  private findLocal(loginId: string) {
    return StudentAuthService.localAccounts.get(String(loginId || '').toLowerCase()) || null;
  }

  // ─── shared student profile resolution ──────────────────────────────────────
  // Single source of truth for "who is this student" (name / class / school).
  // Merges the real `students` table with the local account store so a student
  // that only exists locally (e.g. the DB insert was rejected at registration)
  // still gets a full, correct profile everywhere in the app. Every feature that
  // needs the student's class or school must use this so new and existing
  // accounts behave identically.
  async resolveStudentProfile(studentId: string): Promise<{
    id: string;
    name: string;
    className: string;
    schoolId: string;
    teacherId: string;
  }> {
    const id = String(studentId || '').trim();
    const out = { id, name: '', className: '', schoolId: '', teacherId: '' };
    if (!id) return out;

    try {
      const res = await this.db.client.from('students').select('*').eq('id', id).limit(1);
      const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
      if (row) {
        out.name = String(row.name || '').trim();
        out.className = String(row.class_name || row.class || '').trim();
        out.schoolId = String(row.school_id || '').trim();
        out.teacherId = String(row.teacher_id || '').trim();
      }
    } catch (_e) {
      /* fall back to the local store below */
    }

    if (!out.name || !out.className || !out.schoolId) {
      for (const account of StudentAuthService.localAccounts.values()) {
        if (String(account.studentId || '').trim() !== id) continue;
        if (!out.name) out.name = String(account.name || '').trim();
        if (!out.className) out.className = String(account.className || '').trim();
        if (!out.schoolId) out.schoolId = String(account.schoolId || '').trim();
        if (!out.teacherId) out.teacherId = String(account.teacherId || '').trim();
        break;
      }
    }

    return out;
  }

  schoolAdminSchoolId(user: { role?: string; schoolId?: string; sub?: string }) {
    const role = String(user?.role || '').toLowerCase();
    const schoolId = String(user?.schoolId || user?.sub || '').trim();
    if (!['school_admin', 'admin'].includes(role) || !schoolId) {
      throw new ForbiddenException('School admin access required');
    }
    return schoolId;
  }

  async resolveSchoolStudentProfile(user: { role?: string; schoolId?: string; sub?: string }, studentId: string) {
    const schoolId = this.schoolAdminSchoolId(user);
    const profile = await this.resolveStudentProfile(studentId);
    if (!String(studentId || '').trim() || profile.schoolId !== schoolId) {
      throw new ForbiddenException('Student not in your school');
    }
    return profile;
  }

  async listSchoolProgressStudents(schoolId: string) {
    if (!schoolId) throw new ForbiddenException('School admin access required');
    const students = new Map<string, { id: string; name: string; className: string }>();
    // Read every database page before filtering in the picker. The registration
    // roster's paginated, display-only fields are not needed for progress.
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const res = await this.db.client.from('students')
        .select('id,name,class_name,school_id')
        .eq('school_id', schoolId)
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (res?.error) {
        Logger.error(res.error.message || 'Student roster query failed', 'SchoolProgress');
        throw new ServiceUnavailableException('Unable to load school students. Please try again.');
      }
      const rows = Array.isArray(res?.data) ? res.data : [];
      for (const row of rows) {
        students.set(String(row.id), {
          id: String(row.id),
          name: String(row.name || 'Student'),
          className: String(row.class_name || '').trim()
        });
      }
      if (rows.length < pageSize) break;
    }
    for (const account of StudentAuthService.localAccounts.values()) {
      if (account.schoolId !== schoolId || students.has(account.studentId)) continue;
      students.set(account.studentId, {
        id: account.studentId,
        name: account.name || 'Student',
        className: String(account.className || '').trim()
      });
    }
    return Array.from(students.values()).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  private rememberTeacher(account: TeacherAccount) {
    StudentAuthService.teacherAccounts.set(account.loginId.toLowerCase(), account);
    StudentAuthService.bumpRosterVersion();
    this.persistTeacherAccounts();
  }

  private findTeacher(loginId: string) {
    return StudentAuthService.teacherAccounts.get(String(loginId || '').toLowerCase()) || null;
  }

  private findTeacherById(teacherId: string): TeacherAccount | null {
    const id = String(teacherId || '').trim();
    if (!id) return null;
    for (const account of StudentAuthService.teacherAccounts.values()) {
      if (String(account.teacherId || '').trim() === id) return account;
    }
    return null;
  }

  private removeTeacherAccount(teacherId: string) {
    const id = String(teacherId || '').trim();
    for (const [loginId, account] of StudentAuthService.teacherAccounts.entries()) {
      if (String(account.teacherId || '').trim() === id) {
        StudentAuthService.teacherAccounts.delete(loginId);
      }
    }
    StudentAuthService.bumpRosterVersion();
    this.persistTeacherAccounts();
  }

  /**
   * Detect a duplicate subject-for-a-class conflict within a school.
   * Two teachers may not teach the same subject for the same class. Returns the
   * conflicting class name when a clash is found, otherwise null. The check runs
   * against the in-memory/persisted teacher store (which mirrors every teacher
   * registered through the app).
   */
  private findSubjectGradeConflict(
    schoolId: string,
    subject: string,
    grades: string[],
    excludeTeacherId?: string
  ): { grade: string } | null {
    const sid = String(schoolId || '').trim();
    const subj = subjectKey(subject);
    const gradeSet = new Set(normalizeGrades(grades).map((g) => g.toLowerCase()));
    const excludeId = String(excludeTeacherId || '').trim();
    if (!sid || !subj || !gradeSet.size) return null;

    for (const account of StudentAuthService.teacherAccounts.values()) {
      if (String(account.schoolId || '').trim() !== sid) continue;
      if (excludeId && String(account.teacherId || '').trim() === excludeId) continue;
      if (subjectKey(account.subject) !== subj) continue;
      for (const g of normalizeGrades(account.grades)) {
        if (gradeSet.has(g.toLowerCase())) return { grade: g };
      }
    }
    return null;
  }

  private async registrationValueExists(table: 'teachers' | 'student_accounts', column: 'login_id' | 'email', value: string, schoolId?: string) {
    let query = this.db.client.from(table).select(column);
    if (schoolId) query = query.eq('school_id', schoolId);
    const result = await (this.db.client.isMock
      ? query.eq(column, value)
      : query.ilike(column, value.replace(/[\\%_]/g, '\\$&'))).limit(1);
    if (result?.error) throw result.error;
    return Array.isArray(result?.data) && result.data.length > 0;
  }

  private async registeredSubjectGrade(schoolId: string, subject: string, grades: string[]) {
    const local = this.findSubjectGradeConflict(schoolId, subject, grades);
    if (local || !grades.length) return local?.grade;
    const key = subjectKey(subject);
    const pageSize = 100;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await this.db.client.from('teachers').select('id, subject, grades')
        .eq('school_id', schoolId).order('id').range(offset, offset + pageSize - 1);
      if (error) throw error;
      const rows: Array<{ subject?: string; grades?: string[] }> = data || [];
      for (const row of rows) {
        if (subjectKey(row.subject) !== key) continue;
        const overlapping = normalizeGrades(row.grades).find((grade) => grades.includes(grade));
        if (overlapping) return overlapping;
      }
      if (rows.length < pageSize) return undefined;
    }
  }

  // Keep the conflict check and insert together for requests handled by this backend.
  private static registrationQueue = new Map<string, Promise<void>>();

  private async withRegistrationLock<T>(key: string, register: () => Promise<T>): Promise<T> {
    const queue = StudentAuthService.registrationQueue;
    const previous = queue.get(key);
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    queue.set(key, current);
    try {
      await previous;
      return await register();
    } finally {
      release();
      if (queue.get(key) === current) queue.delete(key);
    }
  }

  private rememberSchool(account: SchoolAccount) {
    StudentAuthService.schoolAccounts.set(account.email.toLowerCase(), account);
  }

  listLocalSchools() {
    const byId = new Map<string, SchoolAccount>();
    for (const account of StudentAuthService.schoolAccounts.values()) {
      if (account.schoolId) byId.set(String(account.schoolId), account);
    }
    return Array.from(byId.values()).map((account) => ({
      id: account.schoolId,
      email: account.email,
      schoolName: account.schoolName,
      branch: account.branch,
      location: account.location,
      syllabus: account.syllabus || null,
      phone: account.phone || null,
      createdAt: null,
      updatedAt: null
    }));
  }

  async updateSchoolProfileByOwner(schoolIdRaw: string, patch: {
    email?: string;
    schoolName: string;
    branch: string;
    location: string;
    syllabus?: string | null;
    phone?: string | null;
  }): Promise<{ ok: true; school: any } | { ok: false; error: string }> {
    const schoolId = String(schoolIdRaw || '').trim();
    if (!schoolId) return { ok: false, error: 'schoolId is required' };

    const dbPatch: Record<string, any> = {
      school_name: patch.schoolName,
      branch: patch.branch,
      location: patch.location,
      updated_at: new Date().toISOString()
    };
    if (patch.email !== undefined) dbPatch.email = patch.email;
    if (patch.phone !== undefined) dbPatch.phone = patch.phone;
    if (patch.syllabus !== undefined) dbPatch.syllabus = patch.syllabus;

    let updatedRow: any = null;
    try {
      const result: any = await this.db.client
        .from('schools')
        .update(dbPatch)
        .eq('id', schoolId)
        .select('*');
      if (result?.error) throw new Error(result.error.message || 'School update failed');
      updatedRow = Array.isArray(result?.data) ? result.data[0] || null : null;
    } catch (error) {
      if (process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)) {
        return { ok: false, error: 'Could not save the school profile. Please retry or contact the site operator.' };
      }
    }

    let existing: SchoolAccount | null = null;
    for (const account of StudentAuthService.schoolAccounts.values()) {
      if (String(account.schoolId) === schoolId) {
        existing = account;
        break;
      }
    }
    if (!existing && updatedRow) {
      existing = {
        schoolId,
        email: String(updatedRow.email || patch.email || ''),
        schoolName: String(updatedRow.school_name || patch.schoolName),
        branch: String(updatedRow.branch || patch.branch),
        location: String(updatedRow.location || patch.location),
        syllabus: updatedRow.syllabus || undefined,
        phone: updatedRow.phone ? String(updatedRow.phone) : (patch.phone || undefined),
        passwordSalt: String(updatedRow.password_salt || ''),
        passwordHash: String(updatedRow.password_hash || '')
      };
    }
    const next: SchoolAccount = {
      schoolId,
      email: patch.email || existing?.email || '',
      schoolName: patch.schoolName,
      branch: patch.branch,
      location: patch.location,
      syllabus: patch.syllabus === undefined ? existing?.syllabus : patch.syllabus || undefined,
      phone: patch.phone === undefined ? existing?.phone : patch.phone || undefined,
      passwordSalt: existing?.passwordSalt || '',
      passwordHash: existing?.passwordHash || ''
    };
    if (existing) {
      for (const [key, account] of StudentAuthService.schoolAccounts.entries()) {
        if (String(account.schoolId) === schoolId) StudentAuthService.schoolAccounts.delete(key);
      }
    }
    this.rememberSchool(next);

    return {
      ok: true,
      school: updatedRow || {
        id: schoolId,
        email: next.email,
        school_name: next.schoolName,
        branch: next.branch,
        location: next.location,
        syllabus: next.syllabus || null,
        phone: next.phone || null
      }
    };
  }

  purgeSchoolLocalAccounts(schoolIdRaw: string) {
    const schoolId = String(schoolIdRaw || '').trim();
    if (!schoolId) return { studentIds: [] as string[], teacherIds: [] as string[] };

    const studentIds = new Set<string>();
    for (const [loginId, account] of StudentAuthService.localAccounts.entries()) {
      if (String(account.schoolId || '') === schoolId) {
        studentIds.add(String(account.studentId || '').trim());
        StudentAuthService.localAccounts.delete(loginId);
      }
    }
    this.persistStudentAccounts();

    const teacherIds = new Set<string>();
    for (const [loginId, account] of StudentAuthService.teacherAccounts.entries()) {
      if (String(account.schoolId || '') === schoolId) {
        teacherIds.add(String(account.teacherId || '').trim());
        StudentAuthService.teacherAccounts.delete(loginId);
      }
    }
    this.persistTeacherAccounts();
    StudentAuthService.bumpRosterVersion();

    for (const [email, account] of StudentAuthService.schoolAccounts.entries()) {
      if (String(account.schoolId || '') === schoolId) StudentAuthService.schoolAccounts.delete(email);
    }

    return {
      studentIds: Array.from(studentIds).filter(Boolean),
      teacherIds: Array.from(teacherIds).filter(Boolean)
    };
  }

  private findSchoolByEmail(email: string) {
    return StudentAuthService.schoolAccounts.get(String(email || '').toLowerCase()) || null;
  }

  // Local memory only covers accounts created since the process last started —
  // check the DB too so a restarted server still catches real duplicates.
  private async schoolExistsAnywhere(email: string): Promise<boolean> {
    const normalized = String(email || '').trim().toLowerCase();
    if (!normalized) return false;
    if (this.findSchoolByEmail(normalized)) return true;
    try {
      const res = await this.db.client.from('schools').select('id').eq('email', normalized).limit(1);
      return Array.isArray((res as any)?.data) && (res as any).data.length > 0;
    } catch (_e) {
      return false;
    }
  }

  private inviteStatus(invite: {
    consumed?: boolean;
    revoked?: boolean;
    expiresAt?: number | null;
    expires_at?: string | null;
  }): 'active' | 'used' | 'revoked' | 'expired' {
    if (invite.revoked) return 'revoked';
    if (invite.consumed) return 'used';

    let expiresAt = typeof invite.expiresAt === 'number' ? invite.expiresAt : null;
    if (!expiresAt && invite.expires_at) {
      const dt = new Date(invite.expires_at).getTime();
      expiresAt = Number.isFinite(dt) ? dt : null;
    }
    if (expiresAt && Date.now() > expiresAt) return 'expired';
    return 'active';
  }

  private async persistRegisteredSchool(school: SchoolAccount) {
    try {
      const { error } = await this.db.client.from('schools').insert([{
        id: school.schoolId,
        email: school.email,
        school_name: school.schoolName,
        branch: school.branch,
        location: school.location,
        syllabus: school.syllabus || null,
        phone: school.phone || null,
        password_salt: school.passwordSalt,
        password_hash: school.passwordHash,
        created_at: new Date().toISOString(),
      }]);
      if (error) throw new Error(error.message || 'School insert failed');
    } catch (error) {
      console.error('School registration persistence failed:', error instanceof Error ? error.message : 'Unknown database error');
      if (process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)) {
        return { ok: false, error: 'Could not save the school. Please retry or contact the site operator.' };
      }
      // Preserve the existing local fallback only when Supabase is unconfigured.
    }
    this.rememberSchool(school);
    return { ok: true };
  }

  async registerSchool(payload: {
    email: string;
    schoolName: string;
    branch: string;
    location: string;
    password: string;
  }) {
    const email = String(payload.email || '').trim().toLowerCase();
    const schoolName = String(payload.schoolName || '').trim();
    const branch = String(payload.branch || '').trim();
    const location = String(payload.location || '').trim();
    const password = String(payload.password || '');

    if (!email || !schoolName || !branch || !location || !password) {
      return { ok: false, error: 'email, schoolName, branch, location and password are required' };
    }
    if (password.length < 8) {
      return { ok: false, error: 'Password must be at least 8 characters long' };
    }
    if (await this.schoolExistsAnywhere(email)) {
      return { ok: false, error: 'School email already registered' };
    }

    const schoolId = randomUUID();
    const passwordSalt = randomBytes(12).toString('hex');
    const passwordHash = this.hashPassword(password, passwordSalt);
    const school: SchoolAccount = { schoolId, email, schoolName, branch, location, passwordSalt, passwordHash };
    const persisted = await this.persistRegisteredSchool(school);
    if (!persisted.ok) return { ok: false, error: persisted.error };

    const token = this.makeRoleToken(schoolId, 'school_admin', { schoolId });
    return {
      ok: true,
      token,
      school: {
        id: schoolId,
        email,
        schoolName,
        branch,
        location
      }
    };
  }

  // ─── school registration by email OTP ───────────────────────────────────────
  // Step 1: validate + duplicate-check + email a 6-digit code, holding the
  // registration payload in memory until it's verified.
  async requestSchoolRegistrationOtp(payload: {
    email: string;
    schoolName: string;
    branch: string;
    location: string;
    syllabus: unknown;
    password: string;
    phone: string;
    country: string;
    ownerId: string;
  }) {
    const email = String(payload.email || '').trim().toLowerCase();
    const schoolName = String(payload.schoolName || '').trim();
    const branch = String(payload.branch || '').trim();
    const location = String(payload.location || '').trim();
    const password = String(payload.password || '');
    const syllabus = normalizeSchoolSyllabus(payload.syllabus);

    if (!email || !schoolName || !branch || !location || !password) {
      return { ok: false, error: 'email, schoolName, branch, location and password are required' };
    }
    if (!syllabus) return { ok: false, error: 'Select a valid syllabus (up to 160 characters).' };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: 'Enter a valid email address' };
    }
    if (password.length < 8) {
      return { ok: false, error: 'Password must be at least 8 characters long' };
    }
    if (await this.schoolExistsAnywhere(email)) {
      return { ok: false, error: 'This email is already registered. Please log in instead.' };
    }

    const prior = StudentAuthService.pendingSchoolOtps.get(email);
    if (prior && Date.now() - prior.lastSentAt < 30_000) {
      return { ok: false, error: 'Please wait a few seconds before requesting another code.' };
    }

    if (!payload.ownerId || !payload.phone || !payload.country) {
      return { ok: false, error: 'Owner identity and a valid mobile number are required.' };
    }
    const otp = String(randomInt(100000, 1000000));
    const otpSalt = randomBytes(8).toString('hex');
    const passwordSalt = randomBytes(12).toString('hex');

    const sendRes = await this.email.sendMail(
      email,
      'Your AcademiX verification code',
      `<p>Your AcademiX school registration code is:</p>` +
      `<p style="font-size:28px;font-weight:700;letter-spacing:6px;">${otp}</p>` +
      `<p>This code expires in 10 minutes. If you didn't request this, you can ignore this email.</p>`,
      `Your AcademiX school registration code is ${otp}. It expires in 10 minutes.`
    );
    if (!sendRes.ok) {
      return { ok: false, error: sendRes.error || 'Could not send verification email.' };
    }

    StudentAuthService.pendingSchoolOtps.set(email, {
      ownerId: payload.ownerId,
      otpSalt,
      otpHash: this.hashPassword(otp, otpSalt),
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts: 0,
      lastSentAt: Date.now(),
      payload: { schoolName, branch, location, syllabus, passwordSalt, passwordHash: this.hashPassword(password, passwordSalt), phone: payload.phone, country: payload.country }
    });

    return { ok: true };
  }

  // Step 2: check the code and, if correct, actually create the school account.
  async verifySchoolRegistrationOtp(
    emailRaw: string, otpRaw: string, ownerId: string,
    verifyPhone: (contact: { phone: string; country: string }) => Promise<void>
  ) {
    const email = String(emailRaw || '').trim().toLowerCase();
    const otp = String(otpRaw || '').trim();
    if (!email || !otp) return { ok: false, error: 'email and otp are required' };

    const pending = StudentAuthService.pendingSchoolOtps.get(email);
    if (!pending || !ownerId || pending.ownerId !== ownerId) return { ok: false, error: 'No pending verification for this owner and email. Please request a new code.' };
    if (Date.now() > pending.expiresAt) {
      StudentAuthService.pendingSchoolOtps.delete(email);
      return { ok: false, error: 'This code has expired. Please request a new one.' };
    }
    if (pending.attempts >= 5) {
      StudentAuthService.pendingSchoolOtps.delete(email);
      return { ok: false, error: 'Too many incorrect attempts. Please request a new code.' };
    }
    if (this.hashPassword(otp, pending.otpSalt) !== pending.otpHash) {
      pending.attempts += 1;
      return { ok: false, error: 'Incorrect code. Please try again.' };
    }

    // Re-check right before creating in case it was registered elsewhere in the meantime.
    if (await this.schoolExistsAnywhere(email)) {
      StudentAuthService.pendingSchoolOtps.delete(email);
      return { ok: false, error: 'This email is already registered. Please log in instead.' };
    }

    // Claim this email code before awaiting SMS consumption or persistence.
    if (StudentAuthService.pendingSchoolOtps.get(email) !== pending) {
      return { ok: false, error: 'This verification changed or was used. Please request a new code.' };
    }
    StudentAuthService.pendingSchoolOtps.delete(email);
    await verifyPhone({ phone: pending.payload.phone, country: pending.payload.country });
    const schoolId = randomUUID();
    const school: SchoolAccount = {
      schoolId,
      email,
      schoolName: pending.payload.schoolName,
      branch: pending.payload.branch,
      location: pending.payload.location,
      syllabus: pending.payload.syllabus,
      phone: pending.payload.phone,
      passwordSalt: pending.payload.passwordSalt,
      passwordHash: pending.payload.passwordHash
    };
    const persisted = await this.persistRegisteredSchool(school);
    if (!persisted.ok) return { ok: false, error: persisted.error };

    StudentAuthService.pendingSchoolOtps.delete(email);

    const token = this.makeRoleToken(schoolId, 'school_admin', { schoolId });
    return {
      ok: true,
      token,
      school: {
        id: schoolId,
        email,
        schoolName: school.schoolName,
        branch: school.branch,
        location: school.location,
        syllabus: school.syllabus,
        phone: school.phone
      }
    };
  }

  async loginSchool(emailRaw: string, passwordRaw: string) {
    const email = String(emailRaw || '').trim().toLowerCase();
    const password = String(passwordRaw || '');
    if (!email || !password) return { ok: false, error: 'email and password are required' };

    let school = this.findSchoolByEmail(email);
    if (!school) {
      try {
        const res = await this.db.client.from('schools').select('*').eq('email', email);
        const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
        if (row) {
          school = {
            schoolId: row.id,
            email: row.email,
            schoolName: row.school_name,
            branch: row.branch,
            location: row.location,
            syllabus: row.syllabus || undefined,
            phone: row.phone || undefined,
            passwordSalt: row.password_salt,
            passwordHash: row.password_hash
          };
          this.rememberSchool(school);
        }
      } catch (e) {
        // keep fallback path.
      }
    }

    if (!school) return { ok: false, error: 'School not found' };
    if (this.hashPassword(password, school.passwordSalt) !== school.passwordHash) {
      return { ok: false, error: 'Invalid password' };
    }

    const token = this.makeRoleToken(school.schoolId, 'school_admin', { schoolId: school.schoolId });
    return {
      ok: true,
      token,
      school: {
        id: school.schoolId,
        email: school.email,
        schoolName: school.schoolName,
        branch: school.branch,
        location: school.location,
        phone: school.phone || null
      }
    };
  }

  async registerTeacherBySchool(payload: {
    schoolId: string;
    name: string;
    email?: string;
    subject?: string;
    loginId: string;
    password: string;
    gender?: string;
    dateOfBirth?: string;
    phone?: string;
    grades?: string[];
    createdBy?: string;
  }, verifyContact?: () => Promise<unknown>) {
    const schoolId = String(payload.schoolId || '').trim();
    const name = String(payload.name || '').trim();
    const email = String(payload.email || '').trim().toLowerCase();
    const subject = String(payload.subject || '').trim() || 'General';
    const loginId = normalizeLoginId(payload.loginId);
    const password = String(payload.password || '');
    const grades = normalizeGrades(payload.grades);
    const { dateOfBirth } = normalizeProfileFields({
      dateOfBirth: payload.dateOfBirth === '' ? undefined : payload.dateOfBirth ?? undefined
    });

    if (!schoolId || !name || !loginId || !password) {
      return { ok: false as const, error: 'School, name, login ID and password are required.', code: undefined };
    }
    if (!email && !verifyContact) {
      return { ok: false as const, error: 'Email is required for teacher invite registration.', code: undefined };
    }
    if (password.length < 8) {
      return { ok: false as const, error: 'Password must be at least 8 characters long', code: undefined };
    }
    const registration = { ...payload, schoolId, name, email, subject, loginId, password, dateOfBirth, grades };
    return this.withRegistrationLock(`teacher-login:${loginId}`, () =>
      this.withRegistrationLock(`teacher-school:${schoolId}`, () => this.createTeacherRegistration(registration, verifyContact)));
  }

  private async createTeacherRegistration(payload: {
    schoolId: string; name: string; email: string; subject: string; loginId: string;
    password: string; grades: string[]; dateOfBirth?: string; gender?: string; phone?: string; createdBy?: string;
  }, verifyContact?: () => Promise<unknown>) {
    const { schoolId, name, email, subject, loginId, password, grades, dateOfBirth } = payload;
    try {
      if (this.findTeacher(loginId) || await this.registrationValueExists('teachers', 'login_id', loginId)) {
        return { ok: false, error: loginIdConflict('teacher'), code: 'REGISTRATION_CONFLICT' };
      }
      const grade = await this.registeredSubjectGrade(schoolId, subject, grades);
      if (grade) {
        return { ok: false, error: `${subject} already has a teacher for ${grade}. Choose a different subject or class.`, code: 'REGISTRATION_CONFLICT' };
      }
      if (email && await this.registrationValueExists('teachers', 'email', email, schoolId)) {
        return { ok: false, error: teacherEmailConflict, code: 'REGISTRATION_CONFLICT' };
      }
    } catch (_error) {
      Logger.error('Unable to check teacher registration availability.', 'StudentAuth');
      throw new ServiceUnavailableException('Could not check teacher registration. Please try again.');
    }
    await verifyContact?.();
    const teacherId = randomUUID();
    const passwordSalt = randomBytes(12).toString('hex');
    const passwordHash = this.hashPassword(password, passwordSalt);

    const account: TeacherAccount = {
      teacherId,
      loginId,
      email,
      passwordSalt,
      passwordHash,
      name,
      subject,
      schoolId,
      grades,
      phone: payload.phone,
      dateOfBirth,
      gender: String(payload.gender || '').trim().toLowerCase() || undefined
    };
    const gender = String(payload.gender || '').trim().toLowerCase() || null;

    const baseRow = {
      id: teacherId,
      school_id: schoolId,
      name,
      email: email || null,
      subject,
      gender,
      ...(dateOfBirth ? { date_of_birth: dateOfBirth } : {}),
      ...(payload.phone ? { phone: payload.phone } : {}),
      login_id: loginId,
      password_salt: passwordSalt,
      password_hash: passwordHash,
      created_by: payload.createdBy || null,
      created_at: new Date().toISOString()
    };

    try {
      const { error } = await this.db.client.from('teachers').insert([{ ...baseRow, grades }]);
      if (error?.code === '23505') {
        const emailConflict = error.message?.includes('uq_teachers_email_per_school_lower');
        const loginConflict = error.message?.includes('uq_teachers_login_id_lower');
        if (emailConflict || loginConflict) {
          return { ok: false, error: emailConflict ? teacherEmailConflict : loginIdConflict('teacher'), code: 'REGISTRATION_CONFLICT' };
        }
      }
      if (error) throw error;
    } catch (_error) {
      Logger.error('Unable to save teacher registration.', 'StudentAuth');
      return { ok: false, error: 'Could not save the teacher account. Please try again.' };
    }
    this.rememberTeacher(account);

    return {
      ok: true,
      teacher: {
        id: teacherId,
        schoolId,
        name,
        email: email || null,
        subject,
        loginId,
        grades,
        phone: account.phone || null,
        dateOfBirth: account.dateOfBirth || null
      }
    };
  }

  /**
   * Resolve saved database profile fields with the local registration fallback.
   */
  private async loadTeacherAccount(teacherId: string): Promise<TeacherAccount | null> {
    const local = this.findTeacherById(teacherId);
    const id = String(teacherId || '').trim();
    if (!id) return null;
    try {
      const res = await this.db.client.from('teachers').select('*').eq('id', id);
      if (res?.error) throw new Error('Teacher profile query failed');
      const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
      if (row) {
        const fallback = local?.schoolId === row.school_id ? local : null;
        const profile = mergeAccountProfile(storedProfile(row), fallback);
        const account: TeacherAccount = {
          teacherId: row.id,
          loginId: row.login_id || fallback?.loginId || '',
          passwordSalt: row.password_salt || fallback?.passwordSalt || '',
          passwordHash: row.password_hash || fallback?.passwordHash || '',
          name: row.name || fallback?.name,
          subject: row.subject || fallback?.subject,
          ...profile,
          email: profile.email || '',
          schoolId: row.school_id,
          grades: normalizeGrades(row.grades).length ? normalizeGrades(row.grades) : normalizeGrades(fallback?.grades)
        };
        this.rememberTeacher(account);
        return account;
      }
    } catch (_e) {
      Logger.warn('Unable to read the teacher profile; using the local registration record where available.', 'StudentAuth');
    }
    return local;
  }

  async updateTeacherBySchool(payload: {
    schoolId: string;
    teacherId: string;
    name?: string;
    email?: string;
    subject?: string;
    grades?: string[];
    phone?: string;
    gender?: string;
    dateOfBirth?: string;
  }) {
    const schoolId = String(payload.schoolId || '').trim();
    const teacherId = String(payload.teacherId || '').trim();
    if (!schoolId || !teacherId) {
      return { ok: false, error: 'schoolId and teacherId are required' };
    }

    const existing = await this.loadTeacherAccount(teacherId);
    if (!existing || String(existing.schoolId || '').trim() !== schoolId) {
      return { ok: false, error: 'Teacher not found in this school' };
    }

    const name = payload.name !== undefined ? String(payload.name || '').trim() : existing.name || '';
    const email = payload.email !== undefined ? String(payload.email || '').trim().toLowerCase() : existing.email || '';
    const subject = payload.subject !== undefined
      ? (String(payload.subject || '').trim() || 'General')
      : (existing.subject || 'General');
    const grades = payload.grades !== undefined ? normalizeGrades(payload.grades) : normalizeGrades(existing.grades);

    if (!name) return { ok: false, error: 'Name is required' };
    const profile = normalizeProfileFields(payload);

    const conflict = this.findSubjectGradeConflict(schoolId, subject, grades, teacherId);
    if (conflict) {
      return { ok: false, error: `${subject} teacher already exists for ${conflict.grade}.` };
    }

    const updated: TeacherAccount = { ...existing, ...profile, name, email, subject, grades };
    const columns = { name, email, subject, ...profileColumns(profile), updated_at: new Date().toISOString() };

    try {
      const res: any = await this.db.client
        .from('teachers')
        .update({ ...columns, grades })
        .eq('id', teacherId).eq('school_id', schoolId);
      if (res && res.error) {
        const retry = await this.db.client
          .from('teachers')
          .update(columns)
          .eq('id', teacherId).eq('school_id', schoolId);
        if (retry?.error) throw new Error('Teacher update failed');
      }
    } catch (_e) {
      if (Object.keys(profile).length && process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)) {
        console.error('Teacher profile update could not be persisted.');
        return { ok: false, error: 'Could not save teacher profile. Check the profile migrations and try again.' };
      }
      console.warn('Teacher update using the local account fallback.');
    }
    this.rememberTeacher(updated);

    return {
      ok: true,
      teacher: {
        id: teacherId,
        schoolId,
        name,
        email,
        phone: updated.phone || null,
        gender: updated.gender || null,
        dateOfBirth: updated.dateOfBirth || null,
        subject,
        loginId: updated.loginId,
        grades
      }
    };
  }

  async resetTeacherPassword(payload: { schoolId: string; teacherId: string; password: string }) {
    const schoolId = String(payload.schoolId || '').trim();
    const teacherId = String(payload.teacherId || '').trim();
    const password = String(payload.password || '');
    if (!schoolId || !teacherId) return { ok: false, error: 'schoolId and teacherId are required' };
    if (password.length < 8) return { ok: false, error: 'Password must be at least 8 characters long' };

    const existing = await this.loadTeacherAccount(teacherId);
    if (!existing || String(existing.schoolId || '').trim() !== schoolId) {
      return { ok: false, error: 'Teacher not found in this school' };
    }

    const passwordSalt = randomBytes(12).toString('hex');
    const passwordHash = this.hashPassword(password, passwordSalt);
    this.rememberTeacher({ ...existing, passwordSalt, passwordHash });

    try {
      await this.db.client
        .from('teachers')
        .update({ password_salt: passwordSalt, password_hash: passwordHash, updated_at: new Date().toISOString() })
        .eq('id', teacherId);
    } catch (_e) {
      // fallback only.
    }

    return { ok: true, teacher: { id: teacherId, loginId: existing.loginId } };
  }

  async deleteTeacherBySchool(payload: { schoolId: string; teacherId: string }) {
    const schoolId = String(payload.schoolId || '').trim();
    const teacherId = String(payload.teacherId || '').trim();
    if (!schoolId || !teacherId) return { ok: false, error: 'schoolId and teacherId are required' };

    const existing = await this.loadTeacherAccount(teacherId);
    if (!existing || String(existing.schoolId || '').trim() !== schoolId) {
      return { ok: false, error: 'Teacher not found in this school' };
    }

    this.removeTeacherAccount(teacherId);

    try {
      // Unlink students so we never leave dangling teacher references.
      await this.db.client.from('students').update({ teacher_id: null }).eq('teacher_id', teacherId);
      await this.db.client.from('teachers').delete().eq('id', teacherId);
    } catch (_e) {
      // fallback only.
    }

    return { ok: true, teacher: { id: teacherId } };
  }

  /**
   * Remove duplicate subject+class combinations within a school.
   * Keeps the first teacher registered for each subject+class pair and deletes the rest.
   */
  async deduplicateTeacherSubjects(schoolId: string) {
    const sid = String(schoolId || '').trim();
    if (!sid) return { removed: 0 };

    const seen = new Map<string, string>(); // key = "subject|grade" → first teacherId
    const toRemove: string[] = [];

    for (const account of StudentAuthService.teacherAccounts.values()) {
      if (String(account.schoolId || '').trim() !== sid) continue;
      const subj = String(account.subject || '').trim().toLowerCase();
      const grades = normalizeGrades(account.grades);
      for (const g of grades) {
        const key = `${subj}|${g.toLowerCase()}`;
        if (seen.has(key)) {
          toRemove.push(account.teacherId);
          break;
        } else {
          seen.set(key, account.teacherId);
        }
      }
    }

    for (const teacherId of toRemove) {
      this.removeTeacherAccount(teacherId);
      try {
        await this.db.client.from('students').update({ teacher_id: null }).eq('teacher_id', teacherId);
        await this.db.client.from('teachers').delete().eq('id', teacherId);
      } catch (_e) { /* non-fatal */ }
    }

    return { removed: toRemove.length };
  }

  /**
   * List the teachers (with their subjects) responsible for a given class in a
   * school. Used by the student portal so a student can see which teacher takes
   * each subject for their class. Merges in-memory accounts with DB rows.
   */
  async listClassTeachers(schoolId: string, className: string) {
    const sid = String(schoolId || '').trim();
    const cn = String(className || '').trim().toLowerCase();
    if (!sid || !cn) return [] as Array<{ id: string; name: string; subject: string }>;

    const byId = new Map<string, { id: string; name: string; subject: string }>();

    // DB teachers first (source of truth for the roster).
    try {
      const res = await this.db.client.from('teachers').select('*').eq('school_id', sid);
      const rows = Array.isArray((res as any)?.data) ? (res as any).data : [];
      for (const r of rows) {
        const grades = normalizeGrades(r.grades);
        if (grades.some((g) => g.toLowerCase() === cn)) {
          byId.set(String(r.id), {
            id: String(r.id),
            name: r.name || 'Teacher',
            subject: r.subject || 'General'
          });
        }
      }
    } catch (_e) {
      // fallback only.
    }

    // Merge in-memory accounts (covers the grades-column-not-migrated case).
    for (const account of StudentAuthService.teacherAccounts.values()) {
      if (String(account.schoolId || '').trim() !== sid) continue;
      const grades = normalizeGrades(account.grades);
      if (grades.some((g) => g.toLowerCase() === cn)) {
        byId.set(String(account.teacherId), {
          id: String(account.teacherId),
          name: account.name || 'Teacher',
          subject: account.subject || 'General'
        });
      }
    }

    return Array.from(byId.values()).sort((a, b) => a.subject.localeCompare(b.subject));
  }

  async loginTeacher(loginIdRaw: string, passwordRaw: string) {
    const loginId = String(loginIdRaw || '').trim().toLowerCase();
    const password = String(passwordRaw || '');
    if (!loginId || !password) return { ok: false, error: 'loginId and password are required' };

    let account = this.findTeacher(loginId);
    if (!account) {
      try {
        const res = await this.db.client.from('teachers').select('*').eq('login_id', loginId);
        const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
        if (row) {
          account = {
            teacherId: row.id,
            loginId: row.login_id,
            email: row.email,
            passwordSalt: row.password_salt,
            passwordHash: row.password_hash,
            name: row.name,
            subject: row.subject,
            gender: row.gender || undefined,
            phone: row.phone || undefined,
            dateOfBirth: row.date_of_birth || undefined,
            schoolId: row.school_id,
            grades: normalizeGrades(row.grades)
          };
          this.rememberTeacher(account);
        }
      } catch (e) {
        // fallback path only.
      }
    }

    if (!account) return { ok: false, error: 'Teacher account not found' };
    if (this.hashPassword(password, account.passwordSalt) !== account.passwordHash) {
      return { ok: false, error: 'Invalid password' };
    }

    const token = this.makeRoleToken(account.teacherId, 'teacher', { schoolId: account.schoolId });
    return {
      ok: true,
      token,
      role: 'teacher',
      teacher: {
        id: account.teacherId,
        schoolId: account.schoolId,
        name: account.name || 'Teacher',
        subject: account.subject || 'General',
        loginId: account.loginId,
        email: account.email,
        grades: normalizeGrades(account.grades)
      }
    };
  }

  /**
   * Resolve the canonical class names (grades) a teacher is assigned to.
   * Checks the in-memory/persisted teacher accounts first, then the DB.
   */
  async resolveTeacherGrades(teacherId?: string): Promise<string[]> {
    const id = String(teacherId || '').trim();
    if (!id) return [];

    for (const account of StudentAuthService.teacherAccounts.values()) {
      if (String(account.teacherId || '').trim() === id) {
        return normalizeGrades(account.grades);
      }
    }

    try {
      const res = await this.db.client.from('teachers').select('grades').eq('id', id);
      const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
      if (row) return normalizeGrades(row.grades);
    } catch (_e) {
      // fallback only.
    }
    return [];
  }

  /**
   * Resolve the subject a teacher is registered to teach. Prefers the
   * in-memory/persisted account store, then falls back to the DB. Returns an
   * empty string when the teacher has no explicit subject so callers can decide
   * how to treat an unscoped teacher.
   */
  async resolveTeacherSubject(teacherId?: string): Promise<string> {
    const id = String(teacherId || '').trim();
    if (!id) return '';

    const local = this.findTeacherById(id);
    if (local) return String(local.subject || '').trim();

    try {
      const res = await this.db.client.from('teachers').select('subject').eq('id', id);
      const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
      if (row) return String(row.subject || '').trim();
    } catch (_e) {
      // fallback only.
    }
    return '';
  }

  /**
   * Public accessor for the locally-stored teacher account (name, subject,
   * email, school and grades). Returns null when the teacher only exists in the
   * DB. Used by controllers to backfill profile details when the DB row is
   * missing (e.g. the grades column has not been migrated yet).
   */
  getLocalTeacher(teacherId?: string): {
    id: string;
    name?: string;
    subject?: string;
    gender?: string;
    email?: string;
    schoolId?: string;
    loginId?: string;
    grades: string[];
  } | null {
    const account = this.findTeacherById(String(teacherId || '').trim());
    if (!account) return null;
    return {
      id: account.teacherId,
      name: account.name,
      subject: account.subject,
      gender: account.gender,
      email: account.email,
      schoolId: account.schoolId,
      loginId: account.loginId,
      grades: normalizeGrades(account.grades)
    };
  }

  getLocalStudent(studentId: string): { studentId: string; name?: string; className?: string; schoolId?: string; loginId?: string; gender?: string } | null {
    const id = String(studentId || '').trim();
    for (const account of StudentAuthService.localAccounts.values()) {
      if (String(account.studentId || '').trim() === id) return account;
    }
    return null;
  }

  async createInvite(payload: {
    role: 'teacher' | 'student';
    schoolId: string;
    createdBy: string;
    teacherId?: string;
    expiresHours?: number;
  }) {
    const token = `inv-${randomUUID().replace(/-/g, '')}`;
    const expiresHours = Number(payload.expiresHours || 72);
    const rec: InviteRecord = {
      token,
      role: payload.role,
      schoolId: payload.schoolId,
      createdBy: payload.createdBy,
      teacherId: payload.teacherId,
      expiresAt: Date.now() + Math.max(1, expiresHours) * 60 * 60 * 1000,
      consumed: false,
      revoked: false
    };
    StudentAuthService.invites.set(token, rec);

    try {
      await this.db.client.from('registration_invites').insert([
        {
          token,
          role: rec.role,
          school_id: rec.schoolId,
          teacher_id: rec.teacherId || null,
          created_by: rec.createdBy,
          expires_at: new Date(rec.expiresAt).toISOString(),
          consumed: false,
          revoked: false,
          created_at: new Date().toISOString()
        }
      ]);
    } catch (e) {
      // local fallback only.
    }

    const webBase = process.env.WEB_BASE_URL || 'http://localhost:3001';
    return {
      ok: true,
      invite: {
        token,
        role: rec.role,
        expiresAt: new Date(rec.expiresAt).toISOString(),
        status: 'active',
        link: `${webBase}/?inviteToken=${encodeURIComponent(token)}`
      }
    };
  }

  async getInvite(tokenRaw: string) {
    const token = String(tokenRaw || '').trim();
    if (!token) return { ok: false, error: 'Invite token is required' };

    let rec = StudentAuthService.invites.get(token) || null;
    if (!rec) {
      try {
        const res = await this.db.client.from('registration_invites').select('*').eq('token', token);
        const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
        if (row) {
          rec = {
            token: row.token,
            role: row.role,
            schoolId: row.school_id,
            teacherId: row.teacher_id || undefined,
            createdBy: row.created_by,
            expiresAt: new Date(row.expires_at).getTime(),
            consumed: !!row.consumed,
            revoked: !!row.revoked,
            revokedAt: row.revoked_at ? new Date(row.revoked_at).getTime() : undefined,
            revokedBy: row.revoked_by || undefined
          } as InviteRecord;
          StudentAuthService.invites.set(token, rec);
        }
      } catch (e) {
        // fallback only.
      }
    }

    if (!rec) return { ok: false, error: 'Invite not found' };
    if (rec.revoked) return { ok: false, error: 'Invite revoked' };
    if (rec.consumed) return { ok: false, error: 'Invite already used' };
    if (Date.now() > rec.expiresAt) return { ok: false, error: 'Invite expired' };

    return {
      ok: true,
      invite: {
        token: rec.token,
        role: rec.role,
        schoolId: rec.schoolId,
        teacherId: rec.teacherId,
        expiresAt: new Date(rec.expiresAt).toISOString(),
        status: this.inviteStatus(rec)
      }
    };
  }

  async revokeInvite(tokenRaw: string, revokedBy: string) {
    const token = String(tokenRaw || '').trim();
    if (!token) return { ok: false, error: 'Invite token is required' };

    let rec = StudentAuthService.invites.get(token) || null;
    if (!rec) {
      try {
        const res = await this.db.client.from('registration_invites').select('*').eq('token', token);
        const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
        if (row) {
          rec = {
            token: row.token,
            role: row.role,
            schoolId: row.school_id,
            teacherId: row.teacher_id || undefined,
            createdBy: row.created_by,
            expiresAt: new Date(row.expires_at).getTime(),
            consumed: !!row.consumed,
            revoked: !!row.revoked,
            revokedAt: row.revoked_at ? new Date(row.revoked_at).getTime() : undefined,
            revokedBy: row.revoked_by || undefined
          } as InviteRecord;
        }
      } catch (e) {
        // fallback only
      }
    }

    if (!rec) return { ok: false, error: 'Invite not found' };
    if (rec.revoked) return { ok: false, error: 'Invite already revoked' };
    if (rec.consumed) return { ok: false, error: 'Invite already used' };

    const now = Date.now();
    const updated: InviteRecord = { ...rec, revoked: true, revokedAt: now, revokedBy: String(revokedBy || '').trim() || undefined } as InviteRecord;
    StudentAuthService.invites.set(token, updated);

    try {
      await this.db.client
        .from('registration_invites')
        .update({ revoked: true, revoked_at: new Date(now).toISOString(), revoked_by: revokedBy || null })
        .eq('token', token);
    } catch (e) {
      // ignore persistence update failure in local mode
    }

    return {
      ok: true,
      invite: {
        token: updated.token,
        role: updated.role,
        schoolId: updated.schoolId,
        teacherId: updated.teacherId,
        expiresAt: new Date(updated.expiresAt).toISOString(),
        status: 'revoked'
      }
    };
  }

  async resendInvite(tokenRaw: string, createdBy: string, expiresHours?: number) {
    const token = String(tokenRaw || '').trim();
    if (!token) return { ok: false, error: 'Invite token is required' };

    let rec = StudentAuthService.invites.get(token) || null;
    if (!rec) {
      try {
        const res = await this.db.client.from('registration_invites').select('*').eq('token', token);
        const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
        if (row) {
          rec = {
            token: row.token,
            role: row.role,
            schoolId: row.school_id,
            teacherId: row.teacher_id || undefined,
            createdBy: row.created_by,
            expiresAt: new Date(row.expires_at).getTime(),
            consumed: !!row.consumed,
            revoked: !!row.revoked,
            revokedAt: row.revoked_at ? new Date(row.revoked_at).getTime() : undefined,
            revokedBy: row.revoked_by || undefined
          } as InviteRecord;
        }
      } catch (e) {
        // fallback only
      }
    }

    if (!rec) return { ok: false, error: 'Invite not found' };
    if (rec.consumed) return { ok: false, error: 'Invite already used' };

    if (!rec.revoked) {
      await this.revokeInvite(token, createdBy);
    }

    return this.createInvite({
      role: rec.role,
      schoolId: rec.schoolId,
      teacherId: rec.teacherId,
      createdBy: String(createdBy || '').trim() || rec.createdBy,
      expiresHours: expiresHours || 72
    });
  }

  async acceptInvite(tokenRaw: string, details: any) {
    const inv = await this.getInvite(tokenRaw);
    if (!inv.ok) return inv;
    const rec = (inv as any).invite as { token: string; role: 'teacher' | 'student'; schoolId: string; teacherId?: string };

    if (rec.role === 'teacher') {
      const created = await this.registerTeacherBySchool({
        schoolId: rec.schoolId,
        name: details?.name,
        email: details?.email,
        subject: details?.subject,
        loginId: details?.loginId,
        password: details?.password,
        createdBy: rec.token
      });
      if (!created.ok) return created;
      StudentAuthService.invites.set(rec.token, {
        ...(StudentAuthService.invites.get(rec.token) as InviteRecord),
        consumed: true
      });
      try {
        await this.db.client.from('registration_invites').update({ consumed: true, consumed_at: new Date().toISOString() }).eq('token', rec.token);
      } catch (e) {
        // ignore persistence update failure in local mode
      }
      const login = await this.loginTeacher(details?.loginId, details?.password);
      return login;
    }

    // A school-issued student invite carries no teacher, so the class picked at
    // accept time decides which teacher the student is filed under.
    let teacherId = rec.teacherId;
    if (!teacherId) {
      try {
        const classTeachers = await this.listClassTeachers(rec.schoolId, String(details?.className || ''));
        if (classTeachers.length) teacherId = String(classTeachers[0].id || '') || undefined;
      } catch (_e) {
        /* optional */
      }
    }

    const student = await this.registerByTeacher({
      loginId: details?.loginId,
      password: details?.password,
      name: details?.name,
      className: details?.className,
      createdBy: rec.teacherId || rec.token,
      schoolId: rec.schoolId,
      teacherId
    });
    if (!student.ok) return student;

    StudentAuthService.invites.set(rec.token, {
      ...(StudentAuthService.invites.get(rec.token) as InviteRecord),
      consumed: true
    });
    try {
      await this.db.client.from('registration_invites').update({ consumed: true, consumed_at: new Date().toISOString() }).eq('token', rec.token);
    } catch (e) {
      // ignore persistence update failure in local mode
    }

    return this.loginStudent(details?.loginId, details?.password);
  }

  async listTeachersBySchool(
    schoolIdRaw: string,
    opts?: {
      q?: string;
      className?: string;
      page?: number;
      limit?: number;
    }
  ) {
    const schoolId = String(schoolIdRaw || '').trim();
    if (!schoolId) {
      return {
        teachers: [] as any[],
        pagination: { page: 1, limit: 10, total: 0, totalPages: 1 }
      };
    }

    const queryText = String(opts?.q || '').trim().toLowerCase();
    const classNameFilter = String(opts?.className || '').trim().toLowerCase();
    const hasPaging = opts?.page !== undefined || opts?.limit !== undefined || !!queryText;
    const page = Math.max(1, Number(opts?.page || 1));
    const limit = hasPaging
      ? Math.min(100, Math.max(1, Number(opts?.limit || 10)))
      : 500;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    try {
      let q = this.db.client.from('teachers').select('*', { count: 'exact' }).eq('school_id', schoolId);
      if (queryText) {
        q = q.or(`name.ilike.%${queryText}%,email.ilike.%${queryText}%,subject.ilike.%${queryText}%,login_id.ilike.%${queryText}%`);
      }
      const res = await q.order('created_at', { ascending: false });
      const rows = Array.isArray((res as any)?.data) ? (res as any).data : [];
      // Local grades fallback: when the `grades` column hasn't been migrated,
      // DB rows carry no grades, so fill them in from the local account store.
      const localTeachersById = new Map<string, TeacherAccount>();
      for (const t of StudentAuthService.teacherAccounts.values()) {
        if (t.schoolId === schoolId) localTeachersById.set(String(t.teacherId || ''), t);
      }

      const byId = new Map<string, any>();
      for (const r of rows) {
        const dbGrades = normalizeGrades(r.grades);
        const local = localTeachersById.get(String(r.id || ''));
        const profile = mergeAccountProfile(storedProfile(r), local);
        const grades = dbGrades.length ? dbGrades : normalizeGrades(local?.grades);
        byId.set(String(r.id || ''), {
          id: r.id,
          schoolId: r.school_id,
          name: r.name || 'Teacher',
          email: profile.email || null,
          phone: profile.phone || null,
          gender: profile.gender || null,
          dateOfBirth: profile.dateOfBirth || null,
          subject: r.subject || 'General',
          loginId: r.login_id || null,
          grades,
          createdAt: r.created_at || null
        });
      }

      // Merge in-memory accounts so teachers whose DB insert failed (e.g. the
      // grades column has not been migrated) are still listed and searchable.
      for (const t of StudentAuthService.teacherAccounts.values()) {
        if (String(t.schoolId || '').trim() !== schoolId) continue;
        const id = String(t.teacherId || '');
        if (byId.has(id)) continue;
        if (queryText) {
          const text = `${t.name || ''} ${t.email || ''} ${t.subject || ''} ${t.loginId || ''}`.toLowerCase();
          if (!text.includes(queryText)) continue;
        }
        byId.set(id, {
          id: t.teacherId,
          schoolId: t.schoolId,
          name: t.name || 'Teacher',
          email: t.email || null,
          phone: t.phone || null,
          gender: t.gender || null,
          dateOfBirth: t.dateOfBirth || null,
          subject: t.subject || 'General',
          loginId: t.loginId || null,
          grades: normalizeGrades(t.grades),
          createdAt: null
        });
      }

      const merged = Array.from(byId.values())
        .filter((t) => {
          if (!classNameFilter) return true;
          return (t.grades || []).some((g: string) => String(g).trim().toLowerCase() === classNameFilter);
        })
        .sort((a, b) => {
          const aTs = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const bTs = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          return bTs - aTs;
        });
      const total = merged.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const paged = merged.slice(from, from + limit);
      return {
        teachers: paged,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    } catch (e) {
      const locals = Array.from(StudentAuthService.teacherAccounts.values())
        .filter((t) => t.schoolId === schoolId)
        .filter((t) => {
          if (!queryText) return true;
          const text = `${t.name || ''} ${t.email || ''} ${t.subject || ''} ${t.loginId || ''}`.toLowerCase();
          return text.includes(queryText);
        })
        .filter((t) => {
          if (!classNameFilter) return true;
          return normalizeGrades(t.grades).some((g) => g.toLowerCase() === classNameFilter);
        })
        .map((t) => ({
          id: t.teacherId,
          schoolId: t.schoolId,
          name: t.name || 'Teacher',
          email: t.email || null,
          phone: t.phone || null,
          gender: t.gender || null,
          dateOfBirth: t.dateOfBirth || null,
          subject: t.subject || 'General',
          loginId: t.loginId,
          grades: normalizeGrades(t.grades),
          createdAt: null
        }));
      const total = locals.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const pagedLocals = locals.slice(from, from + limit);
      return {
        teachers: pagedLocals,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    }
  }

  async listStudentsByScope(
    scope: {
      schoolId?: string;
      teacherId?: string;
      grades?: string[];
      q?: string;
      className?: string;
      page?: number;
      limit?: number;
    }
  ) {
    const schoolId = String(scope.schoolId || '').trim();
    const teacherId = String(scope.teacherId || '').trim();
    const grades = normalizeGrades(scope.grades);
    const gradeSet = new Set(grades.map((g) => g.toLowerCase()));
    const scopeByGrades = gradeSet.size > 0 && !!schoolId;
    const queryText = String(scope.q || '').trim().toLowerCase();
    const classNameFilter = String(scope.className || '').trim().toLowerCase();
    // A bare className filter (no explicit page/limit — e.g. "assign this
    // homework to the whole class" or "list this class's students") means
    // "give me everyone in that class", not a paginated page — capping it at
    // the default page size of 10 would silently drop older students once a
    // school has 10+ more-recently-created students in any class. Only
    // paginate when the caller explicitly asked for a page/limit or a
    // free-text search.
    const hasPaging = scope.page !== undefined || scope.limit !== undefined || !!queryText;
    const page = Math.max(1, Number(scope.page || 1));
    const limit = hasPaging
      ? Math.min(100, Math.max(1, Number(scope.limit || 10)))
      : 500;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    const inGrades = (className: unknown, _rowTeacherId?: unknown) => {
      if (!gradeSet.size) return true;
      const cn = String(className || '').trim().toLowerCase();
      return gradeSet.has(cn);
    };

    try {
      let q = this.db.client.from('students').select('*', { count: 'exact' });
      if (scopeByGrades) q = q.eq('school_id', schoolId);
      else if (teacherId) q = q.eq('teacher_id', teacherId);
      else if (schoolId) q = q.eq('school_id', schoolId);
      if (queryText) {
        q = q.or(`name.ilike.%${queryText}%,full_name.ilike.%${queryText}%,class_name.ilike.%${queryText}%,class.ilike.%${queryText}%,grade.ilike.%${queryText}%`);
      }
      // Push the class filter into the query itself so the range/limit above
      // applies to the already-filtered set, not an unfiltered recency page.
      if (classNameFilter) {
        q = q.or(`class_name.ilike.${classNameFilter},class.ilike.${classNameFilter},grade.ilike.${classNameFilter}`);
      }
      const res = await q.order('created_at', { ascending: false }).range(from, to);
      const rowsRaw = Array.isArray((res as any)?.data) ? (res as any).data : [];
      const rows = rowsRaw
        .filter((r: any) => inGrades(r?.class_name ?? r?.class ?? r?.grade, r?.teacher_id))
        .filter((r: any) => (classNameFilter
          ? String(r?.class_name || r?.class || r?.grade || '').trim().toLowerCase() === classNameFilter
          : true));

      // Always merge in local-memory accounts so students registered locally
      // (but whose DB insert may have failed) are still included.
      const dbIds = new Set(rows.map((r: any) => String(r.id || '')));
      const localStudents = Array.from(StudentAuthService.localAccounts.values())
        .filter((s) => !dbIds.has(s.studentId)) // avoid duplicates already in DB rows
        .filter((s) => (scopeByGrades
          ? s.schoolId === schoolId && inGrades(s.className, s.teacherId)
          : teacherId ? s.teacherId === teacherId : true))
        .filter((s) => (!scopeByGrades && schoolId ? s.schoolId === schoolId : true))
        .filter((s) => {
          if (!queryText) return true;
          const text = `${s.name || ''} ${s.className || ''} ${s.loginId || ''}`.toLowerCase();
          return text.includes(queryText);
        })
        .filter((s) => {
          if (!classNameFilter) return true;
          return String(s.className || '').trim().toLowerCase() === classNameFilter;
        })
        .map((s) => ({
          id: s.studentId,
          schoolId: s.schoolId || null,
          teacherId: s.teacherId || null,
          name: s.name || 'Student',
          className: s.className || 'Class',
          loginId: s.loginId || null,
          email: s.email || null,
          phone: s.phone || null,
          gender: s.gender || null,
          dateOfBirth: s.dateOfBirth || null,
          createdAt: null
        }));

      // The login ID is what an admin has to hand back to a student after a
      // password reset, so carry it through from whichever store holds it.
      const localAccountsById = new Map<string, StudentAccount>();
      for (const s of StudentAuthService.localAccounts.values()) {
        localAccountsById.set(String(s.studentId || ''), s);
      }

      const dbStudents = rows.map((r: any) => ({
        id: r.id,
        schoolId: r.school_id || null,
        teacherId: r.teacher_id || null,
        name: r.name || r.full_name || 'Student',
        className: r.class_name || r.class || r.grade || 'Class',
        loginId: localAccountsById.get(String(r.id || ''))?.schoolId === r.school_id
          ? localAccountsById.get(String(r.id || ''))?.loginId || null : null,
        email: r.email || null,
        phone: r.phone || null,
        gender: r.gender || null,
        dateOfBirth: r.date_of_birth || null,
        createdAt: r.created_at || null
      }));

      const allStudents = [...dbStudents, ...localStudents];
      const total = allStudents.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const paged = allStudents.slice(from, from + limit);

      const accounts = await this.studentProfileRows(paged.map((student) => String(student.id || '')).filter(Boolean), schoolId);
      for (const student of paged) {
        const account = accounts.find((row) => row.student_id === student.id && row.school_id === student.schoolId);
        const candidate = this.findStudentById(student.id);
        const local = candidate?.schoolId === student.schoolId ? candidate : null;
        const profile = mergeAccountProfile(student, storedProfile(account), local);
        student.loginId = student.loginId || account?.login_id || null;
        student.phone = profile.phone || null;
        student.email = profile.email || null;
        student.gender = profile.gender || null;
        student.dateOfBirth = profile.dateOfBirth || null;
      }

      return {
        students: paged,
        pagination: { page, limit, total, totalPages }
      };
    } catch (e) {
      const locals = Array.from(StudentAuthService.localAccounts.values())
        .filter((s) => (scopeByGrades
          ? s.schoolId === schoolId && inGrades(s.className, s.teacherId)
          : teacherId ? s.teacherId === teacherId : true))
        .filter((s) => (!scopeByGrades && schoolId ? s.schoolId === schoolId : true))
        .filter((s) => {
          if (!queryText) return true;
          const text = `${s.name || ''} ${s.className || ''} ${s.loginId || ''}`.toLowerCase();
          return text.includes(queryText);
        })
        .filter((s) => {
          if (!classNameFilter) return true;
          return String(s.className || '').trim().toLowerCase() === classNameFilter;
        })
        .map((s) => ({
          id: s.studentId,
          schoolId: s.schoolId || null,
          teacherId: s.teacherId || null,
          name: s.name || 'Student',
          className: s.className || 'Class',
          loginId: s.loginId || null,
          email: s.email || null,
          phone: s.phone || null,
          gender: s.gender || null,
          dateOfBirth: s.dateOfBirth || null,
          createdAt: null
        }));
      const total = locals.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const pagedLocals = locals.slice(from, from + limit);
      return {
        students: pagedLocals,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    }
  }

  updateLocalStudentsClass(studentIds: string[], className: string, scope?: { schoolId?: string; teacherId?: string }) {
    const ids = new Set((Array.isArray(studentIds) ? studentIds : []).map((id) => String(id || '').trim()).filter(Boolean));
    const normalizedClassName = String(className || '').trim();
    if (!ids.size || !normalizedClassName) return 0;

    const schoolId = String(scope?.schoolId || '').trim();
    const teacherId = String(scope?.teacherId || '').trim();
    let updated = 0;

    for (const [loginId, account] of StudentAuthService.localAccounts.entries()) {
      if (!ids.has(String(account.studentId || '').trim())) continue;
      if (teacherId && String(account.teacherId || '').trim() !== teacherId) continue;
      if (!teacherId && schoolId && String(account.schoolId || '').trim() !== schoolId) continue;

      StudentAuthService.localAccounts.set(loginId, {
        ...account,
        className: normalizedClassName
      });
      updated += 1;
    }

    return updated;
  }

  async listInvitesByScope(scope: {
    schoolId?: string;
    teacherId?: string;
    role?: 'teacher' | 'student';
    q?: string;
    status?: 'all' | 'active' | 'used' | 'revoked' | 'expired';
    page?: number;
    limit?: number;
  }) {
    const schoolId = String(scope.schoolId || '').trim();
    const teacherId = String(scope.teacherId || '').trim();
    const role = scope.role;
    const queryText = String(scope.q || '').trim().toLowerCase();
    const status = String(scope.status || 'all').trim().toLowerCase() as 'all' | 'active' | 'used' | 'revoked' | 'expired';
    const hasPaging = scope.page !== undefined || scope.limit !== undefined;
    const page = Math.max(1, Number(scope.page || 1));
    const limit = Math.min(100, Math.max(1, Number(scope.limit || (hasPaging ? 10 : 500))));
    const from = (page - 1) * limit;
    const to = from + limit - 1;
    const nowIso = new Date().toISOString();

    try {
      let q = this.db.client.from('registration_invites').select('*', { count: 'exact' });
      if (schoolId) q = q.eq('school_id', schoolId);
      if (teacherId) q = q.eq('teacher_id', teacherId);
      if (role) q = q.eq('role', role);
      if (queryText) q = q.ilike('token', `%${queryText}%`);

      if (status === 'used') {
        q = q.eq('consumed', true);
      } else if (status === 'revoked') {
        q = q.eq('revoked', true);
      } else if (status === 'active') {
        q = q.eq('consumed', false).eq('revoked', false).gt('expires_at', nowIso);
      } else if (status === 'expired') {
        q = q.eq('consumed', false).eq('revoked', false).lte('expires_at', nowIso);
      }

      const res = await q.order('created_at', { ascending: false }).range(from, to);
      const rows = Array.isArray((res as any)?.data) ? (res as any).data : [];
      const total = Number((res as any)?.count || rows.length);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      return {
        invites: rows.map((r: any) => ({
          token: r.token,
          role: r.role,
          schoolId: r.school_id,
          teacherId: r.teacher_id || null,
          expiresAt: r.expires_at || null,
          consumed: !!r.consumed,
          revoked: !!r.revoked,
          revokedAt: r.revoked_at || null,
          createdAt: r.created_at || null,
          status: this.inviteStatus(r),
          link: `${process.env.WEB_BASE_URL || 'http://localhost:3001'}/?inviteToken=${encodeURIComponent(r.token)}`
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    } catch (e) {
      const locals = Array.from(StudentAuthService.invites.values())
        .filter((i) => (schoolId ? i.schoolId === schoolId : true))
        .filter((i) => (teacherId ? i.teacherId === teacherId : true))
        .filter((i) => (role ? i.role === role : true))
        .filter((i) => {
          if (!queryText) return true;
          return `${i.token} ${i.role}`.toLowerCase().includes(queryText);
        })
        .filter((i) => (status === 'all' ? true : this.inviteStatus(i) === status));

      const total = locals.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const pagedLocals = locals.slice(from, from + limit)
        .map((i) => ({
          token: i.token,
          role: i.role,
          schoolId: i.schoolId,
          teacherId: i.teacherId || null,
          expiresAt: new Date(i.expiresAt).toISOString(),
          consumed: i.consumed,
          revoked: !!i.revoked,
          revokedAt: i.revokedAt ? new Date(i.revokedAt).toISOString() : null,
          createdAt: null,
          status: this.inviteStatus(i),
          link: `${process.env.WEB_BASE_URL || 'http://localhost:3001'}/?inviteToken=${encodeURIComponent(i.token)}`
        }));
      return {
        invites: pagedLocals,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    }
  }

  async registerByTeacher(payload: {
    loginId: string;
    password: string;
    name: string;
    className?: string;
    studentId?: string;
    createdBy?: string;
    schoolId?: string;
    teacherId?: string;
    gender?: string;
    dateOfBirth?: string;
    phone?: string;
    email?: string;
  }, verifyContact?: () => Promise<unknown>) {
    const loginId = normalizeLoginId(payload.loginId);
    const password = String(payload.password || '');
    const name = String(payload.name || '').trim();
    const className = String(payload.className || '').trim() || 'Class';
    const gender = String(payload.gender || '').trim().toLowerCase() || null;
    const dateOfBirth = String(payload.dateOfBirth || '').trim() || null;
    const phone = String(payload.phone || '').trim() || null;
    const email = String(payload.email || '').trim().toLowerCase() || null;

    if (!loginId || !password || !name) {
      return { ok: false as const, error: 'loginId, password and name are required', code: undefined };
    }

    return this.withRegistrationLock(`student-login:${loginId}`, () =>
      this.createStudentRegistration({ ...payload, loginId, password, name, className, gender, dateOfBirth, phone, email }, verifyContact));
  }

  private async createStudentRegistration(payload: {
    loginId: string; password: string; name: string; className: string; gender: string | null;
    dateOfBirth: string | null; phone: string | null; email: string | null;
    studentId?: string; schoolId?: string; teacherId?: string; createdBy?: string;
  }, verifyContact?: () => Promise<unknown>) {
    const { loginId, password, name, className, gender, dateOfBirth, phone, email } = payload;
    try {
      if (this.findLocal(loginId) || await this.registrationValueExists('student_accounts', 'login_id', loginId)) {
        return { ok: false, error: loginIdConflict('student'), code: 'REGISTRATION_CONFLICT' };
      }
    } catch (_error) {
      Logger.error('Unable to check student registration availability.', 'StudentAuth');
      throw new ServiceUnavailableException('Could not check student registration. Please try again.');
    }
    await verifyContact?.();
    const studentId = payload.studentId || randomUUID();
    const passwordSalt = randomBytes(12).toString('hex');
    const passwordHash = this.hashPassword(password, passwordSalt);

    const account: StudentAccount = {
      studentId,
      loginId,
      passwordSalt,
      passwordHash,
      name,
      className,
      schoolId: payload.schoolId,
      teacherId: payload.teacherId,
      gender: gender || undefined,
      dateOfBirth: dateOfBirth || undefined,
      phone: phone || undefined,
      email: email || undefined
    };

    try {
      await this.db.client.from('students').insert([
        {
          id: studentId,
          name,
          class_name: className,
          gender,
          date_of_birth: dateOfBirth,
          phone,
          email,
          school_id: payload.schoolId || null,
          teacher_id: payload.teacherId || null,
          created_by: payload.createdBy || null
        }
      ]);
    } catch (e) {
      // Ignore if students table has constraints or is unavailable.
    }
    // Supabase reports constraint problems as a returned error rather than a
    // throw, so verify the row actually landed and repair it if it did not.
    // Without this the student would exist only locally and would silently miss
    // out on class-scoped content.
    const rosterSaved = await this.ensureStudentRowInDb({
      studentId,
      name,
      className,
      schoolId: payload.schoolId,
      teacherId: payload.teacherId,
      createdBy: payload.createdBy
    });
    if (!rosterSaved) return { ok: false, error: 'Could not save the student roster entry. Please try again.' };

    let writeError: { code?: string; message?: string } | null;
    try {
      const { error } = await this.db.client
        .from('student_accounts')
        .insert([
          {
            student_id: studentId,
            login_id: loginId,
            password_salt: passwordSalt,
            password_hash: passwordHash,
            name,
            gender,
            date_of_birth: dateOfBirth,
            phone,
            email,
            class_name: className,
            school_id: payload.schoolId || null,
            teacher_id: payload.teacherId || null,
            created_by: payload.createdBy || null,
            created_at: new Date().toISOString()
          }
        ]);
      writeError = error;
    } catch (_error) {
      Logger.error('Unable to confirm student registration.', 'StudentAuth');
      return { ok: false, error: 'Could not confirm the student account. Check the roster before retrying.' };
    }
    if (writeError) {
      if (!payload.studentId) {
        try {
          const { error } = await this.db.client.from('students').delete().eq('id', studentId);
          if (error) throw error;
        } catch (_cleanupError) {
          Logger.error('Unable to remove the roster entry after student registration failed.', 'StudentAuth');
        }
      }
      if (writeError.code === '23505' && writeError.message?.includes('uq_student_accounts_login_id_lower')) {
        return { ok: false, error: loginIdConflict('student'), code: 'REGISTRATION_CONFLICT' };
      }
      Logger.error('Unable to save student registration.', 'StudentAuth');
      return { ok: false, error: 'Could not save the student account. Please try again.' };
    }
    this.remember(account);

    return {
      ok: true,
      student: {
        id: studentId,
        loginId,
        name,
        className,
        dateOfBirth: dateOfBirth || null,
        phone: phone || null,
        email: email || null
      }
    };
  }

  // ─── school-admin student management ────────────────────────────────────────
  // Student accounts are owned by the school, not by an individual teacher, so
  // these mirror the teacher-management methods above: register, edit, reset the
  // password and delete, all scoped to the caller's school.

  private findStudentById(studentId: string): StudentAccount | null {
    const id = String(studentId || '').trim();
    if (!id) return null;
    for (const account of StudentAuthService.localAccounts.values()) {
      if (String(account.studentId || '').trim() === id) return account;
    }
    return null;
  }

  private removeStudentAccount(studentId: string) {
    const id = String(studentId || '').trim();
    for (const [loginId, account] of StudentAuthService.localAccounts.entries()) {
      if (String(account.studentId || '').trim() === id) {
        StudentAuthService.localAccounts.delete(loginId);
      }
    }
    this.persistStudentAccounts();
  }

  private async studentProfileRows(studentIds: string[], schoolId?: string): Promise<StudentProfileRow[]> {
    if (!studentIds.length) return [];
    try {
      let query = this.db.client.from('student_accounts')
        .select('student_id, school_id, login_id, phone, email, gender, date_of_birth').in('student_id', studentIds);
      if (schoolId) query = query.eq('school_id', schoolId);
      const result = await query;
      if (result?.error) throw new Error('Student account profile query failed');
      return Array.isArray(result?.data) ? result.data : [];
    } catch (_e) {
      Logger.warn('Unable to read student account profiles; using roster and local registration details where available.', 'StudentAuth');
      return [];
    }
  }

  /**
   * Resolve a student for admin operations from whichever store has them —
   * the local account file, `student_accounts` or the `students` roster. A
   * student created before the local store existed only has a `students` row,
   * and must still be editable.
   */
  private async loadStudentForSchool(studentId: string, schoolId: string): Promise<{
    id: string;
    schoolId: string;
    name: string;
    className: string;
    teacherId: string;
    loginId: string;
    phone?: string;
    email?: string;
    gender?: string;
    dateOfBirth?: string;
    local: StudentAccount | null;
  } | null> {
    const id = String(studentId || '').trim();
    const sid = String(schoolId || '').trim();
    if (!id || !sid) return null;

    const candidate = this.findStudentById(id);
    const local = candidate?.schoolId === sid ? candidate : null;
    let row: (StoredProfileFields & {
      school_id: string; name?: string; full_name?: string; class_name?: string;
      class?: string; grade?: string; teacher_id?: string;
    }) | null = null;
    try {
      const res = await this.db.client.from('students').select('*').eq('id', id).eq('school_id', sid).limit(1);
      if (res?.error) throw new Error('Student profile query failed');
      const found = Array.isArray(res?.data) ? res.data[0] : null;
      if (found?.school_id === sid) row = found;
    } catch (_e) {
      Logger.warn('Unable to read the student profile; using the local registration record where available.', 'StudentAuth');
    }
    if (!row && !local) return null;
    const accounts = await this.studentProfileRows([id], sid);
    const account = accounts.find((entry) => entry.student_id === id && entry.school_id === sid);
    return {
      id,
      schoolId: sid,
      name: local?.name || row?.name || row?.full_name || 'Student',
      className: local?.className || row?.class_name || row?.class || row?.grade || '',
      teacherId: local ? local.teacherId || '' : row?.teacher_id || '',
      loginId: local?.loginId || account?.login_id || '',
      ...mergeAccountProfile(storedProfile(row), storedProfile(account), local),
      local
    };
  }

  async registerStudentBySchool(payload: {
    schoolId: string;
    name: string;
    className: string;
    loginId: string;
    password: string;
    gender?: string;
    dateOfBirth?: string;
    phone?: string;
    email?: string;
    createdBy?: string;
  }, verifyContact?: () => Promise<unknown>) {
    const schoolId = String(payload.schoolId || '').trim();
    const className = String(payload.className || '').trim();
    if (!schoolId) return { ok: false as const, error: 'schoolId is required', code: undefined };
    if (!className) return { ok: false as const, error: 'Class is required', code: undefined };
    if (String(payload.password || '').length < 8) {
      return { ok: false as const, error: 'Password must be at least 8 characters long', code: undefined };
    }

    // File the student under the class teacher when there is exactly one, so
    // teacher-scoped views keep working. The class is what actually drives the
    // student's content, so no teacher is not an error.
    let teacherId: string | undefined;
    try {
      const classTeachers = await this.listClassTeachers(schoolId, className);
      if (classTeachers.length) teacherId = String(classTeachers[0].id || '') || undefined;
    } catch (_e) {
      /* optional */
    }

    return this.registerByTeacher({
      loginId: payload.loginId,
      password: payload.password,
      name: payload.name,
      className,
      schoolId,
      teacherId,
      gender: payload.gender,
      dateOfBirth: payload.dateOfBirth,
      phone: payload.phone,
      email: payload.email,
      createdBy: payload.createdBy
    }, verifyContact);
  }

  async schoolAccountContact(schoolId: string, role: 'teacher' | 'student', id: string) {
    const account = role === 'teacher'
      ? await this.loadTeacherAccount(id)
      : await this.loadStudentForSchool(id, schoolId);
    if (!account || account.schoolId !== schoolId) throw new ForbiddenException('Account not found in this school.');
    return { phone: account.phone || '', email: account.email || '' };
  }

  async updateStudentBySchool(payload: {
    schoolId: string;
    studentId: string;
    name?: string;
    className?: string;
    phone?: string;
    email?: string;
    gender?: string;
    dateOfBirth?: string;
  }) {
    const schoolId = String(payload.schoolId || '').trim();
    const studentId = String(payload.studentId || '').trim();
    if (!schoolId || !studentId) return { ok: false, error: 'schoolId and studentId are required' };

    const existing = await this.loadStudentForSchool(studentId, schoolId);
    if (!existing) return { ok: false, error: 'Student not found in this school' };

    const name = payload.name !== undefined ? String(payload.name || '').trim() : existing.name;
    const className = payload.className !== undefined
      ? String(payload.className || '').trim()
      : existing.className;
    if (!name) return { ok: false, error: 'Name is required' };
    if (!className) return { ok: false, error: 'Class is required' };
    const profile = normalizeProfileFields(payload);

    // Moving a student to another class must re-point them at that class's
    // teacher, otherwise teacher-scoped views keep the student in the old class.
    let teacherId = existing.teacherId;
    if (className.toLowerCase() !== String(existing.className || '').toLowerCase()) {
      teacherId = '';
      try {
        const classTeachers = await this.listClassTeachers(schoolId, className);
        if (classTeachers.length) teacherId = String(classTeachers[0].id || '');
      } catch (_e) {
        /* optional */
      }
    }

    try {
      const roster = await this.db.client
        .from('students')
        .update({ name, class_name: className, teacher_id: teacherId || null, ...profileColumns(profile) })
        .eq('id', studentId).eq('school_id', schoolId);
      if (roster?.error) throw new Error('Student roster update failed');
    } catch (_e) {
      if (Object.keys(profile).length && process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)) {
        console.error('Student profile update could not be persisted.');
        return { ok: false, error: 'Could not save student profile. Check the profile migrations and try again.' };
      }
      console.warn('Student update using the local account fallback.');
    }
    try {
      const account = await this.db.client
        .from('student_accounts')
        .update({ name, class_name: className, teacher_id: teacherId || null, ...profileColumns(profile) })
        .eq('student_id', studentId).eq('school_id', schoolId);
      if (account?.error) throw new Error('Student account update failed');
    } catch (_e) {
      if (Object.keys(profile).length && process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)) {
        console.error('Student login profile update could not be persisted.');
        return { ok: false, error: 'The roster was updated, but the login profile could not be saved. Please retry and verify changed contacts again.' };
      }
      console.warn('Student login profile using the local account fallback.');
    }
    if (existing.local) {
      this.remember({ ...existing.local, ...profile, name, className, teacherId: teacherId || undefined });
    }

    return {
      ok: true,
      student: { id: studentId, schoolId, name, className, teacherId: teacherId || null, loginId: existing.loginId,
        phone: profile.phone ?? existing.phone ?? null, email: profile.email ?? existing.email ?? null,
        gender: profile.gender ?? existing.gender ?? null, dateOfBirth: profile.dateOfBirth ?? existing.dateOfBirth ?? null }
    };
  }

  async resetStudentPassword(payload: { schoolId: string; studentId: string; password: string }) {
    const schoolId = String(payload.schoolId || '').trim();
    const studentId = String(payload.studentId || '').trim();
    const password = String(payload.password || '');
    if (!schoolId || !studentId) return { ok: false, error: 'schoolId and studentId are required' };
    if (password.length < 8) return { ok: false, error: 'Password must be at least 8 characters long' };

    const existing = await this.loadStudentForSchool(studentId, schoolId);
    if (!existing) return { ok: false, error: 'Student not found in this school' };
    if (!existing.loginId) return { ok: false, error: 'This student has no login account to reset' };

    const passwordSalt = randomBytes(12).toString('hex');
    const passwordHash = this.hashPassword(password, passwordSalt);

    if (existing.local) {
      this.remember({ ...existing.local, passwordSalt, passwordHash });
    } else {
      this.remember({
        studentId,
        loginId: existing.loginId,
        passwordSalt,
        passwordHash,
        name: existing.name,
        className: existing.className,
        schoolId,
        teacherId: existing.teacherId || undefined,
        phone: existing.phone,
        email: existing.email,
        gender: existing.gender,
        dateOfBirth: existing.dateOfBirth
      });
    }

    try {
      await this.db.client
        .from('student_accounts')
        .update({ password_salt: passwordSalt, password_hash: passwordHash })
        .eq('student_id', studentId);
    } catch (_e) {
      /* local store remains the fallback */
    }

    return { ok: true, student: { id: studentId, loginId: existing.loginId } };
  }

  async deleteStudentBySchool(payload: { schoolId: string; studentId: string }) {
    const schoolId = String(payload.schoolId || '').trim();
    const studentId = String(payload.studentId || '').trim();
    if (!schoolId || !studentId) return { ok: false, error: 'schoolId and studentId are required' };

    const existing = await this.loadStudentForSchool(studentId, schoolId);
    if (!existing) return { ok: false, error: 'Student not found in this school' };

    const leaveDeletion = await this.db.client.from('student_leave_requests').delete()
      .eq('school_id', schoolId).eq('student_id', studentId);
    if (leaveDeletion.error && leaveDeletion.error.code !== '42P01') {
      Logger.error('Unable to remove student leave requests.', 'StudentAuth');
      throw new ServiceUnavailableException('Could not delete the student. Please try again.');
    }

    this.removeStudentAccount(studentId);

    // Everything keyed off the student, removed newest-dependency first so no
    // orphan rows are left pointing at a student that no longer exists.
    const derived = [
      'orchard_reviews',
      'chapter_growth',
      'orchard_activity',
      'orchard_trees',
      'orchard_profile',
      'student_lesson_progress',
      'messages',
      'homework',
      'test_attempts',
      'progress_metrics',
      'student_accounts'
    ];
    for (const table of derived) {
      try {
        await this.db.client.from(table).delete().eq('student_id', studentId);
      } catch (_e) {
        /* table may not exist in this deployment */
      }
    }
    try {
      await this.db.client.from('students').delete().eq('id', studentId);
    } catch (_e) {
      /* local store already dropped the account */
    }

    return { ok: true, student: { id: studentId, name: existing.name, className: existing.className } };
  }

  /**
   * Resolve a teacher/student by login ID for self-service password recovery,
   * gathering every registered contact and current credential without
   * changing the cached login records.
   */
  async findPasswordResetAccount(role: 'teacher' | 'student' | 'school', loginIdRaw: unknown): Promise<PasswordResetAccount | null> {
    const loginId = String(loginIdRaw || '').trim().toLowerCase();
    if (!loginId || loginId.length > 254) return null;
    if (role === 'school') return this.findSchoolPasswordResetAccount(loginId);
    const table = role === 'teacher' ? 'teachers' : 'student_accounts';
    let row: any = null;
    try {
      const res: any = await this.db.client.from(table).select('*').eq('login_id', loginId).limit(1);
      if (!res?.error && Array.isArray(res?.data)) row = res.data[0] || null;
    } catch (_e) {
      /* local store remains the fallback */
    }

    if (role === 'teacher') {
      const local = this.findTeacher(loginId);
      if (local && row && (String(row.id) !== String(local.teacherId) || row.school_id !== local.schoolId)) row = null;
      if (!local && !row) return null;
      return {
        role,
        accountId: String(local?.teacherId || row.id),
        schoolId: String(local?.schoolId || row?.school_id || ''),
        loginId: local?.loginId || row.login_id,
        phones: resetPhones([row?.phone, local?.phone]),
        emails: resetEmails([row?.email, local?.email], loginId),
        credentials: [local, row && { passwordSalt: row.password_salt, passwordHash: row.password_hash }]
          .filter((entry): entry is { passwordSalt: string; passwordHash: string } => !!entry?.passwordSalt && !!entry?.passwordHash)
          .map((entry) => ({ salt: entry.passwordSalt, hash: entry.passwordHash }))
      };
    }

    const local = this.findLocal(loginId);
    if (local && row && (String(row.student_id) !== String(local.studentId) || (local.schoolId && row.school_id !== local.schoolId))) row = null;
    if (!local && !row) return null;
    const studentId = String(local?.studentId || row.student_id);
    const schoolId = String(local?.schoolId || row?.school_id || '');
    const profile = schoolId ? await this.loadStudentForSchool(studentId, schoolId) : null;
    return {
      role,
      accountId: studentId,
      schoolId,
      loginId: local?.loginId || row.login_id,
      phones: resetPhones([profile?.phone, row?.phone, local?.phone]),
      emails: resetEmails([profile?.email, row?.email, local?.email], loginId),
      credentials: [local, row && { passwordSalt: row.password_salt, passwordHash: row.password_hash }]
        .filter((entry): entry is { passwordSalt: string; passwordHash: string } => !!entry?.passwordSalt && !!entry?.passwordHash)
        .map((entry) => ({ salt: entry.passwordSalt, hash: entry.passwordHash }))
    };
  }

  isCurrentPassword(account: PasswordResetAccount, password: string) {
    return account.credentials.some((entry) => this.hashPassword(password, entry.salt) === entry.hash);
  }

  // School admins log in with their school email, which is also their recovery email.
  private async findSchoolPasswordResetAccount(email: string): Promise<PasswordResetAccount | null> {
    let row: any = null;
    try {
      const res: any = await this.db.client.from('schools').select('*').eq('email', email).limit(1);
      if (!res?.error && Array.isArray(res?.data)) row = res.data[0] || null;
    } catch (_e) {
      /* local store remains the fallback */
    }
    const local = this.findSchoolByEmail(email);
    if (local && row && String(row.id) !== String(local.schoolId)) row = null;
    if (!local && !row) return null;
    const schoolId = String(local?.schoolId || row.id);
    return {
      role: 'school',
      accountId: schoolId,
      schoolId,
      loginId: email,
      phones: resetPhones([row?.phone, local?.phone]),
      emails: resetEmails([email], email),
      credentials: [local, row && { passwordSalt: row.password_salt, passwordHash: row.password_hash }]
        .filter((entry): entry is { passwordSalt: string; passwordHash: string } => !!entry?.passwordSalt && !!entry?.passwordHash)
        .map((entry) => ({ salt: entry.passwordSalt, hash: entry.passwordHash }))
    };
  }

  private async resetSchoolPassword(account: PasswordResetAccount, password: string) {
    const passwordSalt = randomBytes(12).toString('hex');
    const passwordHash = this.hashPassword(password, passwordSalt);
    let saved = false;
    try {
      const res: any = await this.db.client.from('schools')
        .update({ password_salt: passwordSalt, password_hash: passwordHash })
        .eq('id', account.schoolId);
      saved = !res?.error;
    } catch (_e) {
      saved = false;
    }
    if (!saved && process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)) {
      return { ok: false, error: 'Could not save the new password. Please try again.' };
    }
    const local = this.findSchoolByEmail(account.loginId);
    if (local && local.schoolId === account.schoolId) this.rememberSchool({ ...local, passwordSalt, passwordHash });
    return { ok: true };
  }

  async applyPasswordReset(account: PasswordResetAccount, password: string) {
    if (!account.schoolId) return { ok: false, error: 'This account is not linked to a school. Please contact your school admin.' };
    if (account.role === 'school') return this.resetSchoolPassword(account, password);
    return account.role === 'teacher'
      ? this.resetTeacherPassword({ schoolId: account.schoolId, teacherId: account.accountId, password })
      : this.resetStudentPassword({ schoolId: account.schoolId, studentId: account.accountId, password });
  }

  async loginStudent(loginIdRaw: string, passwordRaw: string) {
    const loginId = String(loginIdRaw || '').trim().toLowerCase();
    const password = String(passwordRaw || '');
    if (!loginId || !password) return { ok: false, error: 'loginId and password are required' };

    let account = this.findLocal(loginId);

    if (!account) {
      try {
        const res = await this.db.client.from('student_accounts').select('*').eq('login_id', loginId).limit(1);
        const row = Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
        if (row) {
          account = {
            studentId: row.student_id,
            loginId: row.login_id,
            passwordSalt: row.password_salt,
            passwordHash: row.password_hash,
            name: row.name,
            className: row.class_name,
            schoolId: row.school_id,
            teacherId: row.teacher_id,
            phone: row.phone || undefined,
            email: row.email || undefined,
            gender: row.gender || undefined,
            dateOfBirth: row.date_of_birth || undefined
          };
          this.remember(account);
        }
      } catch (e) {
        // Fall through to local-only auth.
      }
    }

    if (!account) return { ok: false, error: 'Account not found. Please contact your teacher.' };

    const computed = this.hashPassword(password, account.passwordSalt);
    if (computed !== account.passwordHash) {
      return { ok: false, error: 'Invalid password' };
    }

    let name = account.name || 'Student';
    let className = account.className || 'Class';
    try {
      const student = await this.db.client.from('students').select('*').eq('id', account.studentId).limit(1);
      const row = Array.isArray((student as any)?.data) ? (student as any).data[0] : null;
      if (row) {
        name = row.name || row.full_name || name;
        className = row.class_name || row.grade || className;
      }
    } catch (e) {
      // Keep account fallback values.
    }

    const token = this.makeToken(account.studentId);
    return {
      ok: true,
      token,
      role: 'student',
      student: {
        id: account.studentId,
        loginId: account.loginId,
        name,
        className,
        schoolId: account.schoolId || null,
        teacherId: account.teacherId || null
      }
    };
  }
}
