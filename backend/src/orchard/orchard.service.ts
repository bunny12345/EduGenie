import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { SupabaseService } from '../supabase.service';
import { StudentAuthService } from '../auth/student-auth.service';
import { curriculumKey, isManagedUnit, managedSchoolUnits } from '../curriculum/curriculum-scope';
import {
  ACTIVITY_EFFECTS,
  clampPct,
  computeStage,
  countMasteredChapters,
  healthFromWater,
  Milestones,
  seasonForDate,
  STAGE_INDEX,
  STAGE_LABEL,
  STAGES,
  SubjectCatalogEntry,
  SUBJECT_CATALOG,
  SUBJECT_BY_KEY,
  treeStageFromGrowth,
  normalizeSubjectKey,
  prettifySubjectName,
  subjectEntryFor,
  assignSchoolTrees,
  schoolTreeEntry,
  SchoolTreeAssignment,
  ORCHARD_TREE_PALETTE,
  normalizeTreeType,
} from './orchard.constants';

const METER_WINDOW_DAYS = 14; // rolling window for water/sunlight/fertilizer
const DEFAULT_CLASS = 'Class 7';

interface ActivityInput {
  subjectKey: string;
  chapterId?: string;
  activityType: string;
  correct?: boolean;
  occurredAt?: string; // ISO — caller-supplied for historical/month-wise seeding
}

interface CurriculumSnapshot {
  lessons: any[];
  visibility: any[];
}

interface OrchardInitialization {
  className: string;
  catalog: SubjectCatalogEntry[];
  chaptersBySubject: Map<string, any[]>;
}

@Injectable()
export class OrchardService {
  private static readonly assignmentLocks = new Map<string, Promise<void>>();
  private readonly pendingChapters = new Map<string, Promise<any[]>>();
  private readonly pendingReads = new Map<string, Promise<any>>();
  private readonly pendingInitialization = new Map<string, { subjectKey?: string; promise: Promise<OrchardInitialization> }>();
  constructor(
    private readonly db: SupabaseService,
    private readonly studentAuth: StudentAuthService,
  ) {}

  // ─── low-level DB helpers (work in both real Supabase and mock modes) ──────
  private async selectRows(table: string, eqs: Array<[string, any]>): Promise<any[]> {
    try {
      let q: any = this.db.client.from(table).select('*');
      for (const [k, v] of eqs) q = q.eq(k, v);
      const res = await q;
      return (res && res.data) || [];
    } catch {
      return [];
    }
  }

  private async insertRow(table: string, row: any): Promise<any> {
    try {
      const res = await this.db.client.from(table).insert([row]).select();
      return (res && res.data && res.data[0]) || row;
    } catch {
      return row;
    }
  }

  private async updateRows(table: string, changes: any, eqs: Array<[string, any]>): Promise<void> {
    try {
      let q: any = this.db.client.from(table).update({ ...changes, updated_at: new Date().toISOString() });
      for (const [k, v] of eqs) q = q.eq(k, v);
      await q;
    } catch {
      /* non-fatal */
    }
  }

  private async deleteRows(table: string, eqs: Array<[string, any]>): Promise<void> {
    try {
      let q: any = this.db.client.from(table).delete();
      for (const [k, v] of eqs) q = q.eq(k, v);
      await q;
    } catch {
      /* non-fatal */
    }
  }

  // ─── catalog ───────────────────────────────────────────────────────────────
  async getCatalog(): Promise<SubjectCatalogEntry[]> {
    const rows = await this.selectRows('orchard_subjects', []);
    if (Array.isArray(rows) && rows.length) {
      return rows
        .map((r) => ({
          subject_key: r.subject_key,
          display_name: r.display_name,
          tree_type: r.tree_type,
          fruit_type: r.fruit_type,
          fruit_emoji: r.fruit_emoji,
          tree_emoji: r.tree_emoji,
          accent_color: r.accent_color,
          order_index: Number(r.order_index || 0),
        }))
        .sort((a, b) => a.order_index - b.order_index);
    }
    return SUBJECT_CATALOG;
  }

  // ─── which subjects does this student actually have? ─────────────────────────
  // A subject only exists for a student once the school registers a teacher for
  // it in that student's class. There is no default baseline: a class with no
  // teachers has no subjects, and therefore no orchard trees, no flashcard
  // decks, no tutor lessons and no progress rows. The student portal's subject
  // nav resolves the same sources, so the two always agree.
  async resolveStudentSubjectKeys(studentId: string, context?: { schoolId: string; className: string }): Promise<string[]> {
    const names = new Set<string>();
    const { schoolId, className } = context || await this.resolveStudentContext(studentId);

    // Subjects registered for the student's class via their teacher(s). This is
    // what makes a freshly-registered subject (e.g. English or Biology) appear
    // with every feature even before any homework/test exists for it yet — for
    // any student in the class the moment a teacher registers that subject.
    // This is the ONLY source: leftover homework, test attempts or progress
    // metrics must never resurrect a subject whose teacher is gone, otherwise a
    // class could show a subject nobody teaches.
    try {
      if (schoolId && className) {
        const teachers = await this.studentAuth.listClassTeachers(schoolId, className);
        for (const t of teachers || []) {
          const subj = String((t && t.subject) || '').trim();
          if (subj && subj.toLowerCase() !== 'general') names.add(subj);
        }
      }
    } catch {
      /* class-teacher lookup is best-effort */
    }
    if (schoolId && className) {
      for (const unit of await managedSchoolUnits(this.db, schoolId)) {
        if (curriculumKey(unit.class_name) === curriculumKey(className)) names.add(unit.subject);
      }
    }

    // Normalize free-text names to canonical keys. Base subjects map to the
    // fixed catalog; any other registered subject becomes its own dynamic key
    // so it is represented everywhere (orchard, progress, games) too.
    const keys = new Set<string>();
    for (const n of names) {
      const k = normalizeSubjectKey(n);
      if (k) keys.add(k);
    }
    // No fallback on purpose: an empty list means "this class has no subjects
    // yet", which every caller renders as an empty state.
    return Array.from(keys);
  }

  // ─── class + school resolution ───────────────────────────────────────────────
  async resolveStudentContext(studentId: string): Promise<{ schoolId: string; className: string }> {
    // Shared resolver (DB `students` + local account store) so newly-registered
    // students resolve exactly like long-standing ones.
    const profile = await this.studentAuth.resolveStudentProfile(studentId);
    return { schoolId: profile.schoolId || '', className: profile.className || DEFAULT_CLASS };
  }

  private async resolveClassName(studentId: string): Promise<string> {
    return (await this.resolveStudentContext(studentId)).className;
  }

  // Public accessor so other features (games, progress) scope their content to
  // the same class/grade the orchard uses.
  async resolveStudentClassName(studentId: string): Promise<string> {
    return this.resolveClassName(studentId);
  }

  // ─── curriculum-driven chapters ─────────────────────────────────────────────
  // Make sure a subject exists in the shared `orchard_subjects` catalog. Chapters
  // reference this table, so dynamically-registered subjects (Biology, …) need a
  // row before their chapters/trees can be stored.
  private async ensureSubjectRegistered(subject: SubjectCatalogEntry): Promise<void> {
    const existing = await this.selectRows('orchard_subjects', [['subject_key', subject.subject_key]]);
    if (existing && existing.length) return;
    await this.insertRow('orchard_subjects', {
      subject_key: subject.subject_key,
      display_name: subject.display_name,
      tree_type: subject.tree_type,
      fruit_type: subject.fruit_type,
      fruit_emoji: subject.fruit_emoji,
      tree_emoji: subject.tree_emoji,
      accent_color: subject.accent_color,
      order_index: subject.order_index,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
  }

  // The real chapters a student should see are the lessons the school/teacher
  // uploaded for that subject AND that exact class. We mirror them into
  // `orchard_chapters` (linked by lesson_id) so every uploaded chapter becomes a
  // seed in the tree — for existing students and for anyone who registers later.
  private async readCurriculum(): Promise<CurriculumSnapshot> {
    const [lessons, visibility] = await Promise.all([
      this.selectRows('lessons', []),
      this.selectRows('lesson_class_visibility', []),
    ]);
    return { lessons, visibility };
  }

  private async chaptersFromCurriculum(subjectKey: string, className: string, snapshot?: CurriculumSnapshot): Promise<any[]> {
    const { lessons, visibility } = snapshot || await this.readCurriculum();
    const visibleLessonIds = new Set(
      (visibility || [])
        .filter((v) => String(v.class_name || '').trim().toLowerCase() === className.trim().toLowerCase() && v.is_visible !== false)
        .map((v) => String(v.lesson_id)),
    );

    const matching = (lessons || [])
      .filter((l) => normalizeSubjectKey(l.subject) === subjectKey)
      .filter((l) => !isManagedUnit(l) || l.is_active)
      .filter((l) => {
        const lessonClass = String(l.class_name || '').trim().toLowerCase();
        // Either the lesson is tagged with this class, or it was explicitly
        // published to it through class visibility.
        return (lessonClass && lessonClass === className.trim().toLowerCase()) || visibleLessonIds.has(String(l.id));
      })
      .sort((a, b) => Number(a.order_index || 0) - Number(b.order_index || 0)
        || String(a.created_at || '').localeCompare(String(b.created_at || '')));

    const existing = await this.selectRows('orchard_chapters', [
      ['subject_key', subjectKey],
      ['class_name', className],
    ]);
    const byLessonId = new Map((existing || []).filter((c) => c.lesson_id).map((c) => [String(c.lesson_id), c]));

    // Every chapter must be backed by a lesson that is still uploaded + visible.
    // Anything else (legacy "Chapter N" filler, or a lesson that was deleted or
    // unpublished from this class) is removed so the tree mirrors reality.
    const liveLessonIds = new Set(matching.map((l) => String(l.id)));
    for (const row of existing || []) {
      if (row.lesson_id && liveLessonIds.has(String(row.lesson_id))) continue;
      await this.updateRows('orchard_trees', { next_chapter_id: null }, [['next_chapter_id', row.id]]);
      await this.deleteRows('chapter_growth', [['chapter_id', row.id]]);
      await this.deleteRows('orchard_reviews', [['chapter_id', row.id]]);
      await this.deleteRows('orchard_chapters', [['id', row.id]]);
    }

    if (!matching.length) return [];

    // Titles come from the uploaded document/lesson. When a lesson has no title
    // we fall back to "<Subject> <n>" (e.g. "Mathematics 3") — never "Chapter n".
    const subjectLabel = prettifySubjectName(subjectKey);
    const chapters: any[] = [];
    let index = 0;
    for (const lesson of matching) {
      index += 1;
      // The legacy chapter catalog is directly readable through Supabase.
      // Managed titles are joined only for students entitled to the source unit.
      const title = isManagedUnit(lesson) ? 'Curriculum unit' : String(lesson.title || '').trim() || `${subjectLabel} ${index}`;
      const found = byLessonId.get(String(lesson.id));
      if (found) {
        // Keep the title/order in sync if the school renamed or reordered it.
        if (String(found.title || '') !== title || Number(found.chapter_number || 0) !== index) {
          await this.updateRows('orchard_chapters', { title, order_index: index, chapter_number: index }, [['id', found.id]]);
          found.title = title;
        }
        found.order_index = index;
        found.chapter_number = index;
        chapters.push(found);
        continue;
      }
      chapters.push(
        await this.insertRow('orchard_chapters', {
          subject_key: subjectKey,
          class_name: className,
          chapter_number: index,
          title,
          lesson_id: lesson.id,
          order_index: index,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      );
    }
    return chapters;
  }

  // ─── chapters (seeds) for a subject + class ──────────────────────────────────
  // Chapters are ALWAYS the uploaded curriculum — nothing more, nothing less.
  // A subject with no uploaded lessons for this class legitimately has zero
  // chapters and renders as an empty tree waiting for its first upload.
  private async ensureChapters(subjectKey: string, className: string, schoolId: string, snapshot?: CurriculumSnapshot, managed?: Awaited<ReturnType<typeof managedSchoolUnits>>): Promise<any[]> {
    snapshot ||= await this.readCurriculum();
    const allowed = new Map((managed ?? await managedSchoolUnits(this.db, schoolId))
      .filter((unit) => curriculumKey(unit.class_name) === curriculumKey(className))
      .map((unit) => [unit.id, unit.title]));
    const legacy = new Set(snapshot.lessons.filter((unit) => !isManagedUnit(unit)).map((unit) => String(unit.id)));
    const key = JSON.stringify([subjectKey, className]);
    let request = this.pendingChapters.get(key);
    if (!request) {
      request = this.chaptersFromCurriculum(subjectKey, className, snapshot)
        .finally(() => this.pendingChapters.delete(key));
      this.pendingChapters.set(key, request);
    }
    return (await request).filter((chapter) => legacy.has(String(chapter.lesson_id)) || allowed.has(String(chapter.lesson_id)))
      .map((chapter, index) => ({ ...chapter, title: allowed.get(String(chapter.lesson_id)) ?? chapter.title,
        order_index: index + 1, chapter_number: index + 1 }));
  }

  // ─── ensure per-student profile ──────────────────────────────────────────────
  private async ensureProfile(studentId: string): Promise<any> {
    const rows = await this.selectRows('orchard_profile', [['student_id', studentId]]);
    if (rows && rows[0]) return rows[0];
    const row = {
      student_id: studentId,
      water_drops: 0,
      sunshine: 0,
      gems: 0,
      companion_level: 1,
      companion_xp: 0,
      companion_xp_max: 1200,
      day_streak: 0,
      last_active_date: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    return this.insertRow('orchard_profile', row);
  }

  // ─── ensure a tree + its chapter_growth seeds for a subject ──────────────────
  private async ensureTree(
    studentId: string, subject: SubjectCatalogEntry, chapters: any[],
    existing: { trees: any[]; growth: Array<{ chapter_id: string }> },
  ): Promise<any> {
    let tree = existing.trees[0];
    if (!tree) {
      tree = await this.insertRow('orchard_trees', {
        student_id: studentId,
        subject_key: subject.subject_key,
        stage: 'seed',
        level: 1,
        max_level: 7,
        total_chapters: chapters.length,
        completed_chapters: 0,
        progress_pct: 0,
        roots_pct: 0,
        water_pct: 0,
        sunlight_pct: 0,
        fertilizer_pct: 0,
        health: 'healthy',
        season: seasonForDate(new Date()),
        next_chapter_id: chapters[0] ? chapters[0].id : null,
        last_activity_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }

    // Curriculum changes (uploads, deletions) must be reflected on the existing
    // tree too — otherwise a stale total keeps showing chapters that are gone.
    if (tree && Number(tree.total_chapters || 0) !== chapters.length) {
      const nextChapterId = chapters.some((c) => String(c.id) === String(tree.next_chapter_id))
        ? tree.next_chapter_id
        : (chapters[0] ? chapters[0].id : null);
      await this.updateRows('orchard_trees', { total_chapters: chapters.length, next_chapter_id: nextChapterId }, [
        ['student_id', studentId],
        ['subject_key', subject.subject_key],
      ]);
      tree.total_chapters = chapters.length;
      tree.next_chapter_id = nextChapterId;
    }

    // Ensure a chapter_growth row for every chapter.
    const haveByChapter = new Set(existing.growth.map((g) => String(g.chapter_id)));
    for (const ch of chapters) {
      if (haveByChapter.has(String(ch.id))) continue;
      await this.insertRow('chapter_growth', {
        student_id: studentId,
        chapter_id: ch.id,
        subject_key: subject.subject_key,
        stage: 'seed',
        stage_index: 0,
        roots_pct: 0,
        milestones: {},
        is_golden: false,
        fruit_collected: false,
        started_at: null,
        stage_updated_at: new Date().toISOString(),
        fruit_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
    return tree;
  }

  // ─── ensure the whole orchard exists for a student ───────────────────────────
  async ensureOrchard(studentId: string, subjectKey?: string): Promise<OrchardInitialization> {
    const pending = this.pendingInitialization.get(studentId);
    if (pending) {
      if (!pending.subjectKey || pending.subjectKey === subjectKey) return pending.promise;
      await pending.promise;
      return this.ensureOrchard(studentId, subjectKey);
    }
    const promise = this.initializeOrchard(studentId, subjectKey);
    this.pendingInitialization.set(studentId, { subjectKey, promise });
    try {
      return await promise;
    } finally {
      this.pendingInitialization.delete(studentId);
    }
  }

  private async initializeOrchard(studentId: string, subjectKey?: string): Promise<OrchardInitialization> {
    const [context, entries] = await Promise.all([
      this.resolveStudentContext(studentId),
      this.getCatalog(),
    ]);
    const { schoolId, className } = context;
    // Only build trees for the subjects this student actually has (mirrors the
    // student portal). Subjects not registered for the student get no tree.
    // Dynamic subjects (outside the fixed base catalog) get a synthesized entry
    // so a freshly-registered subject still grows its own tree.
    const allowedKeys = await this.resolveStudentSubjectKeys(studentId, context);
    const byKey = new Map(entries.map((s) => [s.subject_key, s]));
    const assignments = allowedKeys.length ? await this.ensureSchoolTreeAssignments(schoolId, allowedKeys) : [];
    const assignedTypes = new Map(assignments.map((row) => [row.subject_key, row.tree_type]));
    const catalog = allowedKeys
      .map((key) => schoolTreeEntry(byKey.get(key) || subjectEntryFor(key), assignedTypes.get(key)!))
      .sort((a, b) => a.order_index - b.order_index);
    const subjects = subjectKey ? catalog.filter((s) => s.subject_key === subjectKey) : catalog;
    const chaptersBySubject = new Map<string, any[]>();
    await Promise.all([
      this.ensureProfile(studentId),
      (async () => {
        if (!subjects.length) return;
        const filters: Array<[string, string]> = [['student_id', studentId]];
        if (subjectKey) filters.push(['subject_key', subjectKey]);
        const [snapshot, trees, growth, managed] = await Promise.all([
          this.readCurriculum(),
          this.selectRows('orchard_trees', filters),
          this.readMastery(studentId, subjectKey),
          managedSchoolUnits(this.db, schoolId),
        ]);
        await this.forEachSubject(subjects, async (subject) => {
          if (!byKey.has(subject.subject_key)) {
            await this.ensureSubjectRegistered(subjectEntryFor(subject.subject_key));
          }
          const chapters = await this.ensureChapters(subject.subject_key, className, schoolId, snapshot, managed);
          chaptersBySubject.set(subject.subject_key, chapters);
          await this.ensureTree(studentId, subject, chapters, {
            trees: trees.filter((row) => row.subject_key === subject.subject_key),
            growth: growth.filter((row) => row.subject_key === subject.subject_key),
          });
        });
      })(),
    ]);
    return { className, catalog, chaptersBySubject };
  }

  private async forEachSubject(subjects: SubjectCatalogEntry[], action: (subject: SubjectCatalogEntry) => Promise<void>): Promise<void> {
    let next = 0;
    // Limit fan-out instead of issuing every subject's queries at once.
    const results = await Promise.allSettled(Array.from({ length: Math.min(3, subjects.length) }, async () => {
      while (next < subjects.length) {
        const subject = subjects[next++];
        await action(subject);
      }
    }));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  private assignmentFailure(message: string): never {
    console.error('[orchard] School tree assignment failed:', message);
    throw new ServiceUnavailableException('Orchard tree assignments could not be saved or retrieved. Please try again. The site operator should check the Orchard assignment migration.');
  }

  private checkedAssignments(result: { data: SchoolTreeAssignment[] | null; error: { message: string } | null }): SchoolTreeAssignment[] {
    if (result.error) this.assignmentFailure(result.error.message);
    if (!Array.isArray(result.data) || result.data.some((row) =>
      !row || typeof row.subject_key !== 'string' || !ORCHARD_TREE_PALETTE.some((p) => p.tree_type === normalizeTreeType(row.tree_type)))) {
      this.assignmentFailure('Invalid assignment response');
    }
    return result.data.map((row) => ({ ...row, tree_type: normalizeTreeType(row.tree_type) }));
  }

  private async ensureSchoolTreeAssignments(schoolId: string, keys: string[]): Promise<SchoolTreeAssignment[]> {
    if (!schoolId) throw new ForbiddenException('Your school could not be verified for Orchard.');
    let rows: SchoolTreeAssignment[];
    if (this.db.client.isMock !== true) {
      if (typeof this.db.client.rpc !== 'function') this.assignmentFailure('Assignment RPC is unavailable');
      rows = this.checkedAssignments(await this.db.client.rpc('orchard_assign_school_trees', {
        p_school_id: schoolId,
        p_subject_keys: keys,
      }));
    } else {
      // The file-backed development client's RPC is a stub. Serialize inserts
      // and use the same allocator without changing the Supabase fallback.
      const previous = OrchardService.assignmentLocks.get(schoolId) || Promise.resolve();
      let release!: () => void;
      const lock = new Promise<void>((resolve) => { release = resolve; });
      const tail = previous.then(() => lock);
      OrchardService.assignmentLocks.set(schoolId, tail);
      await previous;
      try {
        const existing = this.checkedAssignments(await this.db.client.from('orchard_school_tree_assignments')
          .select('subject_key,tree_type').eq('school_id', schoolId));
        rows = assignSchoolTrees(keys, existing);
        const present = new Set(existing.map((row) => row.subject_key));
        const additions = rows.filter((row) => !present.has(row.subject_key));
        if (additions.length) {
          const saved = this.checkedAssignments(await this.db.client.from('orchard_school_tree_assignments')
            .insert(additions.map((row) => ({ ...row, school_id: schoolId, created_at: new Date().toISOString() }))).select());
          if (additions.some((row) => !saved.some((value) =>
            value.subject_key === row.subject_key && value.tree_type === row.tree_type))) {
            this.assignmentFailure('Incomplete assignment insert response');
          }
        }
      } finally {
        release();
        if (OrchardService.assignmentLocks.get(schoolId) === tail) OrchardService.assignmentLocks.delete(schoolId);
      }
    }
    if (keys.some((key) => rows.filter((row) => row.subject_key === key).length !== 1)) {
      this.assignmentFailure('Incomplete or duplicate school assignments');
    }
    return rows;
  }

  // ─── meters from recent activity (relative to latest activity for seeding) ───
  private computeMeters(activity: any[]): { water: number; sunlight: number; fertilizer: number; asOf: number } {
    if (!activity || !activity.length) return { water: 0, sunlight: 0, fertilizer: 0, asOf: 0 };
    const times = activity.map((a) => new Date(a.occurred_at || a.created_at || Date.now()).getTime());
    const latest = Math.max(...times);
    const windowStart = latest - METER_WINDOW_DAYS * 24 * 3600 * 1000;
    let water = 0;
    let sunlight = 0;
    let fertilizer = 0;
    for (const a of activity) {
      const t = new Date(a.occurred_at || a.created_at || Date.now()).getTime();
      if (t < windowStart) continue;
      water += Number(a.water || 0);
      sunlight += Number(a.sunlight || 0);
      fertilizer += Number(a.fertilizer || 0);
    }
    // Scale raw counts into 0..100 meters (each point ≈ 4%).
    return {
      water: clampPct(water * 4),
      sunlight: clampPct(sunlight * 5),
      fertilizer: clampPct(fertilizer * 6),
      asOf: latest,
    };
  }

  // ─── LIVE meters relative to NOW → real decay over time ──────────────────────
  // Used on the READ path so a tree gets thirsty/wilting (and its mood turns
  // sad/sleepy) when the student stops studying. Each watering activity fades as
  // it ages out of the rolling window, so the meters drop smoothly with time.
  private computeLiveMeters(activity: any[]): {
    water: number;
    sunlight: number;
    fertilizer: number;
    lastActivityMs: number;
    daysSinceLast: number | null;
  } {
    const now = Date.now();
    const windowMs = METER_WINDOW_DAYS * 24 * 3600 * 1000;
    const windowStart = now - windowMs;
    let water = 0;
    let sunlight = 0;
    let fertilizer = 0;
    let lastActivityMs = 0;
    for (const a of activity || []) {
      const t = new Date(a.occurred_at || a.created_at || now).getTime();
      if (t > now) continue; // ignore future-dated rows for decay math
      if (t > lastActivityMs) lastActivityMs = t;
      if (t < windowStart) continue;
      // Fade older activity: fresh = full weight, ~14 days old ≈ 0.
      const weight = 1 - (now - t) / windowMs;
      water += Number(a.water || 0) * weight;
      sunlight += Number(a.sunlight || 0) * weight;
      fertilizer += Number(a.fertilizer || 0) * weight;
    }
    return {
      water: clampPct(water * 5),
      sunlight: clampPct(sunlight * 6),
      fertilizer: clampPct(fertilizer * 7),
      lastActivityMs,
      daysSinceLast: lastActivityMs ? Math.floor((now - lastActivityMs) / (24 * 3600 * 1000)) : null,
    };
  }

  // Fetch a student's activity grouped by subject_key (one query) for live reads.
  private async activityBySubject(studentId: string): Promise<Map<string, any[]>> {
    const rows = await this.selectRows('orchard_activity', [['student_id', studentId]]);
    const map = new Map<string, any[]>();
    for (const r of rows || []) {
      const k = String(r.subject_key || '');
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(r);
    }
    return map;
  }

  // Derive the tree's facial mood from its stage + live health (mirrors the
  // frontend moodForState so the drawn face matches what the API reports).
  private moodForTree(stage: string, health: string): string {
    if (stage === 'golden_fruit') return 'excited';
    if (health === 'wilting') return 'sleepy';
    if (health === 'thirsty') return 'sad';
    return 'happy';
  }

  // ─── LIVE profile currencies derived from REAL activity + tree state ─────────
  // The header counters (Water Drops / Sunshine / Gems / Harvest / streak /
  // companion) are computed from the student's actual orchard_activity log and
  // their trees' progress, instead of trusting cached/seeded numbers. This keeps
  // every counter honest and in sync with what the student really did.
  private computeLiveProfile(
    allActivity: any[],
    trees: Array<{ completedChapters?: number; stage?: string }>,
  ): {
    waterDrops: number;
    sunshine: number;
    gems: number;
    companionLevel: number;
    companionXp: number;
    companionXpMax: number;
    dayStreak: number;
    harvest: number;
    activeDates: string[];
  } {
    let waterDrops = 0;
    let sunshine = 0;
    let totalXp = 0;
    const activeDays = new Set<string>();
    for (const a of allActivity || []) {
      const w = Number(a.water || 0);
      const s = Number(a.sunlight || 0);
      waterDrops += w;
      sunshine += s;
      totalXp += w + s + 5; // matches bumpProfile's per-activity XP
      const day = String(a.occurred_at || a.created_at || '').split('T')[0];
      if (day) activeDays.add(day);
    }

    // Gems are a rare mastery currency: earned per fruited chapter, with a big
    // bonus for fully golden (100%-complete) subjects.
    const totalCompleted = trees.reduce((sum, t) => sum + Number(t.completedChapters || 0), 0);
    const harvest = trees.filter((t) => t.stage === 'golden_fruit').length;
    const gems = totalCompleted * 3 + harvest * 25;

    // Companion level/xp from lifetime XP (level up every 1200 XP).
    const companionXpMax = 1200;
    const companionLevel = 1 + Math.floor(totalXp / companionXpMax);
    const companionXp = totalXp % companionXpMax;

    // Day streak = consecutive calendar days with activity, counting back from
    // the most recent active day (today or yesterday keeps the streak "live").
    const dayStreak = this.streakFromDays(activeDays);

    // Real calendar of study days (last 60) so the UI can mark true activity.
    const activeDates = Array.from(activeDays).sort().slice(-60);

    return { waterDrops, sunshine, gems, companionLevel, companionXp, companionXpMax, dayStreak, harvest, activeDates };
  }

  // Count consecutive days ending at the latest active day.
  private streakFromDays(activeDays: Set<string>): number {
    if (!activeDays.size) return 0;
    const sorted = Array.from(activeDays).sort(); // ascending YYYY-MM-DD
    let cursor = new Date(sorted[sorted.length - 1] + 'T00:00:00Z');
    let streak = 0;
    while (activeDays.has(cursor.toISOString().split('T')[0])) {
      streak += 1;
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return streak;
  }

  // ─── recompute a tree's aggregate state from its chapters + activity ─────────
  private async recomputeTree(studentId: string, subjectKey: string): Promise<any> {
    const allGrowth = await this.selectRows('chapter_growth', [
      ['student_id', studentId],
      ['subject_key', subjectKey],
    ]);
    const activity = await this.selectRows('orchard_activity', [
      ['student_id', studentId],
      ['subject_key', subjectKey],
    ]);
    // Only the chapters that belong to THIS student's class count towards the
    // tree, so a curriculum change (or another grade's chapters) can never skew
    // the totals.
    const { schoolId, className } = await this.resolveStudentContext(studentId);
    const chapters = await this.ensureChapters(subjectKey, className, schoolId);
    const orderByChapter = new Map((chapters || []).map((c) => [String(c.id), Number(c.order_index || c.chapter_number || 0)]));
    const growth = (allGrowth || []).filter((g) => orderByChapter.has(String(g.chapter_id)));

    const total = chapters.length;
    let rootsSum = 0;
    let completed = 0;
    const stageIndexes: number[] = [];

    for (const g of growth) {
      const idx = Number(g.stage_index || 0);
      rootsSum += Number(g.roots_pct || 0);
      stageIndexes.push(idx);
      if (idx >= STAGE_INDEX['fruit']) completed += 1;
    }

    // Next chapter to nurture: keep focus on the chapter already in progress
    // (closest to fruiting) so activities don't scatter across untouched seeds.
    const fruitIdx = STAGE_INDEX['fruit'];
    const withOrder = growth.map((g) => ({ g, idx: Number(g.stage_index || 0), order: orderByChapter.get(String(g.chapter_id)) ?? 0 }));
    const inProgress = withOrder
      .filter((x) => x.idx > 0 && x.idx < fruitIdx)
      .sort((a, b) => b.idx - a.idx || a.order - b.order);
    const seeds = withOrder.filter((x) => x.idx === 0).sort((a, b) => a.order - b.order);
    let nextChapterId: string | null = null;
    if (inProgress.length) nextChapterId = inProgress[0].g.chapter_id;
    else if (seeds.length) nextChapterId = seeds[0].g.chapter_id;

    // Tree stage follows the growth of EVERY chapter, not just the finished
    // ones, so the artwork moves as soon as the student unlocks a milestone.
    // Golden fruit still requires every chapter to be fully golden.
    const { stage: treeStage, index: roundedIdx } = treeStageFromGrowth(stageIndexes, total);
    const progressPct = clampPct(total ? (completed / total) * 100 : 0);
    const rootsPct = clampPct(total ? rootsSum / total : 0);
    const level = Math.max(1, Math.min(7, roundedIdx + 1));

    const meters = this.computeMeters(activity);
    const health = healthFromWater(meters.water);
    const lastActivityAt = meters.asOf ? new Date(meters.asOf).toISOString() : null;
    const season = meters.asOf ? seasonForDate(new Date(meters.asOf)) : seasonForDate(new Date());

    const changes = {
      stage: treeStage,
      level,
      total_chapters: total,
      completed_chapters: completed,
      progress_pct: progressPct,
      roots_pct: rootsPct,
      water_pct: meters.water,
      sunlight_pct: meters.sunlight,
      fertilizer_pct: meters.fertilizer,
      health,
      season,
      next_chapter_id: nextChapterId,
      last_activity_at: lastActivityAt,
    };
    await this.updateRows('orchard_trees', changes, [
      ['student_id', studentId],
      ['subject_key', subjectKey],
    ]);
    const trees = await this.selectRows('orchard_trees', [
      ['student_id', studentId],
      ['subject_key', subjectKey],
    ]);
    return (trees && trees[0]) || { student_id: studentId, subject_key: subjectKey, ...changes };
  }

  // Public wrapper so seeding/maintenance scripts can refresh a tree's aggregate
  // state using the exact same engine formula (no logic duplication).
  async recomputeSubject(studentId: string, subjectKey: string): Promise<any> {
    return this.recomputeTree(studentId, subjectKey);
  }

  // ─── record a learning activity → drive growth ──────────────────────────────
  async creditUnitMastery(studentId: string, lessonId: string, subjectKey: string): Promise<boolean> {
    const { chaptersBySubject } = await this.ensureOrchard(studentId, subjectKey);
    const chapter = chaptersBySubject.get(subjectKey)?.find((item) => item.lesson_id === lessonId);
    if (!chapter) return false;
    if (this.db.client.isMock === true) {
      const filters: [string, string][] = [['student_id', studentId], ['lesson_id', lessonId]];
      const [path] = await this.selectRows('unit_mastery_paths', filters);
      if (!path?.completed_at) return false;
      if (path.orchard_at) return true;
      const target: [string, string][] = [['student_id', studentId], ['chapter_id', chapter.id]];
      const [growth] = await this.selectRows('chapter_growth', target);
      if (!growth) return false;
      // Claim the local row before crediting; production instead uses one transaction.
      const claim = await this.db.client.from('unit_mastery_paths').update({ orchard_at: new Date().toISOString() })
        .eq('student_id', studentId).eq('lesson_id', lessonId).eq('orchard_at', null).select();
      if (claim.error) throw new ServiceUnavailableException('Unable to record Mastery Path growth.');
      if (!claim.data?.length) return false;
      await this.updateRows('chapter_growth', {
        roots_pct: clampPct(Number(growth.roots_pct || 0) + 15), started_at: growth.started_at || path.completed_at,
      }, target);
      await this.insertRow('orchard_activity', {
        student_id: studentId, subject_key: subjectKey, chapter_id: chapter.id, activity_type: 'unit_mastery',
        correct: true, occurred_at: path.completed_at, water: 0, sunlight: 0, fertilizer: 0,
      });
    } else {
      const result = await this.db.client.rpc('credit_unit_mastery_orchard', {
        p_student_id: studentId, p_lesson_id: lessonId, p_chapter_id: chapter.id,
      });
      if (result.error) throw new ServiceUnavailableException('Unable to record Mastery Path growth.');
      if (result.data !== true) return false;
    }
    await this.recomputeTree(studentId, subjectKey);
    return true;
  }

  async recordActivity(studentId: string, input: ActivityInput): Promise<any> {
    const subjectKey = input.subjectKey;
    if (!subjectKey) {
      return { success: false, error: 'unknown subject' };
    }
    const allowedForActivity = new Set(await this.resolveStudentSubjectKeys(studentId));
    if (!SUBJECT_BY_KEY[subjectKey] && !allowedForActivity.has(subjectKey)) {
      return { success: false, error: `unknown subject ${subjectKey}` };
    }
    await this.ensureOrchard(studentId);
    const effect = ACTIVITY_EFFECTS[input.activityType];
    if (!effect) return { success: false, error: `unknown activity ${input.activityType}` };

    const occurredAt = input.occurredAt || new Date().toISOString();

    // Resolve a target chapter: explicit, else the current "next" chapter.
    let chapterId = input.chapterId;
    if (!chapterId) {
      const trees = await this.selectRows('orchard_trees', [
        ['student_id', studentId],
        ['subject_key', subjectKey],
      ]);
      chapterId = trees && trees[0] && trees[0].next_chapter_id;
    }

    // Append the activity log entry.
    const sunlight = effect.sunlight + (input.correct === true ? 1 : 0);
    await this.insertRow('orchard_activity', {
      student_id: studentId,
      subject_key: subjectKey,
      chapter_id: chapterId || null,
      activity_type: input.activityType,
      water: effect.water,
      sunlight,
      fertilizer: effect.fertilizer,
      correct: input.correct ?? null,
      occurred_at: occurredAt,
      created_at: new Date().toISOString(),
    });

    // Update the target chapter's milestones + roots + stage.
    if (chapterId) {
      const rows = await this.selectRows('chapter_growth', [
        ['student_id', studentId],
        ['chapter_id', chapterId],
      ]);
      const g = rows && rows[0];
      if (g) {
        const milestones: Milestones = { ...(g.milestones || {}) };
        for (const m of effect.milestones) milestones[m] = true;
        const roots = clampPct(Number(g.roots_pct || 0) + effect.roots + (input.correct === true ? 2 : 0));
        const { stage, index } = computeStage(milestones, roots);
        const prevIdx = Number(g.stage_index || 0);
        const changes: any = {
          milestones,
          roots_pct: roots,
          stage,
          stage_index: index,
          stage_updated_at: occurredAt,
          started_at: g.started_at || occurredAt,
        };
        if (stage === 'golden_fruit') changes.is_golden = true;
        if (index >= STAGE_INDEX['fruit'] && prevIdx < STAGE_INDEX['fruit']) changes.fruit_at = occurredAt;
        await this.updateRows('chapter_growth', changes, [
          ['student_id', studentId],
          ['chapter_id', chapterId],
        ]);

        // When a chapter first reaches mature_tree, schedule retention reviews.
        if (index >= STAGE_INDEX['mature_tree'] && prevIdx < STAGE_INDEX['mature_tree']) {
          await this.scheduleReviews(studentId, subjectKey, chapterId, occurredAt);
        }
      }
    }

    // Update currencies on the profile.
    await this.bumpProfile(studentId, effect.water, sunlight, occurredAt);

    const tree = await this.recomputeTree(studentId, subjectKey);
    return { success: true, tree };
  }

  private async scheduleReviews(studentId: string, subjectKey: string, chapterId: string, fromIso: string): Promise<void> {
    const from = new Date(fromIso).getTime();
    const week = new Date(from + 7 * 24 * 3600 * 1000).toISOString();
    const month = new Date(from + 30 * 24 * 3600 * 1000).toISOString();
    const existing = await this.selectRows('orchard_reviews', [
      ['student_id', studentId],
      ['chapter_id', chapterId],
    ]);
    const haveTypes = new Set((existing || []).map((r) => r.review_type));
    if (!haveTypes.has('week')) {
      await this.insertRow('orchard_reviews', {
        student_id: studentId,
        chapter_id: chapterId,
        subject_key: subjectKey,
        review_type: 'week',
        scheduled_at: week,
        completed_at: null,
        passed: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
    if (!haveTypes.has('month')) {
      await this.insertRow('orchard_reviews', {
        student_id: studentId,
        chapter_id: chapterId,
        subject_key: subjectKey,
        review_type: 'month',
        scheduled_at: month,
        completed_at: null,
        passed: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
  }

  private async bumpProfile(studentId: string, water: number, sunlight: number, occurredAt: string): Promise<void> {
    const rows = await this.selectRows('orchard_profile', [['student_id', studentId]]);
    const p = rows && rows[0];
    if (!p) return;
    const xp = Number(p.companion_xp || 0) + water + sunlight + 5;
    const xpMax = Number(p.companion_xp_max || 1200);
    let level = Number(p.companion_level || 1);
    let carryXp = xp;
    while (carryXp >= xpMax) {
      carryXp -= xpMax;
      level += 1;
    }
    const day = String(occurredAt).split('T')[0];
    const changes = {
      water_drops: Number(p.water_drops || 0) + water,
      sunshine: Number(p.sunshine || 0) + sunlight,
      companion_xp: carryXp,
      companion_level: level,
      last_active_date: day,
    };
    await this.updateRows('orchard_profile', changes, [['student_id', studentId]]);
  }

  // ─── which reviews are due right now (scheduled_at passed, not completed) ───
  // Only rows a student hasn't PASSED yet count as "due" — a failed attempt
  // stays open (completed_at left null) so the student can retake it.
  private async dueReviewRows(studentId: string, eqs: Array<[string, any]> = []): Promise<any[]> {
    try {
      let q: any = this.db.client.from('orchard_reviews').select('*').eq('student_id', studentId).is('completed_at', null).lte('scheduled_at', new Date().toISOString());
      for (const [k, v] of eqs) q = q.eq(k, v);
      const res = await q;
      return (res && res.data) || [];
    } catch {
      return [];
    }
  }

  // ─── complete a spaced-repetition review → advance to blossom/fruit ──────────
  async completeReview(studentId: string, input: { chapterId: string; reviewType: 'week' | 'month'; passed: boolean; occurredAt?: string }): Promise<any> {
    const occurredAt = input.occurredAt || new Date().toISOString();
    const rows = await this.selectRows('chapter_growth', [
      ['student_id', studentId],
      ['chapter_id', input.chapterId],
    ]);
    const g = rows && rows[0];
    if (!g) return { success: false, error: 'chapter not found' };

    // A failed check stays "due" (completed_at null) so the student can retry —
    // only a pass closes it out.
    await this.updateRows(
      'orchard_reviews',
      input.passed ? { completed_at: occurredAt, passed: true } : { passed: false },
      [
        ['student_id', studentId],
        ['chapter_id', input.chapterId],
        ['review_type', input.reviewType],
      ],
    );

    if (input.passed) {
      const milestones: Milestones = { ...(g.milestones || {}) };
      if (input.reviewType === 'week') milestones.week_retention = true;
      if (input.reviewType === 'month') {
        milestones.week_retention = true; // month implies week
        milestones.month_retention = true;
      }
      const roots = clampPct(Number(g.roots_pct || 0) + (input.reviewType === 'month' ? 8 : 4));
      const { stage, index } = computeStage(milestones, roots);
      const changes: any = {
        milestones,
        roots_pct: roots,
        stage,
        stage_index: index,
        stage_updated_at: occurredAt,
      };
      if (stage === 'golden_fruit') changes.is_golden = true;
      if (index >= STAGE_INDEX['fruit']) changes.fruit_at = g.fruit_at || occurredAt;
      await this.updateRows('chapter_growth', changes, [
        ['student_id', studentId],
        ['chapter_id', input.chapterId],
      ]);
    }

    const tree = await this.recomputeTree(studentId, g.subject_key);
    return { success: true, tree };
  }

  // ─── read: full orchard overview ─────────────────────────────────────────────
  private async masteredChapters(studentId: string, subjectKey: string, className: string, resolvedChapters?: any[]): Promise<number> {
    const chapters = resolvedChapters || await this.ensureChapters(subjectKey, className, (await this.resolveStudentContext(studentId)).schoolId);
    const growth = await this.readMastery(studentId, subjectKey);
    return countMasteredChapters(chapters.map((chapter) => String(chapter.id)), growth);
  }

  private async readMastery(studentId: string, subjectKey?: string): Promise<Array<{ subject_key: string; chapter_id: string; stage_index: number }>> {
    const growth: Array<{ subject_key: string; chapter_id: string; stage_index: number }> = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      let query = this.db.client.from('chapter_growth')
        .select('subject_key,chapter_id,stage_index')
        .eq('student_id', studentId)
        .order('chapter_id')
        .range(offset, offset + pageSize - 1);
      if (subjectKey) query = query.eq('subject_key', subjectKey);
      const result = await query;
      if (result.error) {
        console.error('[orchard] Unable to read chapter mastery:', result.error.message);
        throw new ServiceUnavailableException('Unable to retrieve chapter mastery. Please try again.');
      }
      const rows = result.data || [];
      growth.push(...rows);
      if (rows.length < pageSize) break;
    }
    return growth;
  }

  async getOrchard(studentId: string): Promise<any> {
    return this.shareRead(JSON.stringify(['overview', studentId]), () => this.readOrchard(studentId));
  }

  private async shareRead(key: string, read: () => Promise<any>): Promise<any> {
    const pending = this.pendingReads.get(key);
    if (pending) return pending;
    const request = read();
    this.pendingReads.set(key, request);
    try {
      return await request;
    } finally {
      this.pendingReads.delete(key);
    }
  }

  private async readOrchard(studentId: string): Promise<any> {
    const { catalog, chaptersBySubject } = await this.ensureOrchard(studentId);
    const [growth, treeRows, activityMap, dueRows] = await Promise.all([
      this.readMastery(studentId),
      this.selectRows('orchard_trees', [['student_id', studentId]]),
      this.activityBySubject(studentId),
      this.dueReviewRows(studentId),
    ]);
    const growthBySubject = new Map<string, typeof growth>();
    for (const row of growth) {
      const rows = growthBySubject.get(row.subject_key) || [];
      rows.push(row);
      growthBySubject.set(row.subject_key, rows);
    }
    const byKey = new Map((treeRows || []).map((t) => [t.subject_key, t]));

    // Retention checks (Blossom/Fruit) due right now, counted per subject so
    // the tree card can nudge "2 reviews due" before the student opens it.
    const dueCountBySubject = new Map<string, number>();
    for (const r of dueRows) {
      const key = String(r.subject_key || '');
      dueCountBySubject.set(key, (dueCountBySubject.get(key) || 0) + 1);
    }

    const trees = catalog.map((subject) => {
      const t = byKey.get(subject.subject_key) || {};
      const live = this.computeLiveMeters(activityMap.get(subject.subject_key) || []);
      const health = healthFromWater(live.water);
      return {
        subjectKey: subject.subject_key,
        subject: subject.display_name,
        treeType: subject.tree_type,
        fruitType: subject.fruit_type,
        fruitEmoji: subject.fruit_emoji,
        treeEmoji: subject.tree_emoji,
        accentColor: subject.accent_color,
        stage: t.stage || 'seed',
        stageLabel: STAGE_LABEL[(t.stage || 'seed') as keyof typeof STAGE_LABEL],
        level: t.level || 1,
        maxLevel: t.max_level || 7,
        totalChapters: t.total_chapters || 0,
        completedChapters: t.completed_chapters || 0,
        masteredChapters: countMasteredChapters(
          (chaptersBySubject.get(subject.subject_key) || []).map((chapter) => String(chapter.id)),
          growthBySubject.get(subject.subject_key) || [],
        ),
        progressPct: t.progress_pct || 0,
        rootsPct: t.roots_pct || 0,
        waterPct: live.water,
        sunlightPct: live.sunlight,
        fertilizerPct: live.fertilizer,
        health,
        mood: this.moodForTree(t.stage || 'seed', health),
        daysSinceLast: live.daysSinceLast,
        season: seasonForDate(new Date()),
        dueReviewCount: dueCountBySubject.get(subject.subject_key) || 0,
      };
    });

    const overallProgress = trees.length
      ? Math.round(trees.reduce((sum, t) => sum + (t.progressPct || 0), 0) / trees.length)
      : 0;

    // Live currencies from the real activity log + tree state (see helper).
    const allActivity = Array.from(activityMap.values()).flat();
    const live = this.computeLiveProfile(allActivity, trees);

    return {
      success: true,
      profile: {
        waterDrops: live.waterDrops,
        sunshine: live.sunshine,
        gems: live.gems,
        harvest: live.harvest,
        companionLevel: live.companionLevel,
        companionXp: live.companionXp,
        companionXpMax: live.companionXpMax,
        dayStreak: live.dayStreak,
        activeDates: live.activeDates,
      },
      overallProgress,
      trees,
    };
  }

  // ─── read: single tree detail with its chapters ──────────────────────────────
  async getTree(studentId: string, subjectKey: string): Promise<any> {
    return this.shareRead(JSON.stringify(['tree', studentId, subjectKey]), () => this.readTree(studentId, subjectKey));
  }

  private async readTree(studentId: string, subjectKey: string): Promise<any> {
    if (!subjectKey) return { success: false, error: 'unknown subject' };
    const { catalog, className, chaptersBySubject } = await this.ensureOrchard(studentId, subjectKey);
    const subject = catalog.find((s) => s.subject_key === subjectKey);
    if (!subject) return { success: false, error: 'unknown subject' };
    const chapterRows = chaptersBySubject.get(subjectKey) || [];
    const [treeRows, growthRows, dueRows, activity, masteredCount, masteryActivity] = await Promise.all([
      this.selectRows('orchard_trees', [['student_id', studentId], ['subject_key', subjectKey]]),
      this.selectRows('chapter_growth', [['student_id', studentId], ['subject_key', subjectKey]]),
      this.dueReviewRows(studentId, [['subject_key', subjectKey]]),
      this.selectRows('orchard_activity', [['student_id', studentId], ['subject_key', subjectKey]]),
      this.masteredChapters(studentId, subjectKey, className, chapterRows),
      this.db.client.from('orchard_activity').select('chapter_id')
        .eq('student_id', studentId).eq('subject_key', subjectKey)
        .eq('activity_type', 'unit_mastery').eq('correct', true),
    ]);
    if (masteryActivity.error) throw new ServiceUnavailableException('Unable to retrieve Mastery Path credit. Please try again.');
    const t = (treeRows && treeRows[0]) || {};
    // Chapters are per subject AND per class — never show another grade's
    // chapters. This resolves them from the uploaded curriculum for the
    // student's own class.
    const growthByChapter = new Map((growthRows || []).map((g) => [String(g.chapter_id), g]));
    const masteryChapters = new Set((masteryActivity.data || [])
      .map((entry: { chapter_id: string | null }) => String(entry.chapter_id)));

    // Which chapters have a retention check due right now (week/month), so the
    // checklist can offer a "take the check" action instead of sitting dead.
    const dueByChapter = new Map<string, 'week' | 'month'>();
    for (const r of dueRows) {
      const key = String(r.chapter_id);
      // Week must be offered before month if both happen to be open.
      if (!dueByChapter.has(key) || r.review_type === 'week') dueByChapter.set(key, r.review_type);
    }

    const chapters = (chapterRows || [])
      .sort((a, b) => Number(a.order_index || 0) - Number(b.order_index || 0))
      .map((ch) => {
        const g = growthByChapter.get(String(ch.id)) || {};
        return {
          chapterId: ch.id,
          lessonId: ch.lesson_id || null,
          chapterNumber: ch.chapter_number,
          title: ch.title,
          stage: g.stage || 'seed',
          stageLabel: STAGE_LABEL[(g.stage || 'seed') as keyof typeof STAGE_LABEL],
          stageIndex: Number(g.stage_index || 0),
          rootsPct: Number(g.roots_pct || 0),
          isGolden: Boolean(g.is_golden),
          fruitCollected: Boolean(g.fruit_collected),
          milestones: { ...g.milestones, unit_mastery: masteryChapters.has(String(ch.id)) },
          dueReview: dueByChapter.get(String(ch.id)) || null,
        };
      });

    const nextChapter = chapters.find((c) => c.chapterId === t.next_chapter_id) || chapters.find((c) => c.stageIndex === 0) || null;

    // Live meters relative to NOW so this tree decays when study stops.
    const live = this.computeLiveMeters(activity);
    const stage = t.stage || 'seed';
    const health = healthFromWater(live.water);

    return {
      success: true,
      subjectKey,
      subject: subject.display_name,
      treeType: subject.tree_type,
      fruitType: subject.fruit_type,
      fruitEmoji: subject.fruit_emoji,
      treeEmoji: subject.tree_emoji,
      accentColor: subject.accent_color,
      tree: {
        stage,
        stageLabel: STAGE_LABEL[stage as keyof typeof STAGE_LABEL],
        level: t.level || 1,
        maxLevel: t.max_level || 7,
        // The uploaded curriculum is the single source of truth for the count —
        // a subject with no uploaded lessons genuinely has 0 chapters.
        totalChapters: chapters.length,
        completedChapters: t.completed_chapters || 0,
        masteredChapters: masteredCount,
        progressPct: t.progress_pct || 0,
        rootsPct: t.roots_pct || 0,
        waterPct: live.water,
        sunlightPct: live.sunlight,
        fertilizerPct: live.fertilizer,
        health,
        mood: this.moodForTree(stage, health),
        daysSinceLast: live.daysSinceLast,
        season: seasonForDate(new Date()),
      },
      nextChapter,
      chapters,
    };
  }
}
