import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { randomUUID } from 'crypto';
import { SupabaseService } from '../supabase.service';
import { CurriculumMaterialCache } from '../shared/curriculum-material-cache';
import { EmbeddingsService } from '../embeddings/embeddings.service';
import { FlashcardsService } from '../games/flashcards.service';
import { QuizRushService } from '../games/quiz-rush.service';
import { LlmService } from '../llm/llm.service';
import { normalizeGrades } from '../auth/student-auth.service';
import { decodeMultiLessonPdf, readMultiLessonPdf, validatePdfUnits, splitPdfUnits, PdfSourcePage, PdfUnit } from './multi-lesson-pdf';
import { describePdfVisuals } from './pdf-visuals';
import { nativeTeachingPages } from './native-pdf';
import { PDF_MAX_BYTES } from './pdf-transfer';
import { assertManagedUnitAccess, curriculumKey, curriculumRows, isManagedUnit, managedSchoolUnits, syllabusKey, ManagedUnit } from './curriculum-scope';
import { cachedMasteryTemplate, MasteryPlan, prepareMasteryTemplate } from '../chat/mastery-path';
import { warmQuestionBanks } from '../chat/mastery-question-bank';
import { extractQuestionBank, isScannedQuestionBankPage, listQuestionBanks as readQuestionBanks, ownerQuestionBanks, QuestionBankPage, QuestionBankRow, questionBankTextPages, readScannedQuestionBankPages } from './question-bank';
import { BankSection, matchQuestionBankSections } from './question-bank-split';

type VisibilityInput = {
  teacherId: string;
  lessonId: string;
  classNames: string[];
  isVisible?: boolean;
};

type LessonCreateInput = {
  teacherId: string;
  subject: string;
  title: string;
  description?: string;
  className?: string;
  orderIndex?: number;
  isActive?: boolean;
  visibleClassNames?: string[];
};

type AdminLessonCreateInput = Omit<LessonCreateInput, 'teacherId'> & {
  schoolId: string;
  teacherId: string;
};

type UploadInput = {
  teacherId: string;
  lessonId: string;
  fileName: string;
  data?: string;
  filePath?: string;
  mimeType?: string;
  schoolId?: string;
  managed?: boolean;
};

type AdminUploadInput = Omit<UploadInput, 'teacherId'> & {
  schoolId: string;
};

type OwnerTarget = { column: 'curriculum_syllabus' | 'curriculum_school_id'; value: string };
type PdfImportInput = { schoolId: string; teacherId: string; subject: string; className: string; fileName: string; data?: string; filePath?: string; owner?: { id: string; target: OwnerTarget } };
type PdfImportResult = { lessons: Array<{ id: string; title: string; order_index: number }>; lessonCount: number };
type PdfImportPreview = {
  input: Omit<PdfImportInput, 'data' | 'filePath'>;
  sourcePath: string;
  pages: PdfSourcePage[];
  units: PdfUnit[];
  fingerprint: string;
  firstNumber: number;
  expiresAt: number;
  publishing: boolean;
  result?: PdfImportResult;
};
type BankImportInput = { ownerId: string; target: OwnerTarget; subject: string; className: string };
type BankImportResult = { banks: Array<BankSection & { id: string; questionCount: number }> };
type BankImportPreview = {
  ownerId: string; expiresAt: number; result?: BankImportResult;
  staged: { input: BankImportInput; sourcePath: string; sections: BankSection[]; pages: QuestionBankPage[] } | null;
};
const BANK_PREVIEW_MS = 15 * 60_000;

@Injectable()
export class CurriculumService {
  private readonly pdfImportPreviews = new Map<string, PdfImportPreview>();
  private readonly pdfImportScopes = new Set<string>();
  private readonly bankImportPreviews = new Map<string, BankImportPreview>();
  private pdfAnalysisCount = 0;
  private pdfProcessing = false;

  async withPdfProcessing<T>(operation: () => Promise<T>): Promise<T> {
    if (this.pdfProcessing) throw new ServiceUnavailableException('Another PDF is being processed. Please retry after it finishes.');
    this.pdfProcessing = true;
    try { return await operation(); }
    finally { this.pdfProcessing = false; }
  }

  constructor(
    private readonly db: SupabaseService,
    private readonly embeddings: EmbeddingsService,
    private readonly flashcards: FlashcardsService,
    private readonly quizRush: QuizRushService,
    private readonly llm: LlmService,
    private readonly materials: CurriculumMaterialCache = new CurriculumMaterialCache()
  ) {}

  private normalizeClassNames(value: any): string[] {
    const list = Array.isArray(value) ? value : (value ? [value] : []);
    return Array.from(new Set(
      list
        .map((item) => String(item || '').trim())
        .filter(Boolean)
    ));
  }

  private safeFileName(fileName: string, fallback = 'curriculum-document') {
    const raw = String(fileName || '').trim() || fallback;
    const base = path.basename(raw, path.extname(raw)).replace(/[^a-z0-9-_]+/gi, '_').slice(0, 60) || fallback;
    const ext = path.extname(raw).replace(/[^.a-z0-9]+/gi, '').toLowerCase() || '.pdf';
    return `${base}-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
  }

  private savePdfUpload(payload: UploadInput, buffer?: Buffer) {
    const fileName = this.safeFileName(payload.fileName, 'lesson-pdf');
    const uploadDir = path.join(process.cwd(), 'local-data', ...(payload.managed ? ['owner-curriculum'] : ['uploads', 'curriculum']));
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    const fullPath = path.join(uploadDir, fileName);
    if (buffer) {
      fs.writeFileSync(fullPath, buffer);
    } else if (payload.filePath) {
      if (fs.statSync(payload.filePath).size > PDF_MAX_BYTES) throw new Error('Choose a PDF no larger than 100 MB.');
      fs.copyFileSync(payload.filePath, fullPath);
    } else {
      const dataRaw = String(payload.data || '').trim();
      if (!dataRaw) throw new Error('Missing upload data');
      const buffer = payload.mimeType === 'text/plain'
        ? Buffer.from(dataRaw.replace(/^data:[^;]+;base64,/, ''), 'base64')
        : decodeMultiLessonPdf(dataRaw);
      fs.writeFileSync(fullPath, buffer);
    }
    return { fileName, fullPath, relativeUrl: `${payload.managed ? '/owner-curriculum/' : '/uploads/curriculum/'}${fileName}` };
  }

  private normalizeExtractedText(text: string) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private async extractPdfPages(buffer: Buffer): Promise<{ pages: Array<{ pageNumber: number; text: string }>; pageCount: number }> {
    const source = await readMultiLessonPdf(buffer);
    return { pages: await describePdfVisuals(buffer, await nativeTeachingPages(buffer, source), this.llm), pageCount: source.length };
  }

  private async extractQuestionBankPdfPages(buffer: Buffer, source?: PdfSourcePage[]): Promise<QuestionBankPage[]> {
    source ??= await readMultiLessonPdf(buffer, { allowImageOnly: true });
    const scanned = source.filter(isScannedQuestionBankPage);
    if (!scanned.length) {
      return describePdfVisuals(buffer, await nativeTeachingPages(buffer, source), this.llm);
    }
    const other = source.filter((page) => !isScannedQuestionBankPage(page));
    const existing = await describePdfVisuals(buffer, await nativeTeachingPages(buffer, other), this.llm);
    const recovered = await readScannedQuestionBankPages(buffer, scanned, this.llm);
    return [...existing, ...recovered].sort((a, b) => a.pageNumber - b.pageNumber);
  }

  private async embedPdfChunks(chunks: Array<{ text: string; pageNumber: number }>) {
    const embeddings: number[][] = [];
    for (let offset = 0; offset < chunks.length; offset += 4) {
      const batch = chunks.slice(offset, offset + 4);
      const results = await Promise.allSettled(batch.map(({ text }) =>
        this.embeddings.embed(text, { targetDim: 384, preferSemantic: true })));
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
      for (const result of results) {
        if (result.status === 'fulfilled') embeddings.push(result.value);
      }
    }
    return chunks.map((chunk, index) => ({ ...chunk, embedding: embeddings[index] }));
  }

  private chunkText(text: string, maxWords = 90, overlapWords = 20): string[] {
    const normalized = String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!normalized) return [];

    const words = normalized.split(/\s+/).filter(Boolean);
    if (words.length <= maxWords) return [normalized];

    const chunks: string[] = [];
    let start = 0;
    while (start < words.length) {
      const end = Math.min(words.length, start + maxWords);
      const chunk = words.slice(start, end).join(' ').trim();
      if (chunk) chunks.push(chunk);
      if (end >= words.length) break;
      start = Math.max(0, end - overlapWords);
    }
    return chunks;
  }

  private async findTeacherById(teacherId: string) {
    const res = await this.db.client.from('teachers').select('*').eq('id', teacherId).limit(1);
    return Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
  }

  private async findLessonById(lessonId: string) {
    const res = await this.db.client.from('lessons').select('*').eq('id', lessonId).limit(1);
    return Array.isArray((res as any)?.data) ? (res as any).data[0] : null;
  }

  private async assertTeacherInSchool(teacherId: string, schoolId: string) {
    const teacher = await this.findTeacherById(teacherId);
    if (!teacher) throw new Error('Teacher not found');
    if (String(teacher.school_id || '') !== String(schoolId || '')) {
      throw new Error('Teacher is outside admin school scope');
    }
    return teacher;
  }

  async assertLessonInSchool(lessonId: string, schoolId: string) {
    const lesson = await this.findLessonById(lessonId);
    if (!lesson) throw new Error('Lesson not found');
    await this.assertTeacherInSchool(String(lesson.teacher_id || ''), schoolId);
    return lesson;
  }

  /** Every teacher id belonging to a school — the scope for admin operations. */
  private async schoolTeacherIds(schoolId: string): Promise<string[]> {
    const res = await this.db.client.from('teachers').select('id').eq('school_id', String(schoolId || '').trim());
    if (res.error) throw new Error('Could not verify school curriculum scope. Please try again.');
    return (Array.isArray((res as any)?.data) ? (res as any).data : [])
      .map((row: any) => String(row?.id || '').trim())
      .filter(Boolean);
  }

  /**
   * Lessons already filed under a subject + class for this school, ordered the
   * way students see them. This is the list the admin panel numbers 1..N.
   */
  private async lessonsForSubjectClass(schoolId: string, subject: string, className: string) {
    const teacherIds = await this.schoolTeacherIds(schoolId);
    if (!teacherIds.length) return [] as any[];
    const res = await this.db.client.from('lessons').select('*').in('teacher_id', teacherIds);
    if (res.error) throw new Error('Could not read existing lesson numbering. Please try again.');
    const rows: any[] = Array.isArray((res as any)?.data) ? (res as any).data : [];
    const subj = String(subject || '').trim().toLowerCase();
    const cls = String(className || '').trim().toLowerCase();
    return rows
      .filter((l) => String(l.subject || '').trim().toLowerCase() === subj)
      .filter((l) => String(l.class_name || '').trim().toLowerCase() === cls)
      .sort((a, b) => {
        const byOrder = Number(a.order_index || 0) - Number(b.order_index || 0);
        if (byOrder) return byOrder;
        return String(a.created_at || '').localeCompare(String(b.created_at || ''));
      });
  }

  /**
   * Every (class, subject) pair that already carries at least one lesson in
   * this school. The admin panel needs these so a subject whose teacher was
   * removed still shows a button — its uploaded PDFs must stay reachable.
   */
  async classSubjectsFromLessons(schoolId: string): Promise<Array<{ className: string; subject: string }>> {
    const teacherIds = await this.schoolTeacherIds(schoolId);
    if (!teacherIds.length) return [];
    const res = await this.db.client.from('lessons').select('*').in('teacher_id', teacherIds);
    const rows: any[] = Array.isArray((res as any)?.data) ? (res as any).data : [];
    const seen = new Map<string, { className: string; subject: string }>();
    for (const row of rows) {
      const className = String(row?.class_name || '').trim();
      const subject = String(row?.subject || '').trim();
      if (!className || !subject) continue;
      seen.set(`${className.toLowerCase()}::${subject.toLowerCase()}`, { className, subject });
    }
    return Array.from(seen.values());
  }

  /**
   * Lesson numbering is automatic: the first PDF uploaded for a subject + class
   * becomes lesson 1, the next becomes 2, and so on. Admins never type a number.
   */
  async nextOrderIndex(schoolId: string, subject: string, className: string): Promise<number> {
    const existing = await this.lessonsForSubjectClass(schoolId, subject, className);
    return existing.length + 1;
  }

  /** Close gaps after a delete so the list always reads 1, 2, 3, … */
  private async resequenceSubjectClass(schoolId: string, subject: string, className: string) {
    const existing = await this.lessonsForSubjectClass(schoolId, subject, className);
    for (let i = 0; i < existing.length; i += 1) {
      const expected = i + 1;
      if (Number(existing[i].order_index || 0) === expected) continue;
      await this.db.client.from('lessons').update({ order_index: expected }).eq('id', existing[i].id);
    }
  }

  async createLesson(input: LessonCreateInput) {
    const teacherId = String(input.teacherId || '').trim();
    const subject = String(input.subject || '').trim();
    const title = String(input.title || '').trim();
    if (!teacherId) throw new Error('teacherId is required');
    if (!subject) throw new Error('subject is required');
    if (!title) throw new Error('title is required');

    const row = {
      teacher_id: teacherId,
      subject,
      title,
      description: String(input.description || '').trim() || null,
      class_name: String(input.className || '').trim() || null,
      order_index: Number.isFinite(Number(input.orderIndex)) ? Number(input.orderIndex) : 0,
      is_active: input.isActive !== false
    };

    const created = await this.db.client.from('lessons').insert(row).select('*');
    const lesson = Array.isArray((created as any)?.data) ? (created as any).data[0] : null;
    if (!lesson) throw new Error((created as any)?.error?.message || 'Failed to create lesson');
    this.materials.invalidate(String(lesson.id));

    const visibleClassNames = this.normalizeClassNames([
      ...(Array.isArray(input.visibleClassNames) ? input.visibleClassNames : []),
      input.className
    ]);
    if (visibleClassNames.length) {
      await this.setLessonVisibility({ teacherId, lessonId: lesson.id, classNames: visibleClassNames, isVisible: true });
    }

    return { lesson };
  }

  async createLessonAsSchoolAdmin(input: AdminLessonCreateInput) {
    const schoolId = String(input.schoolId || '').trim();
    const teacherId = String(input.teacherId || '').trim();
    if (!schoolId) throw new Error('schoolId is required');
    if (!teacherId) throw new Error('teacherId is required');
    await this.assertTeacherInSchool(teacherId, schoolId);

    const className = String(input.className || '').trim();
    if (this.pdfImportScopes.has(this.pdfImportScope(schoolId, String(input.subject || ''), className))) {
      throw new Error('A PDF import is being published for this subject and class. Please try adding the lesson once it finishes.');
    }
    // Numbering is derived, not typed: lesson N is simply the Nth lesson filed
    // under this subject + class. An explicit orderIndex still wins so existing
    // callers (and the smoke tests) keep working.
    const orderIndex = Number.isFinite(Number(input.orderIndex)) && Number(input.orderIndex) > 0
      ? Number(input.orderIndex)
      : await this.nextOrderIndex(schoolId, String(input.subject || ''), className);

    return this.createLesson({
      teacherId,
      subject: input.subject,
      title: input.title,
      description: input.description,
      className: input.className,
      orderIndex,
      isActive: input.isActive,
      visibleClassNames: input.visibleClassNames
    });
  }

  private pdfImportScope(schoolId: string, subject: string, className: string) {
    return JSON.stringify([schoolId, subject.trim().toLowerCase(), className.trim().toLowerCase()]);
  }

  ownerTarget(schoolId: string, syllabus: string): OwnerTarget {
    if (Boolean(schoolId) === Boolean(syllabus?.trim())) throw new Error('Choose a syllabus or a school.');
    if (schoolId && !/^[0-9a-f-]{36}$/i.test(schoolId)) throw new Error('Invalid school ID.');
    if (syllabus?.length > 160) throw new Error('Invalid syllabus.');
    return schoolId ? { column: 'curriculum_school_id', value: schoolId } : { column: 'curriculum_syllabus', value: syllabusKey(syllabus) };
  }

  private async validateOwnerTarget(target: OwnerTarget) {
    if (target.column === 'curriculum_school_id' &&
      !curriculumRows(await this.db.client.from('schools').select('id').eq('id', target.value).limit(1)).length) {
      throw new Error('School not found.');
    }
  }

  ownerSubjectAndClass(subject: string, className: string) {
    if (!subject.trim() || subject.length > 120 || !/^Class (?:[1-9]|1[0-2])$/.test(className)) throw new Error('Choose a class and enter a subject.');
  }

  private async ownerUnits(target: OwnerTarget, subject?: string, className?: string) {
    let query = this.db.client.from('lessons').select('*').eq(target.column, target.value);
    if (className) query = query.eq('class_name', className);
    return curriculumRows<ManagedUnit>(await query.order('order_index').order('id'))
      .filter((unit) => !subject || curriculumKey(unit.subject) === curriculumKey(subject));
  }

  async listOwnerCurriculum(target: OwnerTarget) {
    await this.validateOwnerTarget(target);
    const units = await (target.column === 'curriculum_school_id'
      ? Promise.all([managedSchoolUnits(this.db, target.value, true), this.listLessons({ schoolId: target.value })])
        .then(([managed, legacy]) => [...managed, ...legacy.lessons.filter((unit) => !isManagedUnit(unit))])
      : this.ownerUnits(target).then((rows) => rows.filter((unit) => unit.is_active)));
    const documents = units.length ? curriculumRows<{ id: string; lesson_id: string; file_name: string }>(
      await this.db.client.from('lesson_documents').select('id,lesson_id,file_name,extraction_status').in('lesson_id', units.map((unit) => unit.id))) : [];
    return units.map((unit) => ({
      ...unit,
      source: unit.curriculum_syllabus ? 'shared' : unit.curriculum_school_id ? 'school' : 'legacy',
      documents: documents.filter((document) => document.lesson_id === unit.id),
    }));
  }

  async setOwnerUnitHidden(schoolId: string, lessonId: string, hidden: boolean) {
    const matches = await managedSchoolUnits(this.db, schoolId, true);
    if (!matches.some((unit) => unit.id === lessonId && unit.curriculum_syllabus)) throw new Error('This unit is not inherited by this school.');
    const query = this.db.client.from('school_curriculum_hidden_units');
    const result = hidden
      ? await query.upsert({ school_id: schoolId, lesson_id: lessonId }, { ignoreDuplicates: true })
      : await query.delete().eq('school_id', schoolId).eq('lesson_id', lessonId);
    if (result.error) throw new Error('Unable to update school visibility.');
  }

  async createOwnerUnit(target: OwnerTarget, input: { subject: string; className: string; title: string; fileName: string; filePath?: string; text?: string }) {
    await this.validateOwnerTarget(target);
    this.ownerSubjectAndClass(input.subject, input.className);
    if (!input.title.trim() || input.title.length > 160) throw new Error('Enter a unit title up to 160 characters.');
    if (!input.filePath && (!input.text?.trim() || Buffer.byteLength(input.text, 'utf8') > 1024 * 1024)) throw new Error('Enter readable plain text no larger than 1 MB.');
    const units = await this.ownerUnits(target, input.subject, input.className);
    if (units.some((unit) => curriculumKey(unit.title) === curriculumKey(input.title))) throw new Error('A unit with that title already exists.');
    const id = randomUUID();
    const inserted = await this.db.client.from('lessons').insert({
      id, [target.column]: target.value, subject: input.subject.trim(), class_name: input.className,
      title: input.title.trim(), order_index: Math.max(0, ...units.map((unit) => Number(unit.order_index) || 0)) + 1, is_active: false,
    });
    if (inserted.error) throw new Error('Unable to create the unit.');
    try {
      const upload = await this.uploadLessonDocument({
        teacherId: '', managed: true, lessonId: id, fileName: input.fileName, filePath: input.filePath,
        mimeType: input.filePath ? 'application/pdf' : 'text/plain',
        data: input.filePath ? undefined : Buffer.from(input.text!, 'utf8').toString('base64'),
      });
      if (upload.error) throw new Error(upload.error);
      const published = await this.db.client.from('lessons').update({ is_active: true }).eq('id', id);
      if (published.error) throw new Error('Unable to publish the unit.');
      this.generateUnitGames(id);
      return { id };
    } catch (error) {
      await this.deleteManagedUnit(id);
      throw error;
    }
  }

  private generateUnitGames(lessonId: string) {
    this.flashcards.generateForLesson(lessonId).catch((error) => console.warn('Unit flashcard generation failed', error));
    this.quizRush.generateForLesson(lessonId).catch((error) => console.warn('Unit quiz generation failed', error));
    void this.prepareUnitMastery(lessonId);
  }

  private async prepareUnitMastery(lessonId: string, knownUnit?: ManagedUnit) {
    try {
      const unit = knownUnit ?? await this.findLessonById(lessonId);
      if (unit?.is_active) {
        const plan = await prepareMasteryTemplate(this.db, this.llm, unit, true);
        void this.warmUnitQuestionBanks(unit, plan);
      }
    } catch (error) {
      console.warn('Unit Mastery Path preparation failed', { lessonId, reason: error instanceof Error ? error.name : 'Unknown error' });
    }
  }

  // Question banks only ever add study material, so a failure here never affects the Unit or its Mastery Path.
  private async warmUnitQuestionBanks(unit: ManagedUnit, plan: MasteryPlan) {
    try {
      const banks = await ownerQuestionBanks(this.db, unit);
      if (banks.length) await warmQuestionBanks(this.db, this.llm, unit, plan.concepts, banks);
    } catch (error) {
      console.warn('Question bank warm-up skipped', { lessonId: unit.id, reason: error instanceof Error ? error.name : 'Unknown error' });
    }
  }

  private async schoolSyllabus(schoolId: string) {
    const syllabus = curriculumRows<{ syllabus?: string | null }>(await this.db.client.from('schools').select('syllabus').eq('id', schoolId).limit(1))[0]?.syllabus;
    return syllabus?.trim() ? syllabusKey(syllabus) : '';
  }

  // A school's list also shows the usable banks it inherits from its syllabus library (read-only there).
  async listQuestionBanks(target: OwnerTarget) {
    if (target.column !== 'curriculum_school_id') return readQuestionBanks(this.db, target);
    const syllabus = await this.schoolSyllabus(target.value).catch(() => '');
    const [own, shared] = await Promise.all([
      readQuestionBanks(this.db, target),
      syllabus ? readQuestionBanks(this.db, { column: 'curriculum_syllabus', value: syllabus }) : Promise.resolve([]),
    ]);
    return [...own, ...shared.filter((bank) => bank.status !== 'failed')]
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  async ownerQuestionBankFile(target: OwnerTarget, bankId: string) {
    const missing = () => new NotFoundException('Question bank PDF not found.');
    if (!/^[0-9a-f-]{36}$/i.test(bankId)) throw missing();
    const bank = curriculumRows<QuestionBankRow>(await this.db.client.from('curriculum_question_banks')
      .select('id,curriculum_syllabus,curriculum_school_id,file_name,file_url').eq('id', bankId).limit(1))[0];
    if (!bank) throw missing();
    const inherited = target.column === 'curriculum_school_id' && Boolean(bank.curriculum_syllabus) &&
      bank.curriculum_syllabus === await this.schoolSyllabus(target.value);
    if (bank[target.column] !== target.value && !inherited) throw missing();
    if (!bank.file_url?.startsWith('/owner-curriculum/')) throw missing();
    const filePath = path.join(process.cwd(), 'local-data', 'owner-curriculum', path.basename(bank.file_url));
    if (!fs.existsSync(filePath)) throw missing();
    return { filePath, fileName: path.basename(bank.file_name || 'question-bank.pdf') };
  }

  private async validateQuestionBankUnit(target: OwnerTarget, subject: string, className: string, unitId?: string) {
    if (!unitId) return;
    const units = await this.listOwnerCurriculum(target);
    if (!units.some((unit) => unit.id === unitId && curriculumKey(unit.subject) === curriculumKey(subject) &&
        curriculumKey(unit.class_name) === curriculumKey(className))) {
      throw new Error('Choose a Unit in this library with the selected class and subject.');
    }
  }

  private async createQuestionBankRecord(target: OwnerTarget, input: {
    className: string; subject: string; fileName: string; fileUrl: string | null; fileSizeBytes: number;
  }) {
    const id = randomUUID();
    const now = new Date().toISOString();
    const created = await this.db.client.from('curriculum_question_banks').insert({
      id, [target.column]: target.value, class_name: input.className, subject: input.subject,
      file_name: path.basename(input.fileName).slice(0, 200) || 'question-bank.pdf', file_url: input.fileUrl,
      file_size_bytes: input.fileSizeBytes, status: 'processing', question_count: 0, created_at: now, updated_at: now,
    });
    if (created.error) throw new Error('Question banks need the latest database update before they can be saved. Ask the platform administrator to apply it.');
    return id;
  }

  private async linkQuestionBankToUnit(bankId: string, unitId?: string) {
    if (!unitId) return;
    const linked = await this.db.client.from('curriculum_question_bank_units').insert({ bank_id: bankId, lesson_id: unitId });
    if (linked.error) throw new Error('Unit-specific question banks need the latest database update before they can be saved.');
  }

  private async insertQuestionBankItems(bankId: string, questions: Awaited<ReturnType<typeof extractQuestionBank>>) {
    for (let offset = 0; offset < questions.length; offset += 200) {
      const saved = await this.db.client.from('curriculum_question_bank_items').insert(questions.slice(offset, offset + 200).map((question, index) => ({
        id: randomUUID(), bank_id: bankId, item_index: offset + index, page_number: question.page, question: question.question,
        answer: question.answer ?? null, marks: question.marks ?? null,
      })));
      if (saved.error) throw new Error('Unable to save the extracted questions.');
    }
  }

  private async completeQuestionBank(bankId: string, questionCount: number) {
    const completed = await this.db.client.from('curriculum_question_banks')
      .update({ status: 'completed', question_count: questionCount, error_message: null, updated_at: new Date().toISOString() })
      .eq('id', bankId);
    if (completed.error) throw new Error('Unable to finish saving the question bank.');
  }

  private async failQuestionBank(bankId: string, error: unknown) {
    await this.db.client.from('curriculum_question_bank_units').delete().eq('bank_id', bankId);
    await this.db.client.from('curriculum_question_bank_items').delete().eq('bank_id', bankId);
    await this.db.client.from('curriculum_question_banks').update({
      status: 'failed', question_count: 0,
      error_message: (error instanceof Error ? error.message : 'Processing failed.').slice(0, 300),
      file_url: null, updated_at: new Date().toISOString(),
    }).eq('id', bankId);
  }

  private warmUploadedQuestionBank(target: OwnerTarget, bankId: string, className: string, subject: string, unitId?: string) {
    void this.warmBankUnits({
      id: bankId, curriculum_school_id: target.column === 'curriculum_school_id' ? target.value : null,
      curriculum_syllabus: target.column === 'curriculum_syllabus' ? target.value : null,
      class_name: className, subject, unitId,
    });
  }

  async uploadQuestionBank(target: OwnerTarget, input: { subject: string; className: string; fileName: string; filePath: string; unitId?: string }) {
    await this.validateOwnerTarget(target);
    this.ownerSubjectAndClass(input.subject, input.className);
    const subject = input.subject.trim();
    const unitId = input.unitId?.trim();
    await this.validateQuestionBankUnit(target, subject, input.className, unitId);
    const buffer = fs.readFileSync(input.filePath);
    const stored = this.savePdfUpload({ teacherId: '', lessonId: '', managed: true, fileName: input.fileName }, buffer);
    let id: string;
    try {
      id = await this.createQuestionBankRecord(target, {
        className: input.className, subject, fileName: input.fileName,
        fileUrl: stored.relativeUrl, fileSizeBytes: buffer.length,
      });
    } catch (error) {
      this.removeStoredFile(stored.relativeUrl);
      throw error;
    }
    try {
      await this.linkQuestionBankToUnit(id, unitId);
      const pages = await this.extractQuestionBankPdfPages(buffer);
      const questions = await extractQuestionBank(this.llm, pages, subject);
      await this.insertQuestionBankItems(id, questions);
      await this.completeQuestionBank(id, questions.length);
      this.warmUploadedQuestionBank(target, id, input.className, subject, unitId);
      return { id, questionCount: questions.length };
    } catch (error) {
      await this.failQuestionBank(id, error);
      this.removeStoredFile(stored.relativeUrl);
      throw error;
    }
  }

  async uploadQuestionBankText(target: OwnerTarget, input: {
    subject: string; className: string; text: string; unitId?: string;
  }) {
    await this.validateOwnerTarget(target);
    this.ownerSubjectAndClass(input.subject, input.className);
    const subject = input.subject.trim();
    const text = input.text.trim();
    if (!text || Buffer.byteLength(text, 'utf8') > 100 * 1024) throw new Error('Paste question-bank text no larger than 100 KB.');
    const unitId = input.unitId?.trim();
    await this.validateQuestionBankUnit(target, subject, input.className, unitId);
    const id = await this.createQuestionBankRecord(target, {
      className: input.className, subject, fileName: 'question-bank.txt', fileUrl: null,
      fileSizeBytes: Buffer.byteLength(text, 'utf8'),
    });
    try {
      await this.linkQuestionBankToUnit(id, unitId);
      const questions = await extractQuestionBank(this.llm, questionBankTextPages(text), subject);
      await this.insertQuestionBankItems(id, questions);
      await this.completeQuestionBank(id, questions.length);
      this.warmUploadedQuestionBank(target, id, input.className, subject, unitId);
      return { id, questionCount: questions.length };
    } catch (error) {
      await this.failQuestionBank(id, error);
      throw error;
    }
  }

  private async bankImportUnits(input: BankImportInput) {
    await this.validateOwnerTarget(input.target);
    this.ownerSubjectAndClass(input.subject, input.className);
    const units = input.target.column === 'curriculum_school_id'
      ? await managedSchoolUnits(this.db, input.target.value, true)
      : await this.ownerUnits(input.target, input.subject, input.className);
    return units.filter((unit) => unit.is_active && curriculumKey(unit.subject) === curriculumKey(input.subject) &&
      curriculumKey(unit.class_name) === curriculumKey(input.className));
  }

  async previewQuestionBankPdf(input: BankImportInput & { filePath: string }) {
    if ([...this.bankImportPreviews.values()].filter((preview) => preview.staged).length >= 4) {
      throw new Error('Too many question-bank previews are active. Please retry after they expire.');
    }
    const { filePath, ...selection } = input;
    const units = await this.bankImportUnits(selection);
    if (units.length < 2) throw new Error('Publish at least two Units in this library for the selected class and subject first.');
    if ((await fs.promises.stat(filePath)).size > PDF_MAX_BYTES) throw new Error('Choose a PDF no larger than 100 MB.');
    const buffer = await fs.promises.readFile(filePath);
    const source = await readMultiLessonPdf(buffer, { allowImageOnly: true });
    const pages = await this.extractQuestionBankPdfPages(buffer, source);
    const { sections, unmatched } = await matchQuestionBankSections(this.llm, units, pages, source.length);
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'academix-bank-preview-'));
    const sourcePath = path.join(directory, 'source.pdf');
    try { await fs.promises.writeFile(sourcePath, buffer, { mode: 0o600 }); }
    catch (error) {
      await fs.promises.rm(directory, { recursive: true, force: true });
      throw error;
    }
    const previewId = randomUUID();
    const expiresAt = Date.now() + BANK_PREVIEW_MS;
    this.bankImportPreviews.set(previewId, { ownerId: input.ownerId, expiresAt, staged: { input: selection, sourcePath, sections, pages } });
    this.scheduleBankPreviewExpiry(previewId, expiresAt);
    return {
      previewId, sections, unmatched, pageCount: source.length,
      excludedPages: source.filter((page) => !sections.some((section) => page.pageNumber >= section.startPage &&
        page.pageNumber <= section.endPage)).map((page) => page.pageNumber),
    };
  }

  private scheduleBankPreviewExpiry(id: string, expiresAt: number) {
    setTimeout(() => {
      const preview = this.bankImportPreviews.get(id);
      if (!preview || preview.expiresAt !== expiresAt) return;
      this.bankImportPreviews.delete(id);
      if (preview.staged) this.removeBankPreviewFile(preview.staged.sourcePath);
    }, Math.max(0, expiresAt - Date.now())).unref();
  }

  private removeBankPreviewFile(sourcePath: string) {
    try { fs.rmSync(path.dirname(sourcePath), { recursive: true, force: true }); }
    catch (error) { console.error('Could not remove temporary question-bank preview', error instanceof Error ? error.name : 'Unknown error'); }
  }

  async publishQuestionBankPdf(ownerId: string, previewId: string, confirmed: boolean): Promise<BankImportResult> {
    const preview = this.bankImportPreviews.get(previewId);
    if (!preview || preview.ownerId !== ownerId || preview.expiresAt <= Date.now()) {
      throw new Error('This question-bank preview is no longer available. Analyse the PDF again.');
    }
    if (!confirmed) throw new Error('Review the matched Units and page ranges before publishing.');
    if (preview.result) return preview.result;
    if (!preview.staged) throw new Error('This question-bank preview is already being published.');
    const staged = preview.staged;
    const { input, sourcePath, sections, pages } = staged;
    preview.staged = null;
    const ids: string[] = [];
    const files: string[] = [];
    const banks: BankImportResult['banks'] = [];
    const { target, subject, className } = input;
    const assertMatches = async () => {
      const current = new Map((await this.bankImportUnits(input)).map((unit) => [unit.id, unit.title]));
      if (sections.some((section) => current.get(section.unitId) !== section.title)) {
        throw new Error('The curriculum changed after this preview. Analyse the PDF again.');
      }
    };
    try {
      await assertMatches();
      const buffer = await fs.promises.readFile(sourcePath);
      const options = { allowImageOnly: true };
      const source = await readMultiLessonPdf(buffer, options);
      const ranges = sections.map((section) => ({ ...section, page: section.startPage }));
      for await (const { unit, data } of splitPdfUnits(buffer, source, ranges, options)) {
        const unitPages = pages.filter((page) => page.pageNumber >= unit.startPage && page.pageNumber <= unit.endPage)
          .map((page) => ({ ...page, pageNumber: page.pageNumber - unit.startPage + 1 }));
        let questions: Awaited<ReturnType<typeof extractQuestionBank>>;
        try { questions = await extractQuestionBank(this.llm, unitPages, subject); }
        catch (error) {
          throw new Error(`Could not import the question bank for "${unit.title}" (source pages ${unit.startPage}–${unit.endPage}): ${error instanceof Error ? error.message : 'Question extraction failed.'}`);
        }
        const fileName = `${unit.title.replace(/[/\\]/g, '-').slice(0, 150)} - question bank.pdf`;
        const stored = this.savePdfUpload({ teacherId: '', lessonId: '', managed: true, fileName }, data);
        files.push(stored.relativeUrl);
        const id = await this.createQuestionBankRecord(target, { className, subject, fileName, fileUrl: stored.relativeUrl, fileSizeBytes: data.length });
        ids.push(id);
        await this.linkQuestionBankToUnit(id, unit.unitId);
        await this.insertQuestionBankItems(id, questions);
        const counted = await this.db.client.from('curriculum_question_banks')
          .update({ question_count: questions.length }).eq('id', id);
        if (counted.error) throw new Error('Unable to save the extracted question count.');
        const { page: _page, ...section } = unit;
        banks.push({ ...section, id, questionCount: questions.length });
      }
      await assertMatches();
      const completed = await this.db.client.from('curriculum_question_banks')
        .update({ status: 'completed', updated_at: new Date().toISOString() }).in('id', ids);
      if (completed.error) throw new Error('Unable to finish saving the Unit question banks.');
    } catch (error) {
      let cleanupVerified = false;
      try {
        if (ids.length) {
          const deleted = await this.db.client.from('curriculum_question_banks').delete().in('id', ids);
          if (deleted.error) throw deleted.error;
          for (const table of ['curriculum_question_bank_units', 'curriculum_question_bank_items']) {
            const removed = await this.db.client.from(table).delete().in('bank_id', ids);
            if (removed.error) throw removed.error;
          }
        }
        cleanupVerified = true;
      } catch (cleanupError) {
        console.error('Question-bank import cleanup failed', cleanupError instanceof Error ? cleanupError.name : 'Unknown error');
        throw new Error('Question-bank publishing failed and cleanup could not be verified. Refresh the library and contact support before retrying.');
      } finally {
        if (cleanupVerified) files.forEach((file) => this.removeStoredFile(file));
        if (cleanupVerified && this.bankImportPreviews.get(previewId) === preview && preview.expiresAt > Date.now()) {
          preview.staged = staged;
        } else {
          this.bankImportPreviews.delete(previewId);
          this.removeBankPreviewFile(sourcePath);
        }
      }
      throw error;
    }
    this.removeBankPreviewFile(sourcePath);
    const expiresAt = Date.now() + BANK_PREVIEW_MS;
    const result = { banks };
    this.bankImportPreviews.set(previewId, { ownerId, staged: null, expiresAt, result });
    this.scheduleBankPreviewExpiry(previewId, expiresAt);
    for (const bank of banks) this.warmUploadedQuestionBank(target, bank.id, className, subject, bank.unitId);
    return result;
  }

  // Prepare the new bank for Units that already have a Mastery Path template; the rest are prepared when their template is.
  private async warmBankUnits(bank: Pick<QuestionBankRow, 'id' | 'curriculum_school_id' | 'curriculum_syllabus' | 'class_name' | 'subject'> & { unitId?: string }) {
    try {
      const units = bank.unitId
        ? [await this.findLessonById(bank.unitId)].filter((unit): unit is ManagedUnit => Boolean(unit))
        : bank.curriculum_school_id
        ? await managedSchoolUnits(this.db, bank.curriculum_school_id)
        : (await this.ownerUnits({ column: 'curriculum_syllabus', value: String(bank.curriculum_syllabus) })).filter((unit) => unit.is_active);
      for (const unit of units.filter((candidate) => (!bank.unitId || candidate.id === bank.unitId) &&
        curriculumKey(candidate.subject) === curriculumKey(bank.subject) && curriculumKey(candidate.class_name) === curriculumKey(bank.class_name))) {
        const plan = await cachedMasteryTemplate(this.db, unit, true).catch(() => undefined);
        if (plan) await warmQuestionBanks(this.db, this.llm, unit, plan.concepts, [bank]);
      }
    } catch (error) {
      console.warn('Question bank warm-up skipped', { bankId: bank.id, reason: error instanceof Error ? error.name : 'Unknown error' });
    }
  }

  async deleteQuestionBank(target: OwnerTarget, bankId: string) {
    const bank = curriculumRows<QuestionBankRow>(await this.db.client.from('curriculum_question_banks').select('*').eq('id', String(bankId)).limit(1))[0];
    if (!bank || bank[target.column] !== target.value) throw new Error('Question bank not found in this library.');
    // Explicit deletes keep this correct where the cascade is absent (the file-backed mock client).
    await this.db.client.from('curriculum_question_bank_units').delete().eq('bank_id', bank.id);
    await this.db.client.from('unit_question_bank_plans').delete().eq('bank_id', bank.id);
    await this.db.client.from('curriculum_question_bank_items').delete().eq('bank_id', bank.id);
    const deleted = await this.db.client.from('curriculum_question_banks').delete().eq('id', bank.id);
    if (deleted.error) throw new Error('Unable to remove the question bank.');
    this.removeStoredFile(bank.file_url);
  }

  // Inherited units are read live from the syllabus library, so Sam and the
  // curriculum need no copying. Games are retried here (skipping units already
  // generated) so a newly registered or re-assigned school never waits on a
  // missed upload-time generation.
  async provisionSchoolCurriculum(schoolId: string) {
    let units: ManagedUnit[] = [];
    try { units = await managedSchoolUnits(this.db, String(schoolId || '').trim()); }
    catch (error) { console.warn('School curriculum provisioning could not read units', error); return { units: 0 }; }
    const prepareGames = async () => {
      for (const unit of units) {
        await Promise.allSettled([this.flashcards.generateForLesson(unit.id), this.quizRush.generateForLesson(unit.id)]);
      }
    };
    const preparePaths = async () => {
      for (const unit of units) await this.prepareUnitMastery(unit.id, unit);
    };
    await Promise.all([prepareGames(), preparePaths()]);
    return { units: units.length };
  }

  async deleteOwnerUnit(target: OwnerTarget, lessonId: string) {
    const unit = await this.findLessonById(lessonId);
    if (!unit || unit[target.column] !== target.value) throw new Error('Unit not found in this library.');
    return this.deleteManagedUnit(lessonId);
  }

  private async deleteManagedUnit(lessonId: string) {
    const documents = curriculumRows<{ file_url: string }>(
      await this.db.client.from('lesson_documents').select('file_url').eq('lesson_id', lessonId));
    await this.db.client.from('curriculum_question_bank_units').delete().eq('lesson_id', lessonId);
    const deleted = await this.db.client.from('lessons').delete().eq('id', lessonId);
    if (deleted.error) throw new Error('Unable to remove the unit.');
    this.materials.invalidate(lessonId);
    for (const document of documents) this.removeStoredFile(document.file_url);
    await this.purgeLessonDerivedData(lessonId);
    await this.db.client.from('quiz_decks').delete().eq('lesson_id', lessonId).eq('deck_key', `managed:${lessonId}`);
  }

  async ownerDocumentPath(lessonId: string, documentId: string) {
    if (!isManagedUnit(await this.findLessonById(lessonId))) throw new Error('Document not found.');
    const doc = curriculumRows<{ file_url: string }>(await this.db.client.from('lesson_documents').select('file_url')
      .eq('lesson_id', lessonId).eq('id', documentId).limit(1))[0];
    if (!doc?.file_url.startsWith('/owner-curriculum/')) throw new Error('Document not found.');
    return path.join(process.cwd(), 'local-data', 'owner-curriculum', path.basename(doc.file_url));
  }

  private lessonFingerprint(lessons: Array<{ id: string; title: string; order_index: number }>) {
    return JSON.stringify(lessons.map((lesson) => [lesson.id, lesson.title, lesson.order_index]));
  }

  async assertPdfImportScope(input: Omit<PdfImportInput, 'data' | 'filePath'>) {
    if (input.owner) {
      await this.validateOwnerTarget(input.owner.target);
      this.ownerSubjectAndClass(input.subject, input.className);
      return;
    }
    if (!input.schoolId || !input.teacherId || !input.subject || !input.className) throw new Error('School, class, subject and assigned teacher are required.');
    const teacher = await this.assertTeacherInSchool(input.teacherId, input.schoolId);
    if (String(teacher.subject || '').trim().toLowerCase() !== input.subject.toLowerCase() ||
        !normalizeGrades(teacher.grades).some((grade) => grade.toLowerCase() === input.className.toLowerCase())) {
      throw new Error('The selected teacher must teach this subject for this class.');
    }
  }

  async previewMultiLessonPdf(raw: PdfImportInput) {
    for (const [id, preview] of this.pdfImportPreviews) {
      if (!preview.publishing && preview.expiresAt < Date.now()) this.removePdfPreview(id);
    }
    if ([...this.pdfImportPreviews.values()].filter((preview) => !preview.result).length + this.pdfAnalysisCount >= 8) throw new Error('Too many PDF previews are active. Please try again after they expire.');
    this.pdfAnalysisCount++;
    try {
      const input = {
        schoolId: String(raw.schoolId || '').trim(), teacherId: String(raw.teacherId || '').trim(),
        subject: String(raw.subject || '').trim(), className: String(raw.className || '').trim(),
        fileName: path.basename(String(raw.fileName || 'curriculum.pdf')),
        owner: raw.owner,
      };
      await this.assertPdfImportScope(input);
      const existing = await this.importUnits(input);
      const buffer = raw.filePath ? await fs.promises.readFile(raw.filePath) : decodeMultiLessonPdf(raw.data);
      if (buffer.length > PDF_MAX_BYTES) throw new Error('Choose a PDF no larger than 100 MB.');
      const pages = await readMultiLessonPdf(buffer);
      const units = await validatePdfUnits(pages, this.llm, buffer);
      const normalizedTitle = (title: string) => title.trim().replace(/^(?:unit|lesson|chapter)\s*(?:\d+|[IVXLCDM]+)\b\s*[:.)-]?\s*/i, '').replace(/\s+/g, ' ').toLowerCase();
      const names = new Set(existing.map((lesson) => normalizedTitle(String(lesson.title || ''))));
      for (const unit of units) {
        const name = normalizedTitle(unit.title);
        if (names.has(name)) throw new Error(`"${unit.title}" already exists in this subject/class or repeats in this PDF. No existing lessons will be replaced.`);
        names.add(name);
      }
      const previewId = randomUUID();
      const firstNumber = input.owner
        ? Math.max(0, ...existing.map((lesson) => Number(lesson.order_index) || 0)) + 1
        : existing.length + 1;
      const expiresAt = Date.now() + 15 * 60_000;
      const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'academix-preview-'));
      const sourcePath = path.join(directory, 'source.pdf');
      try { await fs.promises.writeFile(sourcePath, buffer, { mode: 0o600 }); }
      catch (error) {
        await fs.promises.rm(directory, { recursive: true, force: true });
        throw error;
      }
      this.pdfImportPreviews.set(previewId, { input, sourcePath, pages, units, fingerprint: this.lessonFingerprint(existing), firstNumber, expiresAt, publishing: false });
      const expire = () => {
        const preview = this.pdfImportPreviews.get(previewId);
        if (preview?.publishing) setTimeout(expire, 60_000).unref();
        else {
          try { this.removePdfPreview(previewId); }
          catch (error) { console.error('Could not remove expired PDF preview', error); }
        }
      };
      setTimeout(expire, 15 * 60_000).unref();
      return {
        previewId, fileName: input.fileName, pageCount: pages.length, expiresAt: new Date(expiresAt).toISOString(),
        lessons: units.map((unit, i) => ({ title: unit.title, startPage: unit.page, endPage: unit.endPage, sourceNumber: unit.number, lessonNumber: firstNumber + i })),
        excludedPages: pages.filter((page) => !units.some((unit) => page.pageNumber >= unit.page && page.pageNumber <= unit.endPage)).map((page) => page.pageNumber),
      };
    } finally {
      this.pdfAnalysisCount--;
    }
  }

  private removePdfPreview(id: string) {
    const preview = this.pdfImportPreviews.get(id);
    if (!preview) return;
    fs.rmSync(path.dirname(preview.sourcePath), { recursive: true, force: true });
    this.pdfImportPreviews.delete(id);
  }

  private importUnits(input: Omit<PdfImportInput, 'data' | 'filePath'>) {
    return input.owner ? this.ownerUnits(input.owner.target, input.subject, input.className)
      : this.lessonsForSubjectClass(input.schoolId, input.subject, input.className);
  }

  async publishMultiLessonPdf(input: { schoolId: string; previewId: string; confirmed: boolean; ownerId?: string }) {
    const preview = this.pdfImportPreviews.get(String(input.previewId || ''));
    if (!preview || preview.input.owner?.id !== input.ownerId || preview.input.schoolId !== String(input.schoolId || '').trim()) throw new Error('This PDF preview is not available. Analyse the PDF again.');
    if (preview.result) return preview.result;
    if (preview.expiresAt < Date.now()) throw new Error('This PDF preview expired. Analyse the PDF again before publishing.');
    if (input.confirmed !== true) throw new Error('Review the lesson names and page boundaries before publishing.');
    const owner = preview.input.owner;
    const teacherId = owner ? null : preview.input.teacherId;
    const scope = this.pdfImportScope(owner ? `${owner.target.column}:${owner.target.value}` : preview.input.schoolId, preview.input.subject, preview.input.className);
    if (preview.publishing || this.pdfImportScopes.has(scope)) throw new Error('This subject already has a PDF import in progress.');
    preview.publishing = true;
    this.pdfImportScopes.add(scope);
    const lessonIds: string[] = [];
    const savedPaths: string[] = [];
    let wroteRows = false;
    try {
      await this.assertPdfImportScope(preview.input);
      const existing = await this.importUnits(preview.input);
      if (this.lessonFingerprint(existing) !== preview.fingerprint) throw new Error('The curriculum changed after this preview. Analyse the PDF again to get the correct continuation numbers.');
      const lessonRows = preview.units.map((unit, i) => ({
        id: randomUUID(), teacher_id: teacherId, subject: preview.input.subject, class_name: preview.input.className,
        ...(owner ? { [owner.target.column]: owner.target.value } : {}),
        title: unit.title, description: `Imported from ${preview.input.fileName}, source PDF pages ${unit.page}-${unit.endPage}.`,
        order_index: preview.firstNumber + i, is_active: false,
      }));
      const documentRows: Array<Record<string, unknown>> = [];
      const chunkRows: Array<Record<string, unknown>> = [];
      let i = 0;
      for await (const { unit, data } of splitPdfUnits(await fs.promises.readFile(preview.sourcePath), preview.pages, preview.units)) {
        const lessonId = lessonRows[i].id;
        lessonIds.push(lessonId);
        const docId = randomUUID();
        const saved = this.savePdfUpload({ teacherId: preview.input.teacherId, lessonId, fileName: `${unit.title}.pdf`, managed: Boolean(owner) }, data);
        savedPaths.push(saved.fullPath);
        documentRows.push({ id: docId, lesson_id: lessonId, teacher_id: teacherId, file_name: saved.fileName, file_url: saved.relativeUrl, file_size_bytes: data.length, mime_type: 'application/pdf', extraction_status: 'completed' });
        const localPages = preview.pages.slice(unit.page - 1, unit.endPage)
          .map((page) => ({ ...page, pageNumber: page.pageNumber - unit.page + 1 }));
        const teachingPages = await describePdfVisuals(data, await nativeTeachingPages(data, localPages), this.llm);
        const chunks = teachingPages.flatMap((page) => this.chunkText(page.text)
          .map((text) => ({ text, pageNumber: page.pageNumber })));
        if (!chunks.length) throw new Error(`"${unit.title}" has no readable teaching content.`);
        const embedded = await this.embedPdfChunks(chunks);
        embedded.forEach(({ text, pageNumber, embedding }, chunkIndex) => {
          chunkRows.push({ document_id: docId, lesson_id: lessonId, teacher_id: teacherId, chunk_text: text, chunk_index: chunkIndex, page_number: pageNumber, embedding });
        });
        i++;
      }
      const current = await this.importUnits(preview.input);
      await this.assertPdfImportScope(preview.input);
      if (this.lessonFingerprint(current) !== preview.fingerprint) throw new Error('The curriculum changed while this PDF was being processed. Analyse it again before publishing.');
      wroteRows = true;
      for (const [table, rows] of [
        ['lessons', lessonRows], ['lesson_documents', documentRows], ['lesson_chunks', chunkRows],
        ['lesson_class_visibility', lessonIds.map((lessonId) => ({ lesson_id: lessonId, teacher_id: preview.input.teacherId, class_name: preview.input.className, is_visible: false }))],
      ] as const) {
        if (owner && table === 'lesson_class_visibility') continue;
        const result = await this.db.client.from(table).insert(rows);
        if (result.error) throw new Error(`Could not save ${table}: ${result.error.message}`);
      }
      if (!owner && documentRows.length) {
        const assetResult = await this.db.client.from('school_asset_registry').insert(
          documentRows.map((row) => ({
            school_id: preview.input.schoolId,
            teacher_id: preview.input.teacherId,
            asset_type: 'curriculum',
            file_url: String(row.file_url || '')
          }))
        );
        if ((assetResult as any)?.error) throw new Error(`Could not register imported PDFs for permanent deletion: ${(assetResult as any).error.message}`);
      }
      const allLessons = await this.importUnits(preview.input);
      const importedIds = new Set(lessonIds);
      const originalLessons = allLessons.filter((lesson) => !importedIds.has(String(lesson.id)));
      const numbers = new Set(lessonRows.map((lesson) => lesson.order_index));
      if (allLessons.length !== existing.length + lessonRows.length || this.lessonFingerprint(originalLessons) !== preview.fingerprint ||
          originalLessons.some((lesson) => numbers.has(Number(lesson.order_index)))) {
        throw new Error('Another curriculum change conflicted with this import. No imported lessons will be published.');
      }
      const active = await this.db.client.from('lessons').update({ is_active: true }).in('id', lessonIds);
      if (active.error) throw new Error(`Could not activate imported lessons: ${active.error.message}`);
      if (!owner) {
        const visible = await this.db.client.from('lesson_class_visibility').update({ is_visible: true }).in('lesson_id', lessonIds);
        if (visible.error) throw new Error(`Could not publish imported lessons: ${visible.error.message}`);
      }
      const result: PdfImportResult = { lessonCount: lessonRows.length, lessons: lessonRows.map((lesson) => ({ id: lesson.id, title: lesson.title, order_index: lesson.order_index })) };
      await fs.promises.rm(path.dirname(preview.sourcePath), { recursive: true, force: true });
      preview.result = result;
      preview.pages = [];
      for (const lessonId of lessonIds) {
        this.flashcards.generateForLesson(lessonId, { force: true }).catch((error) => console.warn('Imported lesson flashcards could not be prepared', error));
        this.quizRush.generateForLesson(lessonId, { force: true }).catch((error) => console.warn('Imported lesson quiz could not be prepared', error));
        void this.prepareUnitMastery(lessonId);
      }
      return result;
    } catch (error) {
      const cleanupErrors: string[] = [];
      if (wroteRows && lessonIds.length) {
        for (const [table, column] of [['lesson_chunks', 'lesson_id'], ['lesson_documents', 'lesson_id'], ['lesson_class_visibility', 'lesson_id'], ['lessons', 'id']]) {
          try {
            const result = await this.db.client.from(table).delete().in(column, lessonIds);
            if (result.error) throw new Error(result.error.message);
          } catch (cleanupError) { cleanupErrors.push(`${table}: ${(cleanupError as Error).message}`); }
        }
      }
      for (const fullPath of savedPaths) {
        try { fs.unlinkSync(fullPath); } catch (cleanupError) { cleanupErrors.push(`PDF file: ${(cleanupError as Error).message}`); }
      }
      if (cleanupErrors.length) {
        this.removePdfPreview(input.previewId);
        console.error('PDF import cleanup incomplete', cleanupErrors);
        throw new Error(`${(error as Error).message} Cleanup was incomplete; contact support before retrying. Imported lesson IDs: ${lessonIds.join(', ')}.`);
      }
      throw error;
    } finally {
      for (const lessonId of lessonIds) this.materials.invalidate(lessonId);
      preview.publishing = false;
      this.pdfImportScopes.delete(scope);
    }
  }

  /** Rename / re-describe / re-order a lesson. Admin scoped. */
  async updateLessonAsSchoolAdmin(input: {
    schoolId: string;
    lessonId: string;
    title?: string;
    description?: string | null;
    orderIndex?: number;
  }) {
    const schoolId = String(input.schoolId || '').trim();
    const lessonId = String(input.lessonId || '').trim();
    if (!schoolId) throw new Error('schoolId is required');
    if (!lessonId) throw new Error('lessonId is required');
    const lesson = await this.assertLessonInSchool(lessonId, schoolId);

    const changes: any = { updated_at: new Date().toISOString() };
    if (this.pdfImportScopes.has(this.pdfImportScope(schoolId, String(lesson.subject || ''), String(lesson.class_name || '')))) {
      throw new Error('A PDF import is being published for this subject and class. Please edit the lesson after it finishes.');
    }
    if (input.title !== undefined) {
      const title = String(input.title || '').trim();
      if (!title) throw new Error('title cannot be empty');
      changes.title = title;
    }
    if (input.description !== undefined) {
      changes.description = String(input.description || '').trim() || null;
    }
    if (input.orderIndex !== undefined && Number.isFinite(Number(input.orderIndex))) {
      changes.order_index = Number(input.orderIndex);
    }

    this.materials.invalidate(lessonId);
    try {
      await this.db.client.from('lessons').update(changes).eq('id', lessonId);
    } finally {
      this.materials.invalidate(lessonId);
    }

    // The orchard names chapters after the lesson, so a rename must follow
    // through immediately rather than waiting for the next student visit.
    if (changes.title) {
      await this.db.client.from('orchard_chapters').update({ title: changes.title }).eq('lesson_id', lessonId);
      await this.db.client.from('flashcard_decks').update({ chapter_title: changes.title }).eq('lesson_id', lessonId);
    }

    const updated = await this.findLessonById(lessonId);
    return { lesson: updated || { ...lesson, ...changes } };
  }

  /**
   * Delete a lesson and everything derived from it. `lesson_documents`,
   * `lesson_chunks`, `lesson_class_visibility` and `student_lesson_progress`
   * cascade in the DB; `orchard_chapters` and `flashcard_decks` hold soft
   * references, so they are cleaned up here.
   */
  async deleteLessonAsSchoolAdmin(input: { schoolId: string; lessonId: string }) {
    const schoolId = String(input.schoolId || '').trim();
    const lessonId = String(input.lessonId || '').trim();
    if (!schoolId) throw new Error('schoolId is required');
    if (!lessonId) throw new Error('lessonId is required');
    const lesson = await this.assertLessonInSchool(lessonId, schoolId);

    const docs = await this.listLessonDocuments(lessonId);
    if (this.pdfImportScopes.has(this.pdfImportScope(schoolId, String(lesson.subject || ''), String(lesson.class_name || '')))) {
      throw new Error('A PDF import is being published for this subject and class. Please delete the lesson after it finishes.');
    }
    for (const doc of docs.documents || []) this.removeStoredFile(doc?.file_url);

    await this.purgeLessonDerivedData(lessonId);

    // Explicit deletes keep this correct even where the cascade is not in place
    // (e.g. the file-backed mock client used by the offline smoke tests).
    this.materials.invalidate(lessonId);
    try {
      await this.db.client.from('lesson_chunks').delete().eq('lesson_id', lessonId);
      await this.db.client.from('lesson_documents').delete().eq('lesson_id', lessonId);
      await this.db.client.from('lesson_class_visibility').delete().eq('lesson_id', lessonId);
      await this.db.client.from('lessons').delete().eq('id', lessonId);
    } finally {
      this.materials.invalidate(lessonId);
    }

    await this.resequenceSubjectClass(schoolId, String(lesson.subject || ''), String(lesson.class_name || ''));
    return { lessonId, deleted: true };
  }

  /** Drop the orchard chapters and flashcard decks generated from a lesson. */
  private async purgeLessonDerivedData(lessonId: string) {
    const chaptersRes = await this.db.client.from('orchard_chapters').select('id').eq('lesson_id', lessonId);
    const chapterIds = (Array.isArray((chaptersRes as any)?.data) ? (chaptersRes as any).data : [])
      .map((row: any) => String(row?.id || ''))
      .filter(Boolean);
    for (const chapterId of chapterIds) {
      await this.db.client.from('orchard_trees').update({ next_chapter_id: null }).eq('next_chapter_id', chapterId);
      await this.db.client.from('chapter_growth').delete().eq('chapter_id', chapterId);
      await this.db.client.from('orchard_reviews').delete().eq('chapter_id', chapterId);
      await this.db.client.from('orchard_activity').update({ chapter_id: null }).eq('chapter_id', chapterId);
      await this.db.client.from('orchard_chapters').delete().eq('id', chapterId);
    }

    const decksRes = await this.db.client.from('flashcard_decks').select('id').eq('lesson_id', lessonId);
    const deckIds = (Array.isArray((decksRes as any)?.data) ? (decksRes as any).data : [])
      .map((row: any) => String(row?.id || ''))
      .filter(Boolean);
    for (const deckId of deckIds) {
      await this.db.client.from('flashcards').delete().eq('deck_id', deckId);
      await this.db.client.from('flashcard_decks').delete().eq('id', deckId);
    }
  }

  private removeStoredFile(fileUrl: any) {
    const rel = String(fileUrl || '').trim();
    if (!rel.startsWith('/uploads/') && !rel.startsWith('/owner-curriculum/')) return;
    try {
      const full = path.join(process.cwd(), 'local-data', rel.replace(/^\//, ''));
      if (fs.existsSync(full)) fs.unlinkSync(full);
    } catch {
      /* the DB row is the source of truth; a stale file is harmless */
    }
  }

  /**
   * Remove one uploaded PDF. Its extracted chunks go with it, and the derived
   * flashcards are rebuilt from whatever content is left so games and the AI
   * tutor never answer from a document the school has taken down.
   */
  async deleteLessonDocumentAsSchoolAdmin(input: { schoolId: string; lessonId: string; documentId: string }) {
    const schoolId = String(input.schoolId || '').trim();
    const lessonId = String(input.lessonId || '').trim();
    const documentId = String(input.documentId || '').trim();
    if (!documentId) throw new Error('documentId is required');
    await this.assertLessonInSchool(lessonId, schoolId);

    const docRes = await this.db.client.from('lesson_documents').select('*').eq('id', documentId).limit(1);
    const doc = Array.isArray((docRes as any)?.data) ? (docRes as any).data[0] : null;
    if (!doc) throw new Error('Document not found');
    if (String(doc.lesson_id || '') !== lessonId) throw new Error('Document does not belong to this lesson');

    this.materials.invalidate(lessonId);
    try {
      const chunks = await this.db.client.from('lesson_chunks').delete().eq('document_id', documentId);
      if (chunks.error) throw new Error('Unable to remove the indexed document content.');
      const deleted = await this.db.client.from('lesson_documents').delete().eq('id', documentId).eq('lesson_id', lessonId);
      if (deleted.error) throw new Error('Unable to remove the document.');
    } finally {
      this.materials.invalidate(lessonId);
    }
    this.removeStoredFile(doc.file_url);

    // Rebuild the derived content from the remaining chunks (or clear it if the
    // lesson now has none).
    await this.purgeLessonDerivedData(lessonId);
    const remaining = await this.db.client.from('lesson_chunks').select('id').eq('lesson_id', lessonId).limit(1);
    if (Array.isArray((remaining as any)?.data) && (remaining as any).data.length) {
      this.flashcards.generateForLesson(lessonId, { force: true }).catch(() => { /* best-effort */ });
      this.quizRush.generateForLesson(lessonId, { force: true }).catch(() => { /* best-effort */ });
    }

    return { lessonId, documentId, deleted: true };
  }

  async listLessons(params: { teacherId?: string; schoolId?: string; className?: string; subject?: string; lessonId?: string; student?: boolean }) {
    const teacherId = String(params.teacherId || '').trim();
    const schoolId = String(params.schoolId || '').trim();
    const className = String(params.className || '').trim();
    let query = this.db.client.from('lessons').select('*');
    let noLegacyTeachers = false;
    let teacher: any;
    if (teacherId) {
      query = query.eq('teacher_id', teacherId);
      teacher = await this.findTeacherById(teacherId);
    } else if (schoolId) {
      const teachersRes = await this.db.client.from('teachers').select('id').eq('school_id', schoolId);
      const teacherIds = (Array.isArray((teachersRes as any)?.data) ? (teachersRes as any).data : [])
        .map((row: any) => String(row?.id || '').trim())
        .filter(Boolean);
      noLegacyTeachers = !teacherIds.length;
      if (!noLegacyTeachers) query = query.in('teacher_id', teacherIds);
    } else if (params.student) {
      return { lessons: [] };
    }
    if (params.lessonId) query = query.eq('id', String(params.lessonId).trim());
    if (params.subject) query = query.ilike('subject', String(params.subject).trim());

    const res = noLegacyTeachers ? { data: [] } : await query.order('order_index', { ascending: true }).order('created_at', { ascending: true });
    const legacy = (Array.isArray(res.data) ? res.data : []).filter((unit) => !isManagedUnit(unit));
    const inherited = (await managedSchoolUnits(this.db, schoolId || String(teacher?.school_id || '')))
      .filter((unit) => (!className || curriculumKey(unit.class_name) === curriculumKey(className))
        && (!params.subject || curriculumKey(unit.subject) === curriculumKey(params.subject))
        && (!params.lessonId || unit.id === params.lessonId)
        && (!teacherId || (curriculumKey(unit.subject) === curriculumKey(String(teacher?.subject || ''))
          && normalizeGrades(teacher?.grades).some((grade) => curriculumKey(grade) === curriculumKey(unit.class_name)))));
    const lessons = [...legacy, ...inherited];
    if (!lessons.length) return { lessons: [] };

    const lessonIds = lessons.map((l: any) => String(l.id || '')).filter(Boolean);
    const visRes = lessonIds.length
      ? await this.db.client.from('lesson_class_visibility').select('*').in('lesson_id', lessonIds)
      : { data: [] };
    const docRes = lessonIds.length
      ? await this.db.client.from('lesson_documents').select('*').in('lesson_id', lessonIds)
      : { data: [] };

    const visRows: any[] = Array.isArray((visRes as any)?.data) ? (visRes as any).data : [];
    const docRows: any[] = Array.isArray((docRes as any)?.data) ? (docRes as any).data : [];

    const visByLesson = new Map<string, any[]>();
    for (const row of visRows) {
      const key = String(row.lesson_id || '');
      if (!visByLesson.has(key)) visByLesson.set(key, []);
      visByLesson.get(key)!.push(row);
    }

    const docsByLesson = new Map<string, any[]>();
    for (const row of docRows) {
      const key = String(row.lesson_id || '');
      if (!docsByLesson.has(key)) docsByLesson.set(key, []);
      docsByLesson.get(key)!.push(row);
    }

    const lessonList = lessons.map((lesson: any) => {
      const visibility = visByLesson.get(String(lesson.id || '')) || [];
      const visibleClassNames = isManagedUnit(lesson) ? [lesson.class_name] : visibility.filter((v: any) => v.is_visible !== false).map((v: any) => v.class_name);
      const isVisibleForClass = className
        ? isManagedUnit(lesson) || visibility.some((v: any) => String(v.class_name || '') === className && v.is_visible !== false)
        : undefined;

      return {
        ...lesson,
        documentCount: (docsByLesson.get(String(lesson.id || '')) || []).length,
        visibleClassNames,
        isVisibleForClass
      };
    }).filter((lesson: any) => (className ? !!lesson.isVisibleForClass : true));

    return { lessons: lessonList };
  }

  async setLessonVisibility(input: VisibilityInput) {
    const teacherId = String(input.teacherId || '').trim();
    const lessonId = String(input.lessonId || '').trim();
    const classNames = this.normalizeClassNames(input.classNames);
    const isVisible = input.isVisible !== false;

    if (!teacherId) throw new Error('teacherId is required');
    if (!lessonId) throw new Error('lessonId is required');
    if (!classNames.length) throw new Error('classNames is required');

    const lessonRes = await this.db.client.from('lessons').select('*').eq('id', lessonId).limit(1);
    const lesson = Array.isArray((lessonRes as any)?.data) ? (lessonRes as any).data[0] : null;
    if (!lesson) throw new Error('Lesson not found');
    if (String(lesson.teacher_id || '') !== teacherId) throw new Error('Teacher does not own this lesson');

    const existingRes = await this.db.client.from('lesson_class_visibility').select('*').eq('lesson_id', lessonId);
    const existingRows: any[] = Array.isArray((existingRes as any)?.data) ? (existingRes as any).data : [];
    const existingByClass = new Map<string, any>();
    existingRows.forEach((row) => existingByClass.set(String(row.class_name || ''), row));

    const payloads = classNames.map((className) => ({
      lesson_id: lessonId,
      teacher_id: teacherId || null,
      class_name: className,
      is_visible: isVisible
    }));

    const toInsert = payloads.filter((row) => !existingByClass.has(row.class_name));
    const toUpdate = payloads.filter((row) => existingByClass.has(row.class_name));

    this.materials.invalidate(lessonId);
    try {
      if (toUpdate.length) {
        await this.db.client.from('lesson_class_visibility')
          .update({ teacher_id: teacherId, is_visible: isVisible })
          .eq('lesson_id', lessonId)
          .in('class_name', toUpdate.map((row) => row.class_name));
      }

      if (toInsert.length) {
        await this.db.client.from('lesson_class_visibility').insert(toInsert);
      }
    } finally {
      this.materials.invalidate(lessonId);
    }

    return { lessonId, teacherId, classNames, isVisible };
  }

  async uploadLessonDocument(input: UploadInput) {
    const teacherId = String(input.teacherId || '').trim();
    const lessonId = String(input.lessonId || '').trim();
    const fileNameRaw = String(input.fileName || 'lesson.pdf').trim() || 'lesson.pdf';
    const mimeType = String(input.mimeType || 'application/pdf').trim() || 'application/pdf';
    if (!teacherId && !input.managed) throw new Error('teacherId is required');
    if (!lessonId) throw new Error('lessonId is required');
    if (!input.data && !input.filePath) throw new Error('Upload data is required');

    const lessonRes = await this.db.client.from('lessons').select('*').eq('id', lessonId).limit(1);
    const lesson = Array.isArray((lessonRes as any)?.data) ? (lessonRes as any).data[0] : null;
    if (!lesson) throw new Error('Lesson not found');
    if (Boolean(input.managed) !== isManagedUnit(lesson)) throw new Error('Lesson ownership does not match this upload');
    if (String(lesson.teacher_id || '') !== teacherId) throw new Error('Teacher does not own this lesson');

    const saved = this.savePdfUpload({ ...input, fileName: fileNameRaw, mimeType });
    const fileBuffer = fs.readFileSync(saved.fullPath);

    this.materials.invalidate(lessonId);
    const insertedDoc = await this.db.client.from('lesson_documents').insert({
      lesson_id: lessonId,
      teacher_id: input.managed ? null : teacherId,
      file_name: saved.fileName,
      file_url: saved.relativeUrl,
      file_size_bytes: fileBuffer.length,
      mime_type: mimeType,
      extraction_status: 'in_progress'
    }).select('*');

    const doc = Array.isArray((insertedDoc as any)?.data) ? (insertedDoc as any).data[0] : null;
    if (!doc) {
      fs.unlinkSync(saved.fullPath);
      throw new Error((insertedDoc as any)?.error?.message || 'Failed to create lesson document');
    }

    let schoolId = String(input.schoolId || '').trim();
    if (!schoolId && !input.managed) {
      const teacherRow = await this.db.client.from('teachers').select('school_id').eq('id', teacherId).limit(1);
      schoolId = String(Array.isArray((teacherRow as any)?.data) ? (teacherRow as any).data[0]?.school_id || '' : '').trim();
    }
    if (schoolId) {
      const tracked = await this.db.client.from('school_asset_registry').insert([{
        school_id: schoolId,
        teacher_id: teacherId || null,
        asset_type: 'curriculum',
        file_url: saved.relativeUrl
      }]);
      if ((tracked as any)?.error) {
        await this.db.client.from('lesson_documents').delete().eq('id', doc.id);
        try { fs.unlinkSync(saved.fullPath); } catch (_cleanupError) { /* best-effort cleanup */ }
        throw new Error('Could not register the upload for permanent deletion. Please retry.');
      }
    }

    try {
      const extracted = mimeType === 'text/plain'
        ? { pages: [{ pageNumber: 1, text: this.normalizeExtractedText(fileBuffer.toString('utf8')) }], pageCount: 1 }
        : await this.extractPdfPages(fileBuffer);
      if (mimeType === 'text/plain' && !extracted.pages[0]?.text) throw new Error('Paste readable lesson content before saving.');
      const chunkRows: any[] = [];

      for (const page of extracted.pages) {
        const pageChunks = this.chunkText(page.text);
        for (let i = 0; i < pageChunks.length; i += 1) {
          const chunkText = pageChunks[i];
          const embedding = await this.embeddings.embed(chunkText, { targetDim: 384, preferSemantic: true });
          chunkRows.push({
            document_id: doc.id,
            lesson_id: lessonId,
            teacher_id: input.managed ? null : teacherId,
            chunk_text: chunkText,
            chunk_index: chunkRows.length,
            page_number: page.pageNumber,
            embedding
          });
        }
      }

      if (input.managed && !chunkRows.length) throw new Error('No readable teaching content was found.');
      if (chunkRows.length) {
        const chunkInsert = await this.db.client.from('lesson_chunks').insert(chunkRows).select('*');
        if ((chunkInsert as any)?.error) {
          throw new Error((chunkInsert as any)?.error?.message || 'Failed to insert lesson chunks');
        }
      }

      const completed = await this.db.client.from('lesson_documents')
        .update({ extraction_status: 'completed', error_message: null, updated_at: new Date().toISOString() })
        .eq('id', doc.id);
      if (completed.error) throw new Error(`Could not complete lesson indexing: ${completed.error.message}`);

      // Supplementary material must not replace cards students have studied.
      if (!input.managed) {
      this.flashcards.generateForLesson(lessonId, { documentId: doc.id }).then((result) => {
        if (!result.success) console.warn('Uploaded document flashcards could not be prepared', { lessonId, documentId: doc.id, reason: result.reason });
      }).catch((error) => console.warn('Uploaded document flashcards could not be prepared', error));
      this.quizRush.generateForLesson(lessonId, { documentId: doc.id }).then((result) => {
        if (!result.success) console.warn('Uploaded document quiz could not be prepared', { lessonId, documentId: doc.id, reason: result.reason });
      }).catch((error) => console.warn('Uploaded document quiz could not be prepared', error));
      void this.prepareUnitMastery(lessonId);
      }

      return {
        document: { ...doc, extraction_status: 'completed' },
        extractedTextLength: extracted.pages.reduce((sum, page) => sum + page.text.length, 0),
        pageCount: extracted.pageCount,
        chunkCount: chunkRows.length,
        fileUrl: saved.relativeUrl
      };
    } catch (error: any) {
      const message = String(error?.message || error || 'document processing failed');
      await this.db.client.from('lesson_documents')
        .update({ extraction_status: 'failed', error_message: message, updated_at: new Date().toISOString() })
        .eq('id', doc.id);
      return {
        document: { ...doc, extraction_status: 'failed', error_message: message },
        error: message,
        fileUrl: saved.relativeUrl
      };
    } finally {
      this.materials.invalidate(lessonId);
    }
  }

  async uploadLessonDocumentAsSchoolAdmin(input: AdminUploadInput) {
    const schoolId = String(input.schoolId || '').trim();
    const lessonId = String(input.lessonId || '').trim();
    if (!schoolId) throw new Error('schoolId is required');
    if (!lessonId) throw new Error('lessonId is required');

    const lesson = await this.assertLessonInSchool(lessonId, schoolId);
    return this.uploadLessonDocument({
      teacherId: String(lesson.teacher_id || '').trim(),
      lessonId,
      schoolId,
      fileName: input.fileName,
      data: input.data,
      filePath: input.filePath,
      mimeType: input.mimeType
    });
  }

  async saveLessonTextAsSchoolAdmin(input: { schoolId: string; lessonId: string; content: string }) {
    if (typeof input.content !== 'string' || !input.content.trim()) throw new Error('Paste the lesson content before saving.');
    if (input.content.length > 200_000) throw new Error('Pasted lesson content must be at most 200,000 characters. Split longer content into separate lessons.');
    const schoolId = String(input.schoolId || '').trim();
    const lessonId = String(input.lessonId || '').trim();
    if (!schoolId || !lessonId) throw new Error('School and lesson are required.');
    const lesson = await this.assertLessonInSchool(lessonId, schoolId);
    return this.uploadLessonDocument({
      teacherId: String(lesson.teacher_id || '').trim(), lessonId,
      schoolId,
      fileName: `${lesson.title || 'lesson-content'}.txt`, mimeType: 'text/plain',
      data: Buffer.from(input.content.trim(), 'utf8').toString('base64'),
    });
  }

  async listLessonDocuments(lessonId: string) {
    const id = String(lessonId || '').trim();
    if (!id) throw new Error('lessonId is required');
    const res = await this.db.client.from('lesson_documents').select('*').eq('lesson_id', id).order('created_at', { ascending: false });
    return { documents: Array.isArray((res as any)?.data) ? (res as any).data : [] };
  }

  async listLessonDocumentsScoped(params: { lessonId: string; role: string; actorId: string; schoolId?: string; studentClassName?: string }) {
    const lessonId = String(params.lessonId || '').trim();
    const role = String(params.role || '').toLowerCase();
    const actorId = String(params.actorId || '').trim();
    const schoolId = String(params.schoolId || '').trim();
    const studentClassName = String(params.studentClassName || '').trim();
    if (!lessonId) throw new Error('lessonId is required');

    const lesson = await this.findLessonById(lessonId);
    if (!lesson) throw new Error('Lesson not found');
    if (isManagedUnit(lesson)) {
      if (role === 'teacher') {
        const teacher = await this.findTeacherById(actorId);
        const subject = String(teacher?.subject || '').trim();
        if (!subject) throw new Error('Teacher subject not found');
        await assertManagedUnitAccess(this.db, lesson, { schoolId: teacher.school_id, classNames: normalizeGrades(teacher.grades), subject });
      } else if (role === 'student' || role === 'school_admin') {
        await assertManagedUnitAccess(this.db, lesson, { schoolId, classNames: role === 'student' ? [studentClassName] : undefined });
      } else throw new Error('Curriculum access not allowed for this role');
      const result = await this.listLessonDocuments(lessonId);
      return { documents: result.documents.map((doc: any) => ({
        ...doc, file_url: `/curriculum/lessons/${lessonId}/documents/${doc.id}/download`,
      })) };
    }

    if (role.includes('teacher')) {
      if (String(lesson.teacher_id || '') !== actorId) {
        throw new Error('Teacher does not own this lesson');
      }
      return this.listLessonDocuments(lessonId);
    }

    if (role.includes('school_admin')) {
      await this.assertLessonInSchool(lessonId, schoolId);
      return this.listLessonDocuments(lessonId);
    }

    if (role.includes('student')) {
      if (!studentClassName) throw new Error('Student class not found');
      if (schoolId) await this.assertLessonInSchool(lessonId, schoolId);
      const vis = await this.db.client
        .from('lesson_class_visibility')
        .select('*')
        .eq('lesson_id', lessonId)
        .eq('class_name', studentClassName)
        .eq('is_visible', true)
        .limit(1);
      const visible = Array.isArray((vis as any)?.data) && (vis as any).data.length > 0;
      if (!visible) throw new Error('Lesson not visible for this student class');
      return this.listLessonDocuments(lessonId);
    }

    throw new Error('Curriculum access not allowed for this role');
  }
}