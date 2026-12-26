import { Injectable, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash, randomUUID } from 'crypto';
import { SupabaseService } from '../supabase.service';
import { CurriculumMaterialCache } from '../shared/curriculum-material-cache';
import { EmbeddingsService } from '../embeddings/embeddings.service';
import { FlashcardsService } from '../games/flashcards.service';
import { QuizRushService } from '../games/quiz-rush.service';
import { LlmService } from '../llm/llm.service';
import { normalizeGrades } from '../auth/student-auth.service';
import { decodeMultiLessonPdf, readMultiLessonPdf, validatePdfUnits, splitPdfUnits, PdfSourcePage, PdfUnit } from './multi-lesson-pdf';
import { describePdfVisuals, renderPdfPages } from './pdf-visuals';
import { nativeTeachingPages } from './native-pdf';
import { PDF_MAX_BYTES } from './pdf-transfer';
import { assertManagedUnitAccess, curriculumKey, curriculumRows, isManagedUnit, managedSchoolUnits, syllabusKey, ManagedUnit } from './curriculum-scope';
import { cachedMasteryTemplate, MasteryPlan, prepareMasteryTemplate } from '../chat/mastery-path';
import { questionBankIdle, readQuestionBankOverlay, warmQuestionBanks } from '../chat/mastery-question-bank';
import { extractQuestionBank, listQuestionBanks as readQuestionBanks, loadBankItems, ownerQuestionBanks, QuestionBankRow, questionBankTextPages } from './question-bank';
import { cropPdfDiagram, diagramSourceRevision, extractPdfDiagramCandidates } from './pdf-diagrams';
import { DiagramMatchOption, matchDiagram } from './diagram-matching';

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

@Injectable()
export class CurriculumService implements OnModuleInit, OnModuleDestroy {
  private readonly pdfImportPreviews = new Map<string, PdfImportPreview>();
  private readonly pdfImportScopes = new Set<string>();
  private pdfAnalysisCount = 0;
  private pdfProcessing = false;
  private readonly diagramJobs = new Map<string, Promise<void>>();
  private readonly diagramBackfills = new Map<string, Promise<void>>();
  private diagramBackfillTail = Promise.resolve();
  private readonly diagramMatching = new Map<string, Promise<void>>();
  private readonly diagramMatchingRequested = new Set<string>();
  private readonly diagramMatchingErrors = new Map<string, string>();
  private readonly diagramMatchingCompleted = new Map<string, number>();
  private readonly diagramMatchingRetries = new Map<string, NodeJS.Timeout>();
  private diagramMatchingStartup?: NodeJS.Timeout;
  private diagramMatchingStopped = false;
  private diagramMatchingTail = Promise.resolve();

  onModuleInit() {
    this.diagramMatchingStartup = setTimeout(() => {
      void this.startExistingDiagramMatching().catch((error) =>
        console.warn('Automatic diagram matching startup failed', { reason: error instanceof Error ? error.message : 'Unknown error' }));
    }, 5000);
    this.diagramMatchingStartup.unref();
  }

  onModuleDestroy() {
    this.diagramMatchingStopped = true;
    if (this.diagramMatchingStartup) clearTimeout(this.diagramMatchingStartup);
    for (const timer of this.diagramMatchingRetries.values()) clearTimeout(timer);
    this.diagramMatchingRetries.clear();
  }

  private async startExistingDiagramMatching() {
    for (let offset = 0; !this.diagramMatchingStopped; offset += 500) {
      const sources = curriculumRows<{ curriculum_school_id: string | null; curriculum_syllabus: string | null }>(
        await this.db.client.from('curriculum_diagram_sources').select('curriculum_school_id,curriculum_syllabus')
          .eq('status', 'completed').order('id').range(offset, offset + 499));
      for (const source of sources) {
        if (source.curriculum_school_id) this.queueDiagramMatching({ column: 'curriculum_school_id', value: source.curriculum_school_id });
        else if (source.curriculum_syllabus) this.queueDiagramMatching({ column: 'curriculum_syllabus', value: source.curriculum_syllabus });
      }
      if (sources.length < 500) return;
    }
  }

  private localCurriculumFile(fileUrl: string) {
    const match = /^\/(owner-curriculum|uploads\/curriculum)\/([A-Za-z0-9_.-]+)$/.exec(String(fileUrl || ''));
    if (!match || path.basename(match[2]) !== match[2]) throw new Error('The source PDF is not available for diagram preparation.');
    return path.join(process.cwd(), 'local-data', match[1], match[2]);
  }

  private diagramFile(fileUrl: string) {
    const match = /^\/curriculum-diagrams\/([0-9a-f-]{36})\.png$/i.exec(String(fileUrl || ''));
    if (!match) throw new Error('Diagram file is unavailable.');
    return path.join(process.cwd(), 'local-data', 'curriculum-diagrams', `${match[1]}.png`);
  }

  private async removeDiagramSource(sourceRecordId: string) {
    const diagrams = await this.db.client.from('curriculum_diagrams').select('id,file_url').eq('source_record_id', sourceRecordId);
    for (const row of Array.isArray(diagrams.data) ? diagrams.data : []) {
      try { fs.unlinkSync(this.diagramFile(String(row.file_url || ''))); } catch { /* source removal is best effort */ }
      try { fs.unlinkSync(this.diagramMatchStateFile(String(row.id || ''))); } catch { /* source removal is best effort */ }
    }
    await this.db.client.from('curriculum_diagrams').delete().eq('source_record_id', sourceRecordId);
    await this.db.client.from('curriculum_diagram_sources').delete().eq('id', sourceRecordId);
  }

  private prepareDiagramSource(input: {
    sourceKind: 'unit_document' | 'question_bank';
    sourceId: string;
    fileUrl: string;
    unit?: ManagedUnit;
    bank?: Pick<QuestionBankRow, 'curriculum_syllabus' | 'curriculum_school_id' | 'class_name' | 'subject'>;
  }, retry = false) {
    const key = `${input.sourceKind}:${input.sourceId}`;
    if (this.diagramJobs.has(key)) return this.diagramJobs.get(key)!;
    const job = this.runDiagramPreparation(input, retry).finally(() => this.diagramJobs.delete(key));
    this.diagramJobs.set(key, job);
    return job;
  }

  private async runDiagramPreparation(input: {
    sourceKind: 'unit_document' | 'question_bank';
    sourceId: string;
    fileUrl: string;
    unit?: ManagedUnit;
    bank?: Pick<QuestionBankRow, 'curriculum_syllabus' | 'curriculum_school_id' | 'class_name' | 'subject'>;
  }, retry: boolean) {
    const filePath = this.localCurriculumFile(input.fileUrl);
    const buffer = await fs.promises.readFile(filePath);
    const sourceRevision = diagramSourceRevision(buffer);
    const scope = input.unit || input.bank;
    if (!scope) throw new Error('Diagram source scope is unavailable.');
    const record = {
      source_kind: input.sourceKind, source_id: input.sourceId,
      curriculum_syllabus: input.unit?.curriculum_syllabus ?? input.bank?.curriculum_syllabus ?? null,
      curriculum_school_id: input.unit?.curriculum_school_id ?? input.bank?.curriculum_school_id ?? null,
      class_name: scope.class_name, subject: scope.subject,
      lesson_id: input.unit?.id ?? null, file_url: input.fileUrl, source_revision: sourceRevision,
    };
    const existingResult = await this.db.client.from('curriculum_diagram_sources').select('*')
      .eq('source_kind', input.sourceKind).eq('source_id', input.sourceId).eq('source_revision', sourceRevision).limit(1);
    const existing = Array.isArray(existingResult.data) ? existingResult.data[0] : null;
    if (existing && (!retry || existing.status !== 'failed')) return;
    let sourceRecordId = String(existing?.id || '');
    if (sourceRecordId) {
      await this.removeDiagramSource(sourceRecordId);
      const inserted = await this.db.client.from('curriculum_diagram_sources').insert([{ ...record, id: sourceRecordId, status: 'processing', error_message: null }]).select();
      if (inserted.error) throw new Error('Diagram preparation could not be restarted.');
    } else {
      const inserted = await this.db.client.from('curriculum_diagram_sources').insert([{ ...record, status: 'processing' }]).select();
      if (inserted.error || !Array.isArray(inserted.data) || !inserted.data[0]?.id) throw new Error('Diagram preparation could not be recorded.');
      sourceRecordId = String(inserted.data[0].id);
    }
    const savedFiles: string[] = [];
    try {
      const pages = await readMultiLessonPdf(buffer);
      const directory = path.join(process.cwd(), 'local-data', 'curriculum-diagrams');
      await fs.promises.mkdir(directory, { recursive: true });
      for await (const candidate of extractPdfDiagramCandidates(buffer, pages, this.llm)) {
        const id = randomUUID();
        const fileUrl = `/curriculum-diagrams/${id}.png`;
        const fullPath = this.diagramFile(fileUrl);
        await fs.promises.writeFile(fullPath, candidate.image, { flag: 'wx' });
        savedFiles.push(fullPath);
        const inserted = await this.db.client.from('curriculum_diagrams').insert([{
          id, source_record_id: sourceRecordId, lesson_id: input.unit?.id ?? null,
          page_number: candidate.pageNumber, bounds: candidate.bounds, description: candidate.description,
          file_url: fileUrl, status: 'pending',
        }]);
        if (inserted.error) throw new Error('An extracted diagram could not be saved.');
      }
      const completed = await this.db.client.from('curriculum_diagram_sources')
        .update({ status: 'completed', error_message: null, updated_at: new Date().toISOString() }).eq('id', sourceRecordId);
      if (completed.error) throw new Error('Diagram preparation could not be completed.');
      const target: OwnerTarget = record.curriculum_school_id
        ? { column: 'curriculum_school_id', value: record.curriculum_school_id }
        : { column: 'curriculum_syllabus', value: String(record.curriculum_syllabus) };
      this.queueDiagramMatching(target);
    } catch (error) {
      for (const file of savedFiles) {
        try { await fs.promises.unlink(file); } catch { /* cleanup after failed extraction */ }
      }
      await this.db.client.from('curriculum_diagrams').delete().eq('source_record_id', sourceRecordId);
      await this.db.client.from('curriculum_diagram_sources').update({
        status: 'failed', error_message: (error instanceof Error ? error.message : 'Diagram extraction failed.').slice(0, 300),
        updated_at: new Date().toISOString(),
      }).eq('id', sourceRecordId);
      throw error;
    }
  }

  private async prepareUnitDiagrams(unit: ManagedUnit) {
    if (!isManagedUnit(unit)) return;
    const docs = await this.db.client.from('lesson_documents').select('id,file_url').eq('lesson_id', unit.id);
    if (docs.error) throw new Error('Unit documents could not be checked for diagrams.');
    for (const doc of Array.isArray(docs.data) ? docs.data : []) {
      if (String(doc.file_url || '').startsWith('/owner-curriculum/')) {
        await this.prepareDiagramSource({ sourceKind: 'unit_document', sourceId: String(doc.id), fileUrl: String(doc.file_url), unit });
      }
    }
  }

  private async prepareQuestionBankDiagrams(bank: QuestionBankRow) {
    if (bank.status !== 'completed' || !bank.file_url?.startsWith('/owner-curriculum/')) return;
    await this.prepareDiagramSource({ sourceKind: 'question_bank', sourceId: bank.id, fileUrl: bank.file_url, bank });
  }

  async retryOwnerDiagramSource(target: OwnerTarget, sourceRecordId: string) {
    await this.validateOwnerTarget(target);
    const source = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_diagram_sources').select('*')
      .eq('id', sourceRecordId).eq(target.column, target.value).limit(1))[0];
    if (!source || source.status !== 'failed') throw new Error('Only a failed diagram preparation can be retried.');
    if (source.source_kind === 'unit_document') {
      const unit = await this.findLessonById(String(source.lesson_id || ''));
      const docs = await this.db.client.from('lesson_documents').select('id,file_url')
        .eq('id', source.source_id).eq('lesson_id', source.lesson_id).limit(1);
      const doc = Array.isArray(docs.data) ? docs.data[0] : null;
      if (!unit || !doc) throw new Error('The source Unit document is no longer available.');
      void this.prepareDiagramSource({
        sourceKind: 'unit_document', sourceId: String(source.source_id), fileUrl: String(doc.file_url), unit,
      }, true).catch((error) => console.warn('Unit diagram retry failed', { sourceId: sourceRecordId, reason: error instanceof Error ? error.message : 'Unknown error' }));
    } else {
      const banks = await this.db.client.from('curriculum_question_banks').select('*').eq('id', source.source_id).limit(1);
      const bank = Array.isArray(banks.data) ? banks.data[0] as QuestionBankRow : undefined;
      if (!bank || bank.status !== 'completed') throw new Error('The source question bank is no longer available.');
      void this.prepareDiagramSource({
        sourceKind: 'question_bank', sourceId: bank.id, fileUrl: String(bank.file_url || ''), bank,
      }, true).catch((error) => console.warn('Question-bank diagram retry failed', { sourceId: sourceRecordId, reason: error instanceof Error ? error.message : 'Unknown error' }));
    }
    return { success: true };
  }

  private queueDiagramBackfill(target: OwnerTarget) {
    const key = `${target.column}:${target.value}`;
    if (this.diagramBackfills.has(key)) return;
    const job = this.diagramBackfillTail.then(async () => {
      const [units, bankResult, sourceResult] = await Promise.all([
        this.ownerUnits(target),
        this.db.client.from('curriculum_question_banks').select('*').eq(target.column, target.value).eq('status', 'completed'),
        this.db.client.from('curriculum_diagram_sources').select('source_kind,source_id').eq(target.column, target.value),
      ]);
      const banks = curriculumRows<QuestionBankRow>(bankResult);
      const known = new Set(curriculumRows<{ source_kind: string; source_id: string }>(sourceResult)
        .map((source) => `${source.source_kind}:${source.source_id}`));
      const activeUnits = new Map(units.filter((unit) => unit.is_active).map((unit) => [unit.id, unit]));
      const docs = activeUnits.size ? curriculumRows<{ id: string; lesson_id: string; file_url: string }>(
        await this.db.client.from('lesson_documents').select('id,lesson_id,file_url').in('lesson_id', [...activeUnits.keys()])) : [];
      const prepare = async (input: Parameters<CurriculumService['prepareDiagramSource']>[0]) => {
        if (known.has(`${input.sourceKind}:${input.sourceId}`)) return;
        try { await this.prepareDiagramSource(input); }
        catch (error) {
          console.warn('Diagram backfill source failed', { sourceId: input.sourceId, reason: error instanceof Error ? error.message : 'Unknown error' });
        }
      };
      for (const doc of docs) {
        const unit = activeUnits.get(doc.lesson_id);
        if (unit && doc.file_url?.startsWith('/owner-curriculum/')) {
          await prepare({ sourceKind: 'unit_document', sourceId: doc.id, fileUrl: doc.file_url, unit });
        }
      }
      for (const bank of banks) {
        if (bank.file_url?.startsWith('/owner-curriculum/')) {
          await prepare({ sourceKind: 'question_bank', sourceId: bank.id, fileUrl: bank.file_url, bank });
        }
      }
    }).catch((error) => {
      console.warn('Diagram backfill failed', { scope: target.column, reason: error instanceof Error ? error.message : 'Unknown error' });
    }).finally(() => this.diagramBackfills.delete(key));
    this.diagramBackfills.set(key, job);
    this.diagramBackfillTail = job;
  }

  private diagramMatchStateFile(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid diagram identifier.');
    return path.join(process.cwd(), 'local-data', 'diagram-matching', `${id}.json`);
  }

  private async diagramMatchState(id: string): Promise<{ fingerprint: string; status: string; message: string; at: number } | undefined> {
    try {
      const value: unknown = JSON.parse(await fs.promises.readFile(this.diagramMatchStateFile(id), 'utf8'));
      if (!value || typeof value !== 'object') throw new Error('Invalid matching state.');
      const state = value as Record<string, unknown>;
      if (typeof state.fingerprint !== 'string' || typeof state.status !== 'string' ||
          typeof state.message !== 'string' || typeof state.at !== 'number') throw new Error('Invalid matching state.');
      return { fingerprint: state.fingerprint, status: state.status, message: state.message, at: state.at };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new Error('Diagram matching status could not be read.');
    }
  }

  private async saveDiagramMatchState(id: string, fingerprint: string, status: string, message: string) {
    const file = this.diagramMatchStateFile(id);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(temporary, JSON.stringify({ fingerprint, status, message, at: Date.now() }), { flag: 'wx' });
      await fs.promises.rename(temporary, file);
    } finally {
      try { await fs.promises.unlink(temporary); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }

  private queueDiagramMatching(target: OwnerTarget) {
    if (this.diagramMatchingStopped) return;
    const key = `${target.column}:${target.value}`;
    if (this.diagramMatching.has(key)) {
      this.diagramMatchingRequested.add(key);
      return;
    }
    const job = this.diagramMatchingTail.then(async () => {
      this.diagramMatchingErrors.delete(key);
      let retry = false;
      for (let offset = 0; ; offset += 500) {
        const sources = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_diagram_sources')
          .select('*').eq(target.column, target.value).eq('status', 'completed').order('id').range(offset, offset + 499));
        for (const source of sources) {
          if (this.diagramMatchingStopped) return;
          try { retry = await this.matchDiagramSource(target, source) || retry; }
          catch (error) {
            retry = true;
            this.diagramMatchingErrors.set(key, 'Some diagrams could not be matched automatically. Refresh diagrams to retry.');
            console.warn('Automatic diagram matching failed', { sourceId: source.id, reason: error instanceof Error ? error.message : 'Unknown error' });
          }
        }
        if (sources.length < 500) break;
      }
      const prior = this.diagramMatchingRetries.get(key);
      if (prior) clearTimeout(prior);
      this.diagramMatchingRetries.delete(key);
      if (retry && !this.diagramMatchingStopped) {
        const timer = setTimeout(() => {
          this.diagramMatchingRetries.delete(key);
          this.queueDiagramMatching(target);
        }, 10 * 60_000);
        timer.unref();
        this.diagramMatchingRetries.set(key, timer);
      }
    }).catch((error) => {
      this.diagramMatchingErrors.set(key, 'Automatic diagram matching could not start. Refresh diagrams to retry.');
      console.warn('Automatic diagram matching queue failed', { scope: target.column, reason: error instanceof Error ? error.message : 'Unknown error' });
    }).finally(() => {
      this.diagramMatching.delete(key);
      this.diagramMatchingCompleted.set(key, Date.now());
      if (this.diagramMatchingRequested.delete(key)) this.queueDiagramMatching(target);
    });
    this.diagramMatching.set(key, job);
    this.diagramMatchingTail = job;
  }

  private async diagramMatchOptions(target: OwnerTarget, source: Record<string, any>) {
    const options = new Map<number, DiagramMatchOption[]>();
    const eligible = (unit: ManagedUnit) => unit.is_active && isManagedUnit(unit) &&
      curriculumKey(unit.class_name) === curriculumKey(String(source.class_name)) &&
      curriculumKey(unit.subject) === curriculumKey(String(source.subject));
    if (source.source_kind === 'unit_document') {
      const [unit, docs] = await Promise.all([
        this.findLessonById(String(source.lesson_id)),
        this.db.client.from('lesson_documents').select('id,file_url').eq('id', source.source_id).eq('lesson_id', source.lesson_id).limit(1),
      ]);
      if (!unit || !eligible(unit) || String(unit[target.column] || '') !== target.value ||
          !curriculumRows<{ file_url: string }>(docs).some((doc) => doc.file_url === source.file_url)) return undefined;
      const plan = await cachedMasteryTemplate(this.db, unit, true);
      if (!plan?.concepts.length) return undefined;
      if (new Set(plan.concepts.map((concept) => concept.title)).size !== plan.concepts.length) return undefined;
      options.set(0, plan.concepts.map((concept, index) => ({
        id: `${unit.id}:${index}`, label: concept.title,
        context: [concept.teach, ...(concept.points || [])].filter(Boolean).join(' ').slice(0, 1000),
      })));
      return { options, links: new Map(options.get(0)!.map((option) => [option.id, {
        lesson_id: unit.id, concept_title: option.label, bank_item_id: null,
      }])) };
    }
    if (source.source_kind !== 'question_bank') return undefined;
    const bank = curriculumRows<QuestionBankRow>(await this.db.client.from('curriculum_question_banks').select('*')
      .eq('id', source.source_id).eq(target.column, target.value).eq('status', 'completed').limit(1))[0];
    if (!bank || bank.file_url !== source.file_url ||
        curriculumKey(bank.class_name) !== curriculumKey(String(source.class_name)) ||
        curriculumKey(bank.subject) !== curriculumKey(String(source.subject))) return undefined;
    const [unitLinks, items, allUnits] = await Promise.all([
      this.db.client.from('curriculum_question_bank_units').select('lesson_id').eq('bank_id', bank.id),
      loadBankItems(this.db, bank.id),
      target.column === 'curriculum_school_id' ? managedSchoolUnits(this.db, target.value, true) : this.ownerUnits(target),
    ]);
    const linked = curriculumRows<{ lesson_id: string }>(unitLinks);
    if (linked.length > 1) return undefined;
    const units = allUnits.filter((unit) => eligible(unit) && (!('hidden' in unit) || !unit.hidden) &&
      (!linked.length || linked[0].lesson_id === unit.id));
    if (!units.length) return undefined;
    const placements = new Map<string, Array<{ lessonId: string; concept: string }>>();
    for (const unit of units) {
      const plan = await cachedMasteryTemplate(this.db, unit, true);
      if (!plan?.concepts.length) return undefined;
      const overlay = await readQuestionBankOverlay(this.db, unit.id, bank.id, plan.concepts);
      if (!overlay) return undefined;
      overlay.concepts.forEach((entries, index) => entries.forEach((entry) => {
        const found = placements.get(entry.id) || [];
        found.push({ lessonId: unit.id, concept: plan.concepts[index].title });
        placements.set(entry.id, found);
      }));
    }
    const links = new Map<string, { lesson_id: string; concept_title: null; bank_item_id: string }>();
    for (const item of items) {
      const placed = placements.get(item.id);
      if (!item.page_number || placed?.length !== 1) continue;
      const option = { id: item.id, label: item.question.slice(0, 1500), context: placed[0].concept };
      const pageOptions = options.get(item.page_number) || [];
      pageOptions.push(option);
      options.set(item.page_number, pageOptions);
      links.set(item.id, { lesson_id: placed[0].lessonId, concept_title: null, bank_item_id: item.id });
    }
    return { options, links };
  }

  private async matchDiagramSource(target: OwnerTarget, source: Record<string, any>) {
    const rows: Array<Record<string, any>> = [];
    for (let offset = 0; ; offset += 500) {
      const page = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_diagrams').select('*')
        .eq('source_record_id', source.id).eq('status', 'pending').is('reviewed_at', null).order('id').range(offset, offset + 499));
      rows.push(...page);
      if (page.length < 500) break;
    }
    if (!rows.length) return false;
    const available = await this.diagramMatchOptions(target, source);
    if (!available) return true;
    const pending: Array<{ row: Record<string, any>; options: DiagramMatchOption[]; fingerprint: string }> = [];
    let retry = false;
    for (const row of rows) {
      const options = available.options.get(source.source_kind === 'unit_document' ? 0 : row.page_number) || [];
      if (!options.length || options.length > 40) continue;
      const fingerprint = createHash('sha256').update(JSON.stringify([
        'matching-v1', source.source_revision, row.page_number, row.bounds, row.description, options,
        options.map((option) => available.links.get(option.id)),
      ])).digest('hex');
      const state = await this.diagramMatchState(String(row.id));
      if (state?.fingerprint === fingerprint && (state.status !== 'error' || Date.now() - state.at < 10 * 60_000)) {
        if (state.status === 'error') retry = true;
        continue;
      }
      pending.push({ row, options, fingerprint });
    }
    if (!pending.length) return retry;
    const buffer = await fs.promises.readFile(this.localCurriculumFile(String(source.file_url)));
    if (diagramSourceRevision(buffer) !== source.source_revision) throw new Error('The source PDF changed; its diagrams need to be prepared again.');
    const pages = await readMultiLessonPdf(buffer);
    const pageNumbers = new Set(pending.map(({ row }) => Number(row.page_number)));
    for await (const rendered of renderPdfPages(buffer, pages.filter((page) => pageNumbers.has(page.pageNumber)))) {
      for (const candidate of pending.filter(({ row }) => row.page_number === rendered.source.pageNumber)) {
        const { row, fingerprint, options } = candidate;
        try {
          const crop = await fs.promises.readFile(this.diagramFile(String(row.file_url)));
          const match = await matchDiagram(this.llm, {
            kind: source.source_kind, pageNumber: row.page_number, pageText: rendered.source.text,
            pageImage: rendered.imageBase64, cropImage: crop.toString('base64'), description: String(row.description), options,
          });
          if (!match) {
            await this.saveDiagramMatchState(String(row.id), fingerprint, 'review', 'Needs owner review: the diagram or its link was uncertain.');
            continue;
          }
          const currentSource = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_diagram_sources').select('*')
            .eq('id', source.id).eq(target.column, target.value).eq('status', 'completed').limit(1))[0];
          if (!currentSource || ['source_revision', 'file_url', 'source_kind', 'source_id', 'lesson_id', 'class_name', 'subject']
            .some((key) => currentSource[key] !== source[key]) ||
              diagramSourceRevision(await fs.promises.readFile(this.localCurriculumFile(String(source.file_url)))) !== source.source_revision) continue;
          const current = await this.diagramMatchOptions(target, currentSource);
          const currentOptions = current?.options.get(source.source_kind === 'unit_document' ? 0 : row.page_number);
          const link = current?.links.get(match.id);
          if (!link || JSON.stringify(currentOptions) !== JSON.stringify(options) ||
              JSON.stringify(link) !== JSON.stringify(available.links.get(match.id))) { retry = true; continue; }
          const result = await this.db.client.from('curriculum_diagrams').update({
            ...link, status: 'approved', reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          }).eq('id', row.id).eq('source_record_id', source.id).eq('status', 'pending').is('reviewed_at', null).select('id');
          if (result.error) throw new Error('The matched diagram could not be published.');
          if (Array.isArray(result.data) && result.data.length) {
            await this.saveDiagramMatchState(String(row.id), fingerprint, 'approved', 'Automatically matched and published.');
          }
        } catch (error) {
          retry = true;
          console.warn('Automatic diagram review failed', { diagramId: row.id, reason: error instanceof Error ? error.message : 'Unknown error' });
          await this.saveDiagramMatchState(String(row.id), fingerprint, 'error', 'Automatic matching failed. Refresh diagrams later to retry.');
        }
      }
      return retry;
    }
  }

  async listOwnerDiagrams(target: OwnerTarget, page = 0) {
    await this.validateOwnerTarget(target);
    if (!Number.isSafeInteger(page) || page < 0 || page > 10000) throw new Error('Invalid diagram page.');
    const pageSize = 100;
    const sources = curriculumRows<{
      id: string; source_kind: 'unit_document' | 'question_bank'; status: string; error_message: string | null; file_url: string;
    }>(await this.db.client.from('curriculum_diagram_sources')
      .select('id,source_kind,status,error_message,file_url').eq(target.column, target.value));
    const sourceIds = sources.map((source) => String(source.id));
    const diagramRows = sourceIds.length
      ? curriculumRows<{ id: string; source_record_id: string; page_number: number; description: string; status: string; lesson_id: string | null; concept_title: string | null; bank_item_id: string | null }>(
        await this.db.client.from('curriculum_diagrams').select('id,source_record_id,page_number,description,status,lesson_id,concept_title,bank_item_id')
          .in('source_record_id', sourceIds).neq('status', 'rejected').order('status', { ascending: false }).order('id')
          .range(page * pageSize, (page + 1) * pageSize))
      : [];
    this.queueDiagramBackfill(target);
    const matchingKey = `${target.column}:${target.value}`;
    if (!this.diagramMatching.has(matchingKey) && Date.now() - (this.diagramMatchingCompleted.get(matchingKey) || 0) > 60_000) {
      this.queueDiagramMatching(target);
    }
    const sourceById = new Map(sources.map((source) => [source.id, source]));
    const visibleRows = diagramRows.slice(0, pageSize);
    const states = await Promise.all(visibleRows.map(async (row) => {
      try { return await this.diagramMatchState(String(row.id)); }
      catch {
        return { fingerprint: '', status: 'error', message: 'Automatic matching status could not be read.', at: 0 };
      }
    }));
    return {
      matchingInProgress: this.diagramMatching.has(matchingKey),
      matchingError: this.diagramMatchingErrors.get(matchingKey) || '',
      hasMore: diagramRows.length > pageSize,
      sources: sources.map((source) => ({
        id: String(source.id), kind: source.source_kind, status: source.status, errorMessage: source.error_message || '',
        sourceName: source.file_url ? path.basename(String(source.file_url)) : '',
      })),
      diagrams: visibleRows.map((diagram, index) => {
        const source = sourceById.get(String(diagram.source_record_id));
        return {
          id: String(diagram.id), sourceId: String(diagram.source_record_id), pageNumber: Number(diagram.page_number),
          description: String(diagram.description || ''), status: String(diagram.status),
          lessonId: diagram.lesson_id ? String(diagram.lesson_id) : '',
          conceptTitle: diagram.concept_title || '', bankItemId: diagram.bank_item_id || '',
          matchingMessage: diagram.status === 'pending' ? states[index]?.message || '' : '',
          sourceKind: source?.source_kind || '', sourceName: source?.file_url ? path.basename(String(source.file_url)) : '',
        };
      }),
    };
  }

  async ownerDiagramPreview(target: OwnerTarget, diagramId: string) {
    await this.validateOwnerTarget(target);
    const diagram = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_diagrams').select('*').eq('id', diagramId).limit(1))[0];
    if (!diagram) throw new Error('Diagram not found.');
    const source = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_diagram_sources').select('*')
      .eq('id', diagram.source_record_id).eq(target.column, target.value).limit(1))[0];
    if (!source) throw new Error('Diagram not found in this curriculum.');
    const [image, options] = await Promise.all([
      fs.promises.readFile(this.diagramFile(String(diagram.file_url))),
      source.source_kind === 'unit_document' ? (async () => {
        const unit = await this.findLessonById(String(source.lesson_id));
        const plan = unit && isManagedUnit(unit) ? await cachedMasteryTemplate(this.db, unit, true) : undefined;
        return { concepts: plan?.concepts.map((concept) => concept.title) || [] };
      })() : (async () => {
        const [items, units] = await Promise.all([
          this.db.client.from('curriculum_question_bank_items').select('id,question').eq('bank_id', source.source_id).order('item_index'),
          target.column === 'curriculum_school_id' ? managedSchoolUnits(this.db, target.value, true) : this.ownerUnits(target, source.subject, source.class_name),
        ]);
        return {
          questions: curriculumRows<{ id: string; question: string }>(items),
          units: units.filter((unit) => unit.is_active && curriculumKey(unit.class_name) === curriculumKey(source.class_name) &&
            curriculumKey(unit.subject) === curriculumKey(source.subject)).map(({ id, title }) => ({ id, title })),
        };
      })(),
    ]);
    return { success: true, imageDataUrl: `data:image/png;base64,${image.toString('base64')}`, ...options };
  }

  async reviewOwnerDiagram(target: OwnerTarget, input: {
    diagramId: string; status: 'approved' | 'rejected'; lessonId?: string; conceptTitle?: string; bankItemId?: string;
  }) {
    await this.validateOwnerTarget(target);
    if (!['approved', 'rejected'].includes(input.status)) throw new Error('Choose approve or reject.');
    const diagram = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_diagrams').select('*')
      .eq('id', input.diagramId).limit(1))[0];
    if (!diagram) throw new Error('Diagram not found.');
    const source = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_diagram_sources').select('*')
      .eq('id', diagram.source_record_id).eq(target.column, target.value).limit(1))[0];
    if (!source) throw new Error('Diagram not found in this curriculum.');
    let link: Record<string, unknown> = { lesson_id: null, bank_item_id: null, concept_title: null };
    if (input.status === 'approved') {
      const unit = await this.findLessonById(String(input.lessonId || ''));
      if (!unit || !isManagedUnit(unit as ManagedUnit) ||
          curriculumKey(String(unit.class_name || '')) !== curriculumKey(String(source.class_name || '')) ||
          curriculumKey(String(unit.subject || '')) !== curriculumKey(String(source.subject || ''))) {
        throw new Error('Choose a Unit in this curriculum with the same class and subject.');
      }
      if (target.column === 'curriculum_school_id') {
        await assertManagedUnitAccess(this.db, unit as ManagedUnit, { schoolId: target.value, classNames: [String(source.class_name)] });
      } else if (syllabusKey(String(unit.curriculum_syllabus || '')) !== target.value) {
        throw new Error('Choose a Unit from this syllabus library.');
      }
      if (source.source_kind === 'unit_document') {
        if (String(source.lesson_id) !== String(unit.id)) throw new Error('A textbook diagram must remain linked to its source Unit.');
        const plan = await cachedMasteryTemplate(this.db, unit as ManagedUnit, true);
        const concept = plan?.concepts.find((item) => item.title === String(input.conceptTitle || '').trim());
        if (!concept) throw new Error('Choose a concept from this Unit’s prepared Mastery Path.');
        link = { lesson_id: unit.id, bank_item_id: null, concept_title: concept.title };
      } else {
        const item = curriculumRows<Record<string, any>>(await this.db.client.from('curriculum_question_bank_items').select('id')
          .eq('id', String(input.bankItemId || '')).eq('bank_id', source.source_id).limit(1))[0];
        if (!item) throw new Error('Choose a question from this question-bank PDF.');
        link = { lesson_id: unit.id, bank_item_id: item.id, concept_title: null };
      }
    }
    const result = await this.db.client.from('curriculum_diagrams').update({
      ...link, status: input.status, reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', diagram.id);
    if (result.error) throw new Error('Diagram review could not be saved.');
    return { success: true };
  }

  private async approvedMasteryDiagrams(unitId: string, conceptTitle: string, bankItemId?: string) {
    const query = this.db.client.from('curriculum_diagrams').select('id,page_number,description,file_url,bank_item_id,concept_title')
      .eq('lesson_id', unitId).eq('status', 'approved');
    const result = await query.limit(200);
    if (result.error) return [];
    const matches = (Array.isArray(result.data) ? result.data : []).filter((diagram: any) => bankItemId
      ? String(diagram.bank_item_id || '') === bankItemId
      : !diagram.bank_item_id && String(diagram.concept_title || '') === conceptTitle).slice(0, 4);
    const diagrams = [];
    for (const diagram of matches) {
      try {
        const image = await fs.promises.readFile(this.diagramFile(String(diagram.file_url)));
        if (image.length > 2_000_000) continue;
        diagrams.push({
          id: String(diagram.id), pageNumber: Number(diagram.page_number), description: String(diagram.description || ''),
          imageDataUrl: `data:image/png;base64,${image.toString('base64')}`,
        });
      } catch { console.warn('Approved curriculum diagram could not be read', { diagramId: diagram.id }); }
    }
    return diagrams;
  }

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
      const unit = await this.findLessonById(id);
      if (unit) void this.prepareUnitDiagrams(unit).catch((error) =>
        console.warn('New Unit diagram preparation failed', { lessonId: id, reason: error instanceof Error ? error.message : 'Unknown error' }));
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
        const target: OwnerTarget | undefined = unit.curriculum_school_id
          ? { column: 'curriculum_school_id', value: unit.curriculum_school_id }
          : unit.curriculum_syllabus ? { column: 'curriculum_syllabus', value: unit.curriculum_syllabus } : undefined;
        if (target) this.queueDiagramMatching(target);
        void this.warmUnitQuestionBanks(unit, plan).then(() => questionBankIdle()).then(() => {
          if (target) this.queueDiagramMatching(target);
        }).catch((error) => console.warn('Diagram matching could not be scheduled', { lessonId, reason: error instanceof Error ? error.message : 'Unknown error' }));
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

  listQuestionBanks(target: OwnerTarget) {
    return readQuestionBanks(this.db, target);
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
    }).then(() => questionBankIdle()).then(() => this.queueDiagramMatching(target))
      .catch((error) => console.warn('Diagram matching could not be scheduled', { bankId, reason: error instanceof Error ? error.message : 'Unknown error' }));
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
      const { pages } = await this.extractPdfPages(buffer);
      const questions = await extractQuestionBank(this.llm, pages, subject);
      await this.insertQuestionBankItems(id, questions);
      await this.completeQuestionBank(id, questions.length);
      this.warmUploadedQuestionBank(target, id, input.className, subject, unitId);
      void this.prepareQuestionBankDiagrams({
        id, curriculum_school_id: target.column === 'curriculum_school_id' ? target.value : null,
        curriculum_syllabus: target.column === 'curriculum_syllabus' ? target.value : null,
        class_name: input.className, subject, file_name: input.fileName, file_url: stored.relativeUrl,
        status: 'completed', question_count: questions.length,
      }).catch((error) => console.warn('Question-bank diagram preparation failed', { bankId: id, reason: error instanceof Error ? error.message : 'Unknown error' }));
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
    const diagramSources = await this.db.client.from('curriculum_diagram_sources').select('id').eq('source_kind', 'question_bank').eq('source_id', bank.id);
    for (const source of Array.isArray(diagramSources.data) ? diagramSources.data : []) await this.removeDiagramSource(String(source.id));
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
    const diagramSources = await this.db.client.from('curriculum_diagram_sources').select('id').eq('lesson_id', lessonId);
    for (const source of Array.isArray(diagramSources.data) ? diagramSources.data : []) await this.removeDiagramSource(String(source.id));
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
        const unit = await this.findLessonById(lessonId);
        if (unit) void this.prepareUnitDiagrams(unit).catch((error) =>
          console.warn('Imported Unit diagram preparation failed', { lessonId, reason: error instanceof Error ? error.message : 'Unknown error' }));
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

    const diagramSources = await this.db.client.from('curriculum_diagram_sources').select('id')
      .eq('source_kind', 'unit_document').eq('source_id', documentId);
    for (const source of Array.isArray(diagramSources.data) ? diagramSources.data : []) await this.removeDiagramSource(String(source.id));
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