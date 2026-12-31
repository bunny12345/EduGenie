import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { setTimeout as delay } from 'timers/promises';
import { SupabaseService } from '../supabase.service';
import { LlmIncompleteResponseError, LlmService } from '../llm/llm.service';
import { StudentAuthService } from '../auth/student-auth.service';
import { CurriculumService } from '../curriculum/curriculum.service';
import { assertManagedUnitAccess, curriculumRows, isManagedUnit, ManagedUnit } from '../curriculum/curriculum-scope';
import { jwtSecret } from '../auth/jwt-secret';
import { loadAdaptiveChunks, readMasteryJson } from '../chat/mastery-path';
import {
  readStoryboardSection, readStoryboardReview, storyboardPrompt, storyboardReviewPrompt, storyboardReviewSchema, storyboardSchema,
  splitVisualParts, timeScene, visualSections, visualSourceHash, VisualExcerpt, VisualScene, VisualSourceChunk, VisualStoryboard,
} from './visual-storyboard';
import { compileDrawing } from './visual-drawing';
import { narrateScene, visualSpokenText, visualVoiceConfig } from './visual-narration';
import { decodeAudio, insertSilences, planPauses, quietCut } from './visual-pauses';

type Unit = ManagedUnit & { teacher_id?: string | null };
type Target = ReturnType<CurriculumService['ownerTarget']>;
type VisualRow = {
  id: string; lesson_id: string; version: number; status: string; source_hash: string; storyboard: VisualStoryboard | null;
  review_notes: Array<{ scene: number; problem: string }>; duration_ms: number | null; error_message: string | null;
  created_at: string; updated_at: string; approved_at: string | null;
  progress?: GenerationProgress | null;
};

type GenerationProgress = { stage: string; current: number; total: number };
const SUMMARY_COLUMNS = 'id,lesson_id,version,status,review_notes,duration_ms,error_message,created_at,updated_at,approved_at,progress:storyboard->progress';
const STALE_MS = 30 * 60 * 1000;
const MEDIA_TTL_MS = 6 * 60 * 60 * 1000;
const ID = /^[0-9a-f-]{36}$/i;
// Failures in a row with no new section or scene saved, before generation gives up.
const MAX_STALLED_ATTEMPTS = 10;
const MAX_RETRY_DELAY_MS = 2 * 60 * 1000;
// Rejected keys, exhausted credits and missing material fail the same way every time.
const needsOwner = (error: unknown) => error instanceof BadRequestException
  || /ElevenLabs narration failed: (400|401|402|403|404|422)\b|ElevenLabs is not configured|quota_exceeded/.test(String((error as Error)?.message));
class IncompleteSection extends ServiceUnavailableException {}
const execFileAsync = promisify(execFile);

type Draft = ReturnType<typeof readStoryboardSection>;
type WritingState = {
  sections: VisualExcerpt[][]; next: number; storyboard: VisualStoryboard; issues: VisualRow['review_notes']; earlierContext: string;
  pending?: { draft: Draft; notes?: VisualRow['review_notes']; revised: boolean };
};
// Paid work of an unfinished generation: written sections and narrated scenes.
export type VisualCheckpoint = { writing?: WritingState; voiced: VisualScene[] };

export const visualMediaRoot = () => path.join(process.cwd(), 'local-data', 'visual-learning');
const checkpointFile = (id: string) => path.join(visualMediaRoot(), id, 'checkpoint.json');

function readCheckpoint(id: string): VisualCheckpoint {
  const file = checkpointFile(id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { voiced: [] };
}

function writeCheckpoint(id: string, checkpoint: VisualCheckpoint) {
  const file = checkpointFile(id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(checkpoint));
  fs.renameSync(`${file}.tmp`, file);
}

export function signVisualMedia(id: string, scene: number, exp: number) {
  return createHmac('sha256', `visual-learning:${jwtSecret()}`).update(`${id}:${scene}:${exp}`).digest('base64url');
}

export function verifyVisualMedia(id: string, scene: number, exp: number, sig: string, now = Date.now()) {
  if (!ID.test(id) || !Number.isInteger(scene) || scene < 0 || !Number.isFinite(exp) || exp < now || !sig) return false;
  const expected = Buffer.from(signVisualMedia(id, scene, exp));
  const given = Buffer.from(String(sig));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

// A job whose process died never leaves "generating", so old rows are reported as failed.
const effectiveStatus = (row: Pick<VisualRow, 'status' | 'updated_at'>, now = Date.now()) =>
  row.status === 'generating' && now - new Date(row.updated_at).getTime() > STALE_MS ? 'failed' : row.status;

@Injectable()
export class VisualLearningService {
  private readonly running = new Set<string>();
  private readonly jobs = new Map<string, AbortController>();
  private retryDelayMs = 5000;

  constructor(
    private readonly db: SupabaseService,
    private readonly llm: LlmService,
    private readonly studentAuth: StudentAuthService,
    private readonly curriculum: CurriculumService,
  ) {}

  private rows<T>(result: { data?: T[] | null; error?: unknown }, action: string): T[] {
    if (result.error) throw new ServiceUnavailableException(`Visual Learning could not ${action}.`);
    return (result.data ?? []) as T[];
  }

  // Apps that predate parts get the whole video, except hour-long ones, which they only ever received as Part 1.
  private legacyTruncates(storyboard: VisualStoryboard | null | undefined) {
    return (storyboard?.parts?.length ?? 0) > 1
      && storyboard!.scenes.reduce((total, scene) => total + (scene.durationMs ?? 0), 0) >= 3_600_000;
  }

  // Storyboard with a short-lived signed audio path per scene; the internal file name stays on the server.
  private publicStoryboard(row: VisualRow, multipart = true) {
    const exp = Date.now() + MEDIA_TTL_MS;
    const scenes = (row.storyboard?.scenes ?? []).map(({ audio, drawing, ...scene }, index) => ({
      ...scene,
      ...(drawing?.length ? { diagram: compileDrawing(drawing, scene.items, scene.durationMs ?? 0, scene.words) } : {}),
      audioUrl: audio ? `/chat/visual-lessons/media/${row.id}/${index}?exp=${exp}&sig=${signVisualMedia(row.id, index, exp)}` : null,
    }));
    const parts = row.storyboard?.parts ?? [];
    const truncated = !multipart && this.legacyTruncates(row.storyboard);
    return {
      title: truncated ? `Update the app for all parts — ${row.storyboard?.title ?? ''} (Part 1)` : row.storyboard?.title ?? '',
      subtitle: row.storyboard?.subtitle ?? '',
      scenes: truncated ? scenes.slice(parts[0].start, parts[0].end) : scenes,
      ...(multipart && parts.length ? { parts } : {}),
    };
  }

  private summary(row: Omit<VisualRow, 'source_hash'>) {
    return {
      id: row.id, lessonId: row.lesson_id, version: row.version, status: effectiveStatus(row as VisualRow),
      reviewNotes: row.review_notes ?? [], durationMs: row.duration_ms, error: row.error_message,
      progress: row.progress ?? (row.storyboard as (VisualStoryboard & { progress?: GenerationProgress }) | null)?.progress ?? null,
      createdAt: row.created_at, updatedAt: row.updated_at, approvedAt: row.approved_at,
      resumable: effectiveStatus(row as VisualRow) === 'failed' && fs.existsSync(checkpointFile(row.id)),
    };
  }

  // ----- Students -----

  private async studentUnit(studentId: string, lessonId: string) {
    if (!ID.test(lessonId)) throw new BadRequestException('Select a Unit first.');
    const profile = await this.studentAuth.resolveStudentProfile(studentId);
    const unit = curriculumRows<Unit>(await this.db.client.from('lessons').select('*').eq('id', lessonId).limit(1))[0];
    if (!unit || !profile.schoolId || !profile.className || unit.is_active === false) throw new ForbiddenException('This Unit is not available for your class.');
    if (isManagedUnit(unit)) {
      await assertManagedUnitAccess(this.db, unit, { schoolId: profile.schoolId, classNames: [profile.className] });
    } else {
      const [teacher, visibility] = await Promise.all([
        this.db.client.from('teachers').select('id').eq('id', unit.teacher_id).eq('school_id', profile.schoolId).limit(1),
        this.db.client.from('lesson_class_visibility').select('lesson_id')
          .eq('lesson_id', lessonId).eq('class_name', profile.className).eq('is_visible', true).limit(1),
      ]);
      if (teacher.error || visibility.error) throw new ServiceUnavailableException('Unit access could not be verified.');
      if (!teacher.data?.length || !visibility.data?.length) throw new ForbiddenException('This Unit is not available for your class.');
    }
    return unit;
  }

  private async approvedFor(lessonIds: string[]) {
    if (!lessonIds.length) return [] as VisualRow[];
    return this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons').select('*')
      .in('lesson_id', lessonIds).eq('status', 'approved'), 'read videos');
  }

  // Long Units contain every word timing and drawing. Library and progress reads need only metadata.
  private async approvedCards(lessonIds: string[]) {
    type Card = Pick<VisualRow, 'id' | 'lesson_id' | 'duration_ms'> & {
      title?: string; subtitle?: string; scene_count?: number; part_count?: number; storyboard?: VisualStoryboard;
    };
    if (!lessonIds.length) return [];
    const cards = this.rows<Card>(await this.db.client.from('unit_visual_lessons')
      .select('id,lesson_id,duration_ms,title:storyboard->>title,subtitle:storyboard->>subtitle,scene_count:storyboard->scene_count,part_count:storyboard->part_count')
      .in('lesson_id', lessonIds).eq('status', 'approved'), 'read video details');
    const older = cards.filter((row) => !row.scene_count && !row.storyboard);
    const legacy = new Map((await this.approvedFor(older.map((row) => row.lesson_id))).map((row) => [row.id, row.storyboard]));
    return cards.map((row) => {
      const board = row.storyboard ?? legacy.get(row.id);
      return {
        id: row.id, lesson_id: row.lesson_id, duration_ms: row.duration_ms,
        title: row.title ?? board?.title, subtitle: row.subtitle ?? board?.subtitle,
        sceneCount: row.scene_count ?? board?.scenes.length ?? 0, partCount: row.part_count ?? board?.parts?.length ?? 1,
      };
    });
  }

  private async progressFor(studentId: string, ids: string[]) {
    if (!ids.length) return new Map<string, { last_scene: number; completed_at: string | null }>();
    const rows = this.rows<{ visual_lesson_id: string; last_scene: number; completed_at: string | null }>(
      await this.db.client.from('student_visual_lesson_progress').select('*').eq('student_id', studentId).in('visual_lesson_id', ids), 'read progress');
    return new Map(rows.map((row) => [row.visual_lesson_id, row]));
  }

  async studentLibrary(studentId: string) {
    const profile = await this.studentAuth.resolveStudentProfile(studentId);
    if (!profile.schoolId || !profile.className) return { units: [] };
    const { lessons } = await this.curriculum.listLessons({ student: true, schoolId: profile.schoolId, className: profile.className });
    const units = (lessons as Unit[]).filter((unit) => unit.is_active !== false);
    const videos = await this.approvedCards(units.map((unit) => unit.id));
    const progress = await this.progressFor(studentId, videos.map((video) => video.id));
    const byLesson = new Map(videos.map((video) => [video.lesson_id, video]));
    return {
      units: units.map((unit) => {
        const video = byLesson.get(unit.id);
        const saved = video && progress.get(video.id);
        return {
          lessonId: unit.id, title: unit.title, subject: unit.subject, className: unit.class_name, orderIndex: unit.order_index ?? 0,
          video: video ? {
            id: video.id, title: video.title || unit.title, subtitle: video.subtitle || '',
            durationMs: video.duration_ms ?? 0, sceneCount: video.sceneCount, partCount: video.partCount,
            lastScene: saved?.last_scene ?? 0, completed: Boolean(saved?.completed_at),
          } : null,
        };
      }),
    };
  }

  async studentVideo(studentId: string, lessonId: string, multipart = false) {
    const unit = await this.studentUnit(studentId, lessonId);
    const [video] = await this.approvedFor([unit.id]);
    if (!video?.storyboard) throw new NotFoundException('The animated video for this Unit is coming soon.');
    const saved = (await this.progressFor(studentId, [video.id])).get(video.id);
    return {
      lessonId: unit.id, unitTitle: unit.title, subject: unit.subject, className: unit.class_name,
      video: { id: video.id, durationMs: video.duration_ms ?? 0,
        lastScene: !multipart && this.legacyTruncates(video.storyboard)
          ? Math.min(saved?.last_scene ?? 0, video.storyboard.parts![0].end - 1) : saved?.last_scene ?? 0,
        completed: Boolean(saved?.completed_at), ...this.publicStoryboard(video, multipart) },
    };
  }

  async saveProgress(studentId: string, lessonId: string, scene: unknown, completed: unknown) {
    const unit = await this.studentUnit(studentId, lessonId);
    const [video] = await this.approvedCards([unit.id]);
    if (!video?.sceneCount) throw new NotFoundException('The animated video for this Unit is coming soon.');
    const count = video.sceneCount;
    const lastScene = Math.max(0, Math.min(count - 1, Math.floor(Number(scene) || 0)));
    const previous = (await this.progressFor(studentId, [video.id])).get(video.id);
    const now = new Date().toISOString();
    const row = {
      student_id: studentId, visual_lesson_id: video.id, last_scene: Math.max(previous?.last_scene ?? 0, lastScene),
      completed_at: previous?.completed_at || (completed === true && lastScene === count - 1 ? now : null), updated_at: now,
    };
    this.rows(await this.db.client.from('student_visual_lesson_progress').upsert(row, { onConflict: 'student_id,visual_lesson_id' }), 'save progress');
    return { lastScene: row.last_scene, completed: Boolean(row.completed_at) };
  }

  async mediaFile(id: string, scene: number, exp: number, sig: string) {
    if (!verifyVisualMedia(id, scene, exp, sig)) throw new ForbiddenException('This video link has expired. Reopen the video.');
    // Don't transfer the entire illustrated Unit for each clip. The local DB mock returns whole rows.
    const [row] = this.rows<Pick<VisualRow, 'status' | 'storyboard'> & { clip?: string }>(await this.db.client.from('unit_visual_lessons')
      .select(`status,clip:storyboard->scenes->${scene}->>audio`).eq('id', id).limit(1), 'read video');
    const file = row && ['approved', 'review'].includes(row.status) ? row.clip ?? row.storyboard?.scenes?.[scene]?.audio : undefined;
    const fullPath = file ? path.join(visualMediaRoot(), id, path.basename(file)) : '';
    if (!fullPath || !fs.existsSync(fullPath)) throw new NotFoundException('Narration audio is unavailable.');
    return fullPath;
  }

  // ----- Owner -----

  private async ownerUnit(target: Target, lessonId: string): Promise<Unit> {
    const units = await this.curriculum.listOwnerCurriculum(target);
    const unit = (units as Unit[]).find((row) => row.id === lessonId);
    if (!unit) throw new NotFoundException('This Unit is not part of the selected curriculum.');
    return unit;
  }

  private async ownerRow(target: Target, id: string) {
    if (!ID.test(id)) throw new BadRequestException('Invalid video.');
    const [row] = this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons').select('*').eq('id', id).limit(1), 'read video');
    if (!row) throw new NotFoundException('Video version not found.');
    await this.ownerUnit(target, row.lesson_id);
    return row;
  }

  async ownerList(target: Target) {
    const units = (await this.curriculum.listOwnerCurriculum(target)) as Array<Unit & { documents?: unknown[]; source?: string }>;
    const ids = units.map((unit) => unit.id);
    const versions = ids.length ? this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons').select(SUMMARY_COLUMNS)
      .in('lesson_id', ids).order('version', { ascending: false }), 'read videos') : [];
    return {
      voiceReady: Boolean(visualVoiceConfig()),
      units: units.map((unit) => ({
        lessonId: unit.id, title: unit.title, subject: unit.subject, className: unit.class_name, orderIndex: unit.order_index ?? 0,
        source: unit.source, documentCount: unit.documents?.length ?? 0,
        versions: versions.filter((row) => row.lesson_id === unit.id).map((row) => this.summary(row)),
      })),
    };
  }

  async ownerVersion(target: Target, id: string) {
    const row = await this.ownerRow(target, id);
    return { ...this.summary(row), ...this.publicStoryboard(row) };
  }

  // Permanently removes one version: students lose it at once, with its narration and watch progress.
  async remove(target: Target, id: string) {
    const row = await this.ownerRow(target, id);
    if (effectiveStatus(row) === 'generating' || this.jobs.has(id)) throw new ConflictException('Stop the generation before deleting this video.');
    const removed = this.rows(await this.db.client.from('unit_visual_lessons').delete()
      .eq('id', id).eq('status', row.status).select('id'), 'delete the video');
    if (!removed.length) throw new ConflictException('This video just changed. Refresh and try again.');
    fs.rmSync(path.join(visualMediaRoot(), row.id), { recursive: true, force: true });
    return { id: row.id };
  }

  // Checks that nothing else is generating this Unit, then reads its current textbook material.
  private async prepareJob(lessonId: string) {
    if (!visualVoiceConfig()) throw new ServiceUnavailableException('ElevenLabs is not configured on the server (ELEVENLABS_API_KEY).');
    if (this.running.has(lessonId)) throw new ConflictException('A video for this Unit is already being generated.');
    const existing = this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons').select(SUMMARY_COLUMNS)
      .eq('lesson_id', lessonId).order('version', { ascending: false }), 'read videos');
    if (existing.some((row) => effectiveStatus(row) === 'generating')) throw new ConflictException('A video for this Unit is already being generated.');
    const chunks = (await loadAdaptiveChunks(this.db, lessonId)) as { data: VisualSourceChunk[]; error: unknown };
    if (chunks.error) throw new ServiceUnavailableException('Visual Learning could not read this Unit.');
    const usable = chunks.data.filter((chunk) => chunk.chunk_text?.trim());
    if (!usable.length) throw new BadRequestException('Upload readable textbook material for this Unit first.');
    return { existing, usable };
  }

  private startJob(id: string, unit: Unit, chunks: VisualSourceChunk[]) {
    this.running.add(unit.id);
    const controller = new AbortController();
    this.jobs.set(id, controller);
    void this.runJob(id, unit, chunks, controller.signal).catch((error) => {
      console.error('Visual Learning job could not finish', (error as Error).message);
    }).finally(() => { this.running.delete(unit.id); this.jobs.delete(id); });
  }

  async generate(target: Target, lessonId: string) {
    if (!ID.test(lessonId)) throw new BadRequestException('Select a Unit first.');
    const unit = await this.ownerUnit(target, lessonId);
    const { existing, usable } = await this.prepareJob(lessonId);
    for (const stale of existing.filter((row) => row.status === 'generating')) {
      await this.db.client.from('unit_visual_lessons').update({ status: 'failed', error_message: 'Generation was interrupted.', updated_at: new Date().toISOString() }).eq('id', stale.id);
    }
    const [row] = this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons').insert({
      lesson_id: lessonId, version: (existing[0]?.version ?? 0) + 1, status: 'generating', source_hash: visualSourceHash(unit, usable),
    }).select(SUMMARY_COLUMNS), 'start generation');
    this.startJob(row.id, unit, usable);
    return this.summary(row);
  }

  async resume(target: Target, id: string) {
    const row = await this.ownerRow(target, id);
    if (effectiveStatus(row) !== 'failed' || !fs.existsSync(checkpointFile(id))) {
      throw new ConflictException('This version has no saved progress to resume.');
    }
    const unit = await this.ownerUnit(target, row.lesson_id);
    const { usable } = await this.prepareJob(row.lesson_id);
    if (visualSourceHash(unit, usable) !== row.source_hash) {
      throw new ConflictException('The Unit material changed since this version started. Generate a new version instead.');
    }
    const [resumed] = this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons')
      .update({ status: 'generating', error_message: null, updated_at: new Date().toISOString() })
      .eq('id', id).eq('status', row.status).eq('updated_at', row.updated_at).select(SUMMARY_COLUMNS), 'resume generation');
    if (!resumed) throw new ConflictException('This video changed before it could be resumed. Refresh and try again.');
    this.startJob(id, unit, usable);
    return this.summary(resumed);
  }

  async stop(target: Target, id: string) {
    const row = await this.ownerRow(target, id);
    if (row.status !== 'generating') throw new ConflictException('This video is no longer being generated.');
    const [stopped] = this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons')
      .update({ status: 'failed', error_message: 'Stopped by owner.', updated_at: new Date().toISOString() })
      .eq('id', id).eq('status', 'generating').select(SUMMARY_COLUMNS), 'stop generation');
    if (!stopped) throw new ConflictException('This video finished or changed before it could be stopped.');
    this.jobs.get(id)?.abort(new Error('Stopped by owner.'));
    return this.summary(stopped);
  }

  async approve(target: Target, id: string) {
    const row = await this.ownerRow(target, id);
    if (row.status !== 'review') throw new ConflictException('Only a video waiting for review can be approved.');
    const now = new Date().toISOString();
    this.rows(await this.db.client.from('unit_visual_lessons').update({ status: 'retired', updated_at: now })
      .eq('lesson_id', row.lesson_id).eq('status', 'approved').select('id'), 'retire the previous video');
    const [approved] = this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons')
      .update({ status: 'approved', approved_at: now, updated_at: now }).eq('id', id).eq('status', 'review').select(SUMMARY_COLUMNS), 'approve the video');
    if (!approved) throw new ConflictException('This video changed while you were reviewing it. Refresh and try again.');
    return this.summary(approved);
  }

  async reject(target: Target, id: string) {
    const row = await this.ownerRow(target, id);
    if (!['review', 'failed', 'retired', 'approved'].includes(effectiveStatus(row))) throw new ConflictException('This video is still being generated.');
    const [rejected] = this.rows<VisualRow>(await this.db.client.from('unit_visual_lessons')
      .update({ status: 'rejected', updated_at: new Date().toISOString() }).eq('id', id).select(SUMMARY_COLUMNS), 'reject the video');
    fs.rmSync(path.join(visualMediaRoot(), id), { recursive: true, force: true });
    return this.summary(rejected);
  }

  // ----- Generation -----

  private async ask<T>(system: string, input: object, schema: { name: string; schema: Record<string, unknown> },
    read: (data: Record<string, unknown>, corrected: boolean) => T, maxOutputTokens: number, signal?: AbortSignal): Promise<T> {
    const user = { role: 'user', content: JSON.stringify(input) };
    let correction = '';
    let rejected = '';
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      let raw: string;
      for (let emptyAttempts = 0; ; emptyAttempts++) {
        try {
          raw = await this.llm.query([
            { role: 'system', content: `${system}${correction}` }, user,
            ...(attempt ? [{ role: 'assistant', content: rejected }, { role: 'user', content: 'Return the complete corrected JSON.' }] : []),
          ], { requireModelResponse: true, requireCompleteResponse: true, responseFormat: 'json', jsonSchema: schema,
            maxOutputTokens, reasoningEffort: 'medium',
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]) : AbortSignal.timeout(10 * 60_000) });
          break;
        } catch (error) {
          signal?.throwIfAborted();
          if (!(error instanceof LlmIncompleteResponseError)) throw error;
          if (error.reason === 'length') {
            throw new IncompleteSection('The AI response exceeded its per-request limit.');
          }
          if (error.reason === 'empty' && emptyAttempts < 2) continue;
          throw new ServiceUnavailableException(error.reason === 'refused'
            ? 'The AI provider declined this section.'
            : 'The AI provider returned an empty response repeatedly. Please try again.');
        }
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = readMasteryJson(raw);
        return read(parsed, attempt > 0);
      } catch (error) {
        if (!parsed && schema === storyboardSchema && raw.trimStart().startsWith('{')) {
          throw new IncompleteSection('The model did not finish a textbook section.');
        }
        if (!(error instanceof ServiceUnavailableException) || attempt >= 2) throw error;
        correction = `\nFORMAT CORRECTION: ${error.message} Return a complete corrected JSON object.`;
        rejected = raw;
      }
    }
  }

  async writeStoryboard(unit: Pick<Unit, 'title' | 'subject' | 'class_name'>, chunks: VisualSourceChunk[],
    signal?: AbortSignal, progress?: (value: GenerationProgress) => Promise<void>,
    checkpoint: VisualCheckpoint = { voiced: [] }, save: () => void = () => {}) {
    const meta = { title: unit.title, subject: unit.subject, class_name: unit.class_name };
    const state = checkpoint.writing ?? {
      sections: visualSections(chunks), next: 0, issues: [], earlierContext: '',
      storyboard: { title: unit.title, subtitle: '', scenes: [], sectionStarts: [] },
    };
    const { sections, storyboard, issues } = state;
    if (!sections.length) throw new BadRequestException('Upload readable textbook material for this Unit first.');
    checkpoint.writing = state;
    const expandedBudget = this.llm.openAiModel === 'gpt-6-luna' && !this.llm.ollamaOnly;
    const draftBudget = expandedBudget ? 32000 : 16000;
    const retryBudget = expandedBudget ? 48000 : 16000;
    const reviewRetryBudget = expandedBudget ? 32000 : 16000;
    while (state.next < sections.length) {
      const index = state.next;
      signal?.throwIfAborted();
      await progress?.({ stage: 'Preparing textbook sections', current: index + 1, total: sections.length });
      const excerpts = sections[index];
      const last = index === sections.length - 1;
      const part = { first: index === 0, last, needExample: last && !storyboard.scenes.some((scene) => scene.type === 'example') };
      const input = { unit: meta, textbookExcerpts: excerpts, earlierContext: state.earlierContext };
      const prompt = storyboardPrompt(meta, part);
      const read = (data: Record<string, unknown>, corrected: boolean) => readStoryboardSection(data, part, excerpts, corrected);
      const requestDraft = async (instructions: string, data: object) => {
        try {
          return await this.ask(instructions, data, storyboardSchema, read, draftBudget, signal);
        } catch (error) {
          if (!(error instanceof IncompleteSection) || excerpts.length !== 1 || excerpts[0].text.length >= 1000) throw error;
          return this.ask(instructions, data, storyboardSchema, read, retryBudget, signal);
        }
      };
      const review = async (draft: ReturnType<typeof read>) => {
        await progress?.({ stage: 'Reviewing textbook sections', current: index + 1, total: sections.length });
        const reviewInput = { ...input, storyboard: draft };
        const readReview = (data: Record<string, unknown>) => readStoryboardReview(data, draft.scenes.length);
        try {
          return await this.ask(storyboardReviewPrompt(meta), reviewInput, storyboardReviewSchema, readReview, 16000, signal);
        } catch (error) {
          if (!(error instanceof IncompleteSection)) throw error;
          try {
            return await this.ask(storyboardReviewPrompt(meta), reviewInput, storyboardReviewSchema, readReview, reviewRetryBudget, signal);
          } catch (retryError) {
            if (!(retryError instanceof IncompleteSection)) throw retryError;
            throw new ServiceUnavailableException('The AI review exceeded its response limit twice.');
          }
        }
      };
      try {
        if (!state.pending) {
          state.pending = { draft: await requestDraft(prompt, input), revised: false };
          save();
        }
        if (!state.pending.notes) {
          state.pending.notes = await review(state.pending.draft);
          save();
        }
        if (state.pending.notes.length && !state.pending.revised) {
          await progress?.({ stage: 'Revising textbook sections', current: index + 1, total: sections.length });
          const revision = await requestDraft(`${prompt}\nREVISION: Fix every reviewer problem and preserve all other content. Return this complete section.`,
            { ...input, previousStoryboard: state.pending.draft, problems: state.pending.notes });
          state.pending = { draft: revision, revised: true };
          save();
          state.pending.notes = await review(revision);
          save();
        }
        const { draft, notes } = state.pending;
        if (part.first) {
          storyboard.title = draft.title;
          storyboard.subtitle = draft.subtitle;
        }
        if (draft.continuity) state.earlierContext = draft.continuity;
        issues.push(...notes!.map((note) => ({ ...note, scene: note.scene + storyboard.scenes.length })));
        storyboard.sectionStarts!.push(storyboard.scenes.length);
        storyboard.scenes.push(...draft.scenes);
        delete state.pending;
        state.next++;
        save();
      } catch (error) {
        // A provider's response budget is per request, not a ceiling on the video.
        if (!(error instanceof IncompleteSection)) throw error;
        if (excerpts.length > 1) {
          const middle = Math.ceil(excerpts.length / 2);
          sections.splice(index, 1, excerpts.slice(0, middle), excerpts.slice(middle));
        } else {
          const [excerpt] = excerpts;
          if (excerpt.text.length < 1000) throw error;
          let middle = Math.ceil(excerpt.text.length / 2);
          if (/[\uD800-\uDBFF]/.test(excerpt.text[middle - 1])) middle--;
          sections.splice(index, 1, [{ ...excerpt, text: excerpt.text.slice(0, middle) }], [{ ...excerpt, text: excerpt.text.slice(middle) }]);
        }
        delete state.pending;
        save();
      }
    }
    return { storyboard, issues };
  }

  async voiceStoryboard(storyboard: VisualStoryboard, directory: string,
    signal?: AbortSignal, progress?: (value: GenerationProgress) => Promise<void>,
    scenes: VisualScene[] = [], save: () => void = () => {}) {
    const voice = visualVoiceConfig();
    if (!voice) throw new ServiceUnavailableException('ElevenLabs is not configured on the server (ELEVENLABS_API_KEY).');
    fs.mkdirSync(directory, { recursive: true });
    for (const [index, scene] of storyboard.scenes.entries()) {
      signal?.throwIfAborted();
      const saved = scenes[index]?.audio;
      if (saved && fs.existsSync(path.join(directory, saved))) continue;
      await progress?.({ stage: 'Recording narration', current: index + 1, total: storyboard.scenes.length });
      const narration = await narrateScene(voice, scene.narration, {
        previous: storyboard.scenes[index - 1]?.narration, next: storyboard.scenes[index + 1]?.narration, signal,
      });
      signal?.throwIfAborted();
      const file = `scene-${index}.mp3`;
      const recording = path.join(directory, `recording-${index}.mp3`);
      fs.writeFileSync(recording, narration.audio);
      const pcm = await decodeAudio(recording, signal);
      const { alignment, cuts, pauses } = planPauses(scene, narration.spoken, narration.alignment,
        (at, min) => quietCut(pcm, at, min));
      if (cuts.length) {
        await insertSilences(pcm, path.join(directory, file), cuts, signal);
        fs.rmSync(recording);
      } else fs.renameSync(recording, path.join(directory, file));
      const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', path.join(directory, file)], { signal });
      const actualMs = Math.ceil(Number(stdout.trim()) * 1000);
      if (!Number.isFinite(actualMs) || actualMs <= 0) throw new ServiceUnavailableException(`Could not measure narration for scene ${index + 1}.`);
      const timed = timeScene(scene, narration.spoken, alignment, actualMs + 600);
      scenes[index] = { ...timed, pauses, durationMs: Math.max(timed.durationMs ?? 0, actualMs), narration: visualSpokenText(scene.narration), audio: file };
      save();
    }
    const parts = splitVisualParts(scenes, storyboard.sectionStarts);
    return { ...storyboard, scene_count: scenes.length, part_count: parts.length, scenes, parts };
  }

  private async runJob(id: string, unit: Unit, chunks: VisualSourceChunk[], signal: AbortSignal) {
    const directory = path.join(visualMediaRoot(), id);
    let latest: GenerationProgress = { stage: 'Starting', current: 1, total: 1 };
    const progress = async (value: GenerationProgress) => {
      latest = value;
      signal.throwIfAborted();
      const updated = this.rows(await this.db.client.from('unit_visual_lessons')
        .update({ storyboard: { progress: value }, updated_at: new Date().toISOString() })
        .eq('id', id).eq('status', 'generating').select('id'), 'update generation progress');
      if (!updated.length) throw new Error('Generation was stopped or interrupted.');
      signal.throwIfAborted();
    };
    // Detect a stop handled by another server as well as refreshing the heartbeat.
    const heartbeat = setInterval(async () => {
      try {
        const active = this.rows(await this.db.client.from('unit_visual_lessons').update({ updated_at: new Date().toISOString() })
          .eq('id', id).eq('status', 'generating').select('id'), 'refresh generation status');
        if (!active.length) this.jobs.get(id)?.abort(new Error('Generation was stopped or interrupted.'));
      } catch (error) {
        console.warn('Visual Learning generation heartbeat failed', (error as Error).message);
      }
    }, 10_000);
    try {
      let furthest = 0;
      let stalled = 0;
      for (;;) {
        let checkpoint: VisualCheckpoint = { voiced: [] };
        try {
          // Every attempt continues from the saved work, exactly like Resume.
          checkpoint = readCheckpoint(id);
          const save = () => writeCheckpoint(id, checkpoint);
          const { storyboard, issues } = await this.writeStoryboard(unit, chunks, signal, progress, checkpoint, save);
          const voiced = await this.voiceStoryboard(storyboard, directory, signal, progress, checkpoint.voiced, save);
          const durationMs = voiced.scenes.reduce((total, scene) => total + (scene.durationMs ?? 0), 0);
          signal.throwIfAborted();
          const saved = this.rows(await this.db.client.from('unit_visual_lessons').update({
            status: 'review', storyboard: voiced, review_notes: issues, duration_ms: durationMs, error_message: null, updated_at: new Date().toISOString(),
          }).eq('id', id).eq('status', 'generating').select('id'), 'save the video');
          if (!saved.length) throw new Error('Generation was stopped or interrupted.');
          fs.rmSync(checkpointFile(id), { force: true });
          return;
        } catch (error) {
          signal.throwIfAborted();
          console.error('Visual Learning generation failed', (error as Error)?.message);
          const reached = (checkpoint.writing?.next ?? 0) + checkpoint.voiced.filter(Boolean).length;
          stalled = reached > furthest ? 1 : stalled + 1;
          furthest = Math.max(furthest, reached);
          if (needsOwner(error)) throw error;
          if (stalled >= MAX_STALLED_ATTEMPTS) {
            throw new Error(`Stopped after ${stalled} failed attempts in a row. ${(error as Error)?.message}`);
          }
          await progress({ ...latest, stage: `Retrying automatically (${stalled} of ${MAX_STALLED_ATTEMPTS - 1})` });
          await delay(Math.min(MAX_RETRY_DELAY_MS, this.retryDelayMs * 2 ** (stalled - 1)), undefined, { signal });
        }
      }
    } catch (error) {
      // Saved sections and audio stay on disk so the owner can resume without paying for them again.
      this.rows(await this.db.client.from('unit_visual_lessons').update({
        status: 'failed', error_message: String((error as Error)?.message || 'Generation failed').slice(0, 500), updated_at: new Date().toISOString(),
      }).eq('id', id).eq('status', 'generating').select('id'), 'save generation failure');
    } finally {
      clearInterval(heartbeat);
    }
  }
}
