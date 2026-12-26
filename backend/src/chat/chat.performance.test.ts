import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'crypto';
import { performance } from 'perf_hooks';
import { EventEmitter } from 'events';
import { createServer } from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough, Readable } from 'stream';
import { Response as NodeFetchResponse } from 'node-fetch';
import { ChatService } from './chat.service';
import { ChatController } from './chat.controller';
import { LlmService } from '../llm/llm.service';
import { SupabaseService } from '../supabase.service';
import { EmbeddingsService } from '../embeddings/embeddings.service';
import { StudentAuthService } from '../auth/student-auth.service';
import { OrchardService } from '../orchard/orchard.service';
import { LocalFeedService } from '../shared/local-feed.service';
import { SchoolworkStatusService } from './schoolwork-status.service';
import { LearningScoreService } from '../progress/learning-score.service';
import { SAM_LANGUAGES } from './sam-languages';
import { allMasteryContent, cachedMasteryTemplate, prepareMasteryTemplate, prioritizeMasteryTemplate, type MasteryPlan } from './mastery-path';
import { masteryAssessmentSchema, masteryBiteSizeSchema, masterySessionSchema } from './mastery-language';
import { questionBankIdle, type QuestionBankView } from './mastery-question-bank';
import { RequestPerformance, RequestPerformanceInterceptor } from '../shared/request-performance';
import { CurriculumMaterialCache } from '../shared/curriculum-material-cache';
import { CurriculumService } from '../curriculum/curriculum.service';
import { FlashcardsService } from '../games/flashcards.service';
import { QuizRushService } from '../games/quiz-rush.service';
import { SchoolManagementService } from '../auth/school-management.service';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AuthGuard } from '../auth/auth.guard';
import { ExamControlService } from '../exams/exam-control.service';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

type Row = Record<string, unknown>;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(options: { teacher?: boolean; holdEmbedding?: boolean; holdPersistence?: boolean; failHistory?: boolean; failChunks?: boolean; failSourceResult?: string; latencyMs?: number; curriculumLatencyMs?: number; unsafeReply?: boolean; invalidReview?: boolean; reviewOnceInvalid?: boolean; outOfScopeReply?: boolean; reply?: string; materials?: CurriculumMaterialCache } = {}) {
  const studentId = randomUUID();
  const conversationId = `conv-${studentId}:subject-science:lesson-lesson`;
  const embedding = deferred();
  const embeddingStarted = deferred();
  const persistence = deferred();
  const backgroundDone = deferred();
  if (!options.holdEmbedding) embedding.resolve();
  if (!options.holdPersistence) persistence.resolve();
  const reads: string[] = [];
  const materialReads: string[] = [];
  const filters: Array<{ table: string; key: string; value: unknown }> = [];
  const writes: Array<{ table: string; rows: Row[] }> = [];
  const prompts: Array<Array<{ role: string; content: string }>> = [];
  const requestOptions: Array<Parameters<LlmService['query']>[1]> = [];
  const embeddingTexts: string[] = [];
  const tables: Record<string, Row[]> = {
    students: [{ id: studentId, name: 'Learner', class_name: 'Class 8' }],
    schools: [{ id: studentId, syllabus: null }],
    lessons: [{ id: 'lesson', title: 'Plants', subject: 'Science', teacher_id: studentId }],
    lesson_class_visibility: [{ lesson_id: 'lesson', class_name: 'Class 8', is_visible: true }],
    teachers: [],
    lesson_chunks: [
      { id: 'c1', lesson_id: 'lesson', document_id: 'textbook', chunk_text: 'Leaves use sunlight to make food.', embedding: [1, 0] },
      { id: 'c2', lesson_id: 'lesson', document_id: 'revision', chunk_text: 'Important question: Why do plants need sunlight?', embedding: [1, 0] },
    ],
    lesson_documents: [
      { id: 'textbook', lesson_id: 'lesson', file_name: 'Lesson.pdf' },
      { id: 'revision', lesson_id: 'lesson', file_name: 'Important questions.pdf' },
    ],
    memories: [{ key: 'preference', value: 'Use garden examples', embedding: [1, 0] }],
    messages: [
      { role: 'ai', message: 'What do roots absorb?' },
      { role: 'user', message: 'Teach me about roots' },
    ],
    conversation_snapshots: [],
    curriculum_diagrams: [],
    homework: [{
      id: randomUUID(), subject: 'Science', title: 'Plant worksheet',
      note: 'Describe the function of a leaf',
    }],
    homework_attempts: [],
  };
  const db: SupabaseService = Object.create(SupabaseService.prototype);
  db.client = {
    from(table: string) {
      let additions: Row[] | undefined;
      let changes: Row | undefined;
      let deleting = false;
      const equals: Array<[string, unknown]> = [];
      const query = {
        select() { return query; },
        eq(key: string, value: unknown) { filters.push({ table, key, value }); equals.push([key, value]); return query; },
        in() { return query; },
        range() { return query; },
        order() { return query; },
        limit() { return query; },
        insert(rows: Row | Row[]) {
          additions = Array.isArray(rows) ? rows : [rows];
          if (['lessons', 'lesson_documents'].includes(table)) {
            additions = additions.map((row) => ({ id: randomUUID(), ...row }));
          }
          return query;
        },
        update(row: Row) { changes = row; return query; },
        delete() { deleting = true; return query; },
        then(resolve: (result: { data: Row[]; error: { message: string } | null }) => void, reject: (error: Error) => void) {
          reads.push(table);
          if (!additions && !changes && !deleting && ['lesson_chunks', 'lesson_documents'].includes(table)) materialReads.push(table);
          const finish = () => {
            if (options.failHistory && table === 'messages' && !additions) {
              reject(new Error('simulated history outage'));
            } else if (options.failChunks && table === 'lesson_chunks') {
              reject(new Error('simulated lesson chunks outage'));
            } else if (options.failSourceResult === table) {
              resolve({ data: [], error: { message: 'simulated source query error' } });
            } else {
              if (additions) writes.push({ table, rows: additions });
              const matches = (row: Row) => equals.every(([key, value]) => row[key] === value);
              const masteryMatches = table === 'unit_mastery_paths' && changes ? (tables[table] || []).filter(matches) : null;
              if (changes) (tables[table] || []).filter(matches).forEach((row) => Object.assign(row, changes));
              if (deleting) tables[table] = (tables[table] || []).filter((row) => !matches(row));
              if (additions && ['lessons', 'lesson_documents', 'lesson_chunks', 'lesson_class_visibility', 'unit_mastery_paths', 'unit_mastery_templates', 'unit_question_bank_units', 'unit_question_bank_plans', 'unit_question_bank_stories', 'curriculum_diagrams'].includes(table)) {
                tables[table] = [...(tables[table] || []), ...additions];
              }
              const rows = additions || tables[table] || [];
              resolve({ data: masteryMatches ?? ((options.teacher && table === 'lessons') ||
                  ['lesson_class_visibility', 'lesson_documents', 'lesson_chunks', 'teachers', 'schools', 'school_curriculum_hidden_units', 'unit_mastery_paths', 'unit_mastery_templates',
                    'curriculum_question_banks', 'curriculum_question_bank_items', 'curriculum_question_bank_units', 'unit_question_bank_plans', 'unit_question_bank_stories', 'curriculum_diagrams'].includes(table) ||
                  (table === 'lessons' && equals.some(([key]) => key.startsWith('curriculum_')))
                ? rows.filter(matches) : rows), error: null });
            }
          };
          const latency = ['lesson_chunks', 'lesson_documents'].includes(table)
            ? options.curriculumLatencyMs ?? options.latencyMs : options.latencyMs;
          if (latency) setTimeout(finish, latency);
          else setImmediate(finish);
        },
      };
      return query;
    },
  };
  const llm: LlmService = Object.create(LlmService.prototype);
  let reviewCount = 0;
  llm.query = async (input, opts) => {
    assert(Array.isArray(input));
    prompts.push(input);
    requestOptions.push(opts);
    if (input[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW')) {
      reviewCount++;
      if (options.invalidReview || (options.reviewOnceInvalid &&
          (reviewCount === 1 || !input[0].content.includes('FORMAT CORRECTION')))) return 'invalid review';
      const payload = JSON.parse(input[1].content);
      return JSON.stringify({ homeworkIndex: options.unsafeReply || payload.knownAssignedHomework ? 0 : null, safe: !options.unsafeReply });
    }
    if (options.unsafeReply) return 'The angles always add to 180 degrees, or half a turn.';
    if (options.outOfScopeReply) return 'OUT_OF_SCOPE';
    if (options.reviewOnceInvalid) return 'Think about what the leaf uses to get started. What could you look for in your lesson?';
    return options.reply ?? 'Leaves use sunlight to make food. Why is sunlight important?';
  };
  const embeddings: EmbeddingsService = Object.create(EmbeddingsService.prototype);
  embeddings.embed = async (text) => {
    embeddingTexts.push(text);
    embeddingStarted.resolve();
    await embedding.promise;
    if (options.latencyMs) await new Promise((resolve) => setTimeout(resolve, options.latencyMs));
    return [1, 0];
  };
  const auth: StudentAuthService = Object.create(StudentAuthService.prototype);
  auth.resolveStudentProfile = async (id) => ({ id, name: 'Learner', className: 'Class 8', schoolId: studentId, teacherId: '' });
  auth.listClassTeachers = async () => [{ id: 'science-teacher', name: 'Science teacher', subject: 'Science' }];
  const orchard: OrchardService = Object.create(OrchardService.prototype);
  let growth = 0;
  orchard.recordActivity = async () => { growth++; return {}; };
  const feed: LocalFeedService = Object.create(LocalFeedService.prototype);
  feed.listHomeworkForStudent = () => [];
  feed.listAttemptsForStudent = () => [];
  const learning: LearningScoreService = Object.create(LearningScoreService.prototype);
  learning.listAssignedTests = async () => tables.tests || [];
  learning.getLearningScore = async () => ({
    hasData: true, score: 612, maxScore: 1000,
    trend: [{ score: 580 }, { score: 612 }, { score: null, future: true }],
    subjects: [{ name: 'Science', score: 55, status: 'needs-focus' }],
  });
  const materials = options.materials || new CurriculumMaterialCache();
  const chat = new ChatService(llm, db, embeddings, auth, orchard, feed, new SchoolworkStatusService(db, feed, auth, learning), materials);
  const snapshots: unknown[][] = [];
  let teacherSnapshot: Array<{ role: 'user' | 'assistant'; content: string; ts: string }> = [];
  Object.defineProperties(chat, {
    loadLocalSnapshotHistory: { value: () => options.teacher ? teacherSnapshot : [] },
    persistLocalSnapshotHistory: { value: (_actor: string, _conversation: string, turns: typeof teacherSnapshot) => {
      teacherSnapshot = turns;
      snapshots.push(turns);
    } },
    persistSnapshotHistory: { value: async (_student: string, _conversation: string, turns: unknown[]) => {
      await persistence.promise;
      snapshots.push(turns);
    } },
    upsertLessonMasteryRecord: { value: async () => { backgroundDone.resolve(); } },
  });
  return {
    chat, llm, studentId, conversationId, embedding, embeddingStarted, persistence, backgroundDone, reads, filters, writes,
    prompts, requestOptions, tables, snapshots, embeddingTexts, feed, auth, db, embeddings, materials, materialReads, orchard, growth: () => growth,
  };
}

test('Mastery Path resumes per student and only awards mastery after all checks and the final challenge', async () => {
  const f = fixture();
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  f.tables.lessons[0].subject = 'Biology';
  f.tables.homework = [];
  const signal = new AbortController().signal;
  const base = (index: number) => ({
    title: `Step ${index}`, question: `Explain light and leaves: check ${index}.`, sourceIndex: 1,
    kind: index % 2 ? 'scenario' : 'textbook',
  });
  const lesson = (index: number) => ({
    ...base(index), teach: 'Leaves capture light.', points: ['Light hits the leaf.', 'The leaf makes food.'],
    example: 'A leaf in the sun gets light to make food.',
  });
  const forceVisual = {
    type: 'formula', title: 'Try it', display: 'F = m × a', result: 'F', unit: 'N', expression: 'm * a', view: 'graph', xVar: 'm',
    variables: [{ name: 'm', label: 'Mass', min: 1, max: 10, step: 1, value: 2, unit: 'kg' },
      { name: 'a', label: 'Acceleration', min: 1, max: 10, step: 1, value: 3, unit: 'm/s²' }],
  };
  const plan = {
    concepts: [
      { ...lesson(1), type: 'written', written: true, rubric: 'PRIVATE marking guide' },
      { ...lesson(2), type: 'choice', options: ['Right option', 'Wrong one', 'Wrong two'], correct: 0,
        hint: 'PRIVATE hint two', explain: 'PRIVATE explain two', visual: forceVisual },
      { ...lesson(3), type: 'number', answer: 12, tolerance: 0.5, unit: 'N', hint: 'PRIVATE hint three', explain: 'PRIVATE explain three',
        visual: { ...forceVisual, expression: 'm / 0' } },
    ],
    final: [
      { ...base(4), type: 'number', answer: 7, tolerance: 0, hint: 'PRIVATE final hint', explain: 'Well done on the final.' },
      { ...base(5), type: 'written', written: true, rubric: 'PRIVATE marking guide' },
    ],
  };
  let credits = 0;
  let plansGenerated = 0;
  let assessments = 0;
  const photos: string[][] = [];
  f.orchard.creditUnitMastery = async (studentId, lessonId, subject) => {
    assert.deepEqual([studentId, lessonId, subject], [f.studentId, 'lesson', 'biology']);
    const saved = f.tables.unit_mastery_paths[0];
    if (!saved.orchard_at) { credits++; saved.orchard_at = '2026-12-21'; }
    return true;
  };
  f.llm.query = async (messages, options) => {
    assert(Array.isArray(messages));
    if (messages[0].content.includes('Build a bite-size Mastery Path')) {
      plansGenerated++;
      assert.match(messages[0].content, /structure and function/);
      assert.match(messages[1].content, /Leaves use sunlight/);
      return JSON.stringify(plan);
    }
    const { answer } = JSON.parse(messages[1].content);
    assessments++;
    if (options?.imageBase64List?.length) photos.push(options.imageBase64List);
    return JSON.stringify({
      outcome: answer === 'Football results?' ? 'redirect' : answer === 'unclear' ? 'unreadable' : 'pass',
      feedback: 'You explained the process clearly.',
    });
  };
  let path = (await f.chat.advanceMasteryPath(f.studentId, 'lesson', { action: 'start' }, signal)).path!;
  assert.equal(path.completed, 0);
  assert.equal(path.total, 5);
  assert.equal(path.step?.example, 'A leaf in the sun gets light to make food.');
  assert.deepEqual(path.step?.points, ['Light hits the leaf.', 'The leaf makes food.']);
  assert.equal(path.step?.type, 'written');
  assert.equal(path.step?.kind, 'scenario');
  assert.doesNotMatch(JSON.stringify(path), /PRIVATE|check 5/);
  const submit = async (answer: string, imageDataUrl?: string) => {
    const response = await f.chat.advanceMasteryPath(f.studentId, 'lesson', {
      action: 'answer', answer, imageDataUrl, version: path.version,
    }, signal);
    path = response.path!;
  };
  await submit('Football results?');
  assert.equal(path.completed, 0);
  assert.match(path.turns[0].feedback, /Switch to Ask Sam/);
  await submit('unclear', 'data:image/png;base64,YQ==');
  assert.equal(path.completed, 0);
  assert.equal(path.turns.at(-1)?.outcome, 'unreadable');
  await submit('', 'data:image/png;base64,Yg==');
  assert.deepEqual(photos, [['YQ=='], ['Yg==']]);
  assert.equal(path.completed, 1);
  assert.doesNotMatch(JSON.stringify(path), /Yg==/);
  assert.deepEqual((await f.chat.getMasteryPath(f.studentId, 'lesson')).path, path);
  assert.equal((await f.chat.getMasteryPath('other-student', 'lesson')).path, null);
  const secondStudent = await f.chat.advanceMasteryPath('other-student', 'lesson', { action: 'start' }, signal);
  assert.equal(secondStudent.path?.completed, 0);
  assert.equal(plansGenerated, 1);
  await assert.rejects(f.chat.advanceMasteryPath(f.studentId, 'lesson', {
    action: 'answer', version: 0, answer: 'stale',
  }, signal), /another device/);
  const quick = async (body: Record<string, unknown>) => {
    path = (await f.chat.advanceMasteryPath(f.studentId, 'lesson', { action: 'answer', version: path.version, ...body }, signal)).path!;
  };
  const marked = assessments;
  assert.equal(path.step?.type, 'choice');
  assert.deepEqual([...path.step!.options!].sort(), ['Right option', 'Wrong one', 'Wrong two']);
  assert.equal(path.step?.visual?.type, 'formula');
  assert.doesNotMatch(JSON.stringify(path), /PRIVATE|correct/);
  await assert.rejects(quick({ choice: 9 }), /Pick one/);
  await quick({ choice: path.step!.options!.indexOf('Wrong one') });
  assert.equal(path.completed, 1);
  assert.equal(path.turns.at(-1)?.outcome, 'retry');
  assert.equal(path.turns.at(-1)?.feedback, 'PRIVATE hint two');
  assert.equal(path.turns.at(-1)?.answered, 'Wrong one');
  await quick({ choice: path.step!.options!.indexOf('Right option') });
  assert.equal(path.completed, 2);
  assert.equal(path.turns.at(-1)?.feedback, 'PRIVATE explain two');
  assert.equal(path.step?.type, 'number');
  assert.equal(path.step?.unit, 'N');
  assert.equal(path.step?.visual, undefined, 'a visual whose formula divides by zero is dropped, not shown');
  await quick({ answer: 'twelve' });
  assert.match(path.turns.at(-1)!.feedback, /as a number/);
  await quick({ answer: 'F = 20' });
  assert.equal(path.turns.at(-1)?.feedback, 'PRIVATE hint three');
  await quick({ answer: '12.3 N' });
  assert.equal(path.completed, 3);
  assert.equal(assessments, marked, 'choice and number checks are marked without the model');
  assert.equal(path.final, true);
  assert.equal(path.step?.kind, 'textbook');
  assert.equal(path.step?.type, 'number');
  await quick({ answer: '7' });
  assert.equal(path.completed, 4);
  assert.equal(path.step?.type, 'written');
  assert.equal(path.mastered, false);
  assert.equal(credits, 0);
  await submit('answer');
  assert.equal(path.mastered, true);
  assert.equal(path.completed, path.total);
  assert.equal(path.orchardCredited, true);
  await f.chat.getMasteryPath(f.studentId, 'lesson');
  assert.equal(credits, 1);
  assert(!f.writes.some(({ table }) => table === 'messages' || table === 'conversation_snapshots'));
});

test('older Mastery Paths adopt the bite-size plan only when untouched and only from the shared template', async () => {
  const f = fixture();
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  f.tables.lessons[0].subject = 'Biology';
  f.tables.homework = [];
  const old = (title: string) => ({ title, teach: 'A long older lesson.', question: `${title}?`, rubric: 'r', written: true, example: 'e', kind: 'textbook', source: 'Lesson.pdf' });
  const legacy = { concepts: [old('Old 1'), old('Old 2'), old('Old 3')], final: [old('Old 4'), old('Old 5')] };
  const row = (student: string, position: number) => ({
    student_id: student, lesson_id: 'lesson', version: 0, position, plan: legacy, turns: [], completed_at: null, orchard_at: null,
  });
  f.tables.unit_mastery_paths = [row(f.studentId, 0), row('started-student', 1)];
  const quick = (index: number) => ({
    title: `New ${index}`, teach: 'Short idea.', points: ['One.', 'Two.'], example: 'Tiny.', question: `Quick ${index}?`, sourceIndex: 1,
    kind: index % 2 ? 'scenario' : 'textbook', type: 'choice', options: ['Yes', 'No', 'Maybe'], correct: 0, hint: 'Hint.', explain: 'Why.',
  });
  const fresh = JSON.stringify({
    concepts: [quick(1), quick(2), quick(3)],
    final: [{ title: 'F1', type: 'number', answer: 1, question: 'Final one?', hint: 'h', explain: 'e', kind: 'textbook', sourceIndex: 1 },
      { title: 'F2', type: 'written', written: true, question: 'Final two?', rubric: 'r', kind: 'scenario', sourceIndex: 1 }],
  });
  let generated = 0;
  f.llm.query = async (messages) => {
    assert(Array.isArray(messages));
    assert.match(messages[0].content, /bite-size Mastery Path/);
    generated++;
    return fresh;
  };
  let path = (await f.chat.getMasteryPath(f.studentId, 'lesson')).path!;
  assert.equal(path.step?.title, 'Old 1', 'the older plan is shown until the shared template exists');
  assert.equal(path.step?.type, 'written');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(generated, 1, 'the missing template is prepared once in the background');
  path = (await f.chat.getMasteryPath(f.studentId, 'lesson')).path!;
  assert.equal(path.step?.title, 'New 1');
  assert.equal(path.step?.type, 'choice');
  assert.equal(path.version, 1);
  assert.equal(path.completed, 0);
  assert.equal((await f.chat.getMasteryPath(f.studentId, 'lesson')).path!.version, 1);
  const started = (await f.chat.getMasteryPath('started-student', 'lesson')).path!;
  assert.equal(started.step?.title, 'Old 2', 'a path with progress keeps its original plan');
  assert.equal(generated, 1, 'later visits and other students reuse the same template');
});

test('English Mastery repairs mixed script drafts and untouched snapshots without losing answered paths', async () => {
  const f = fixture();
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  f.tables.lessons[0].subject = 'English';
  f.tables.homework = [];
  const unit = { id: 'lesson', title: 'Plants', subject: 'English', class_name: 'Class 8' };
  const check = (question: string, kind = 'textbook') => ({
    title: 'Word choice', question, kind, sourceIndex: 1, type: 'written', written: true, rubric: 'Explain using the text.',
  });
  let maps = 0;
  let sessions = 0;
  let assessments = 0;
  f.llm.query = async (messages) => {
    assert(Array.isArray(messages));
    const prompt = messages[0].content;
    assert.match(prompt, /OUTPUT LANGUAGE: English only/);
    if (prompt.includes('MAP UNIT CONCEPTS')) {
      return JSON.stringify({ topics: [{ title: maps++ ? 'Vocabulary' : 'പദാവലി', objective: 'Identify a word.', sources: [1] }] });
    }
    if (prompt.includes('BUILD MASTERY SESSIONS')) {
      const attempt = sessions++;
      if (attempt) assert.match(prompt, /FORMAT CORRECTION: Wrong language/);
      return JSON.stringify({ sessions: [{ id: 1,
        basic: { ...check('Which word describes the leaf?'), teach: 'Look for describing words.', points: ['Find a noun.', 'Look nearby.'],
          example: 'A bright leaf.', visual: { type: 'explore', layout: 'grid', title: 'Words',
            items: [{ label: 'Leaf', detail: attempt === 0 ? 'இலை' : 'A noun' }, { label: 'Bright', detail: 'An adjective' }] } },
        application: { ...check('How might you describe a tree?'), type: 'choice', hint: 'Think about colour.',
          explain: 'Green describes the tree.', options: ['Green', 'Tree', attempt === 1 ? 'மரம்' : 'Forest'], correct: 0 },
        reasoning: check('Why choose that word?'), recovery: check('Which word is a noun?'),
      }] });
    }
    assert.match(prompt, /BUILD MASTERY ASSESSMENTS/);
    return JSON.stringify({ final: [check('Describe a plant.'), check('Describe your garden.')],
      review: [check('Find a noun.'), check('Write a phrase.'), check(assessments++ ? 'Explain the phrase.' : 'പദം ഏത്?')] });
  };
  const plan = await prepareMasteryTemplate(f.db, f.llm, unit, true);
  assert.deepEqual([maps, sessions, assessments], [2, 3, 2]);
  assert.doesNotMatch(JSON.stringify(plan), /[\p{Script=Malayalam}\p{Script=Tamil}]/u);
  const mixed: MasteryPlan = { ...plan, concepts: [{ ...plan.concepts[0], teach: 'சொற்கள்' }] };
  const old = { lesson_id: unit.id, version: 0, position: 0, plan: mixed, turns: [], completed_at: null, orchard_at: null };
  f.tables.unit_mastery_paths = [
    { ...old, student_id: f.studentId },
    { ...old, student_id: 'started', version: 1, turns: [{ outcome: 'retry', step: 0 }] },
  ];
  const signal = new AbortController().signal;
  await assert.rejects(f.chat.advanceMasteryPath(f.studentId, unit.id, { action: 'answer', version: 0, answer: 'Old answer' }, signal, true), /path changed/);
  const fresh = await f.chat.getMasteryPath(f.studentId, unit.id, true);
  assert.equal(fresh.path?.step?.teach, 'Look for describing words.');
  assert.equal(fresh.path?.version, 1);
  assert.equal((await f.chat.getMasteryPath('started', unit.id, true)).path?.turns.length, 1);
  assert.equal(f.tables.unit_mastery_paths[1].plan, mixed);
  assert.deepEqual([maps, sessions, assessments], [2, 3, 2], 'reopening the corrected copy needs no model calls');
});

test('theory subjects use textbook-only checks and refresh only untouched scenario copies', async () => {
  const f = fixture();
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  f.tables.lessons[0].subject = 'Geography';
  f.tables.homework = [];
  const unit = { id: 'lesson', title: 'Plants', subject: 'Geography', class_name: 'Class 8' };
  const check = (title: string, kind = 'textbook') => ({
    title, question: `${title}?`, sourceIndex: 1, kind, type: 'choice', options: ['Delta', 'Source', 'Basin'], correct: 0,
    hint: 'Think of the river mouth.', explain: 'The river deposits silt there.',
  });
  let sessions = 0;
  f.llm.query = async (messages, options) => {
    assert(Array.isArray(messages));
    const prompt = messages[0].content;
    if (prompt.includes('MAP UNIT CONCEPTS')) return JSON.stringify({ topics: [{ title: 'River landforms', objective: 'Name river landforms.', sources: [1] }] });
    if (prompt.includes('BUILD MASTERY SESSIONS')) {
      assert.deepEqual(options?.jsonSchema, masterySessionSchema(true));
      assert.match(prompt, /understanding the textbook content.*not an invented scenario/);
      if (sessions++) assert.match(prompt, /FORMAT CORRECTION: application\.kind must be "textbook"/);
      return JSON.stringify({ sessions: [{ id: 1, basic: { ...check('Basic'), teach: 'Rivers shape land.', points: ['Rivers erode.', 'Rivers deposit.'],
        example: 'A delta forms at the mouth.' }, application: check('Why deltas form', sessions === 1 ? 'scenario' : 'textbook'),
        reasoning: { ...check('Reason'), type: 'written', written: true, rubric: 'Deposition at the mouth.' }, recovery: check('Easier') }] });
    }
    assert.match(prompt, /both textbook-based/);
    assert.deepEqual(options?.jsonSchema, masteryAssessmentSchema(true));
    return JSON.stringify({ final: [check('Final one'), check('Final two')].map((step) => ({ ...step, type: 'written', written: true, rubric: 'r' })),
      review: [check('Later one'), check('Later two'), { ...check('Later three'), type: 'written', written: true, rubric: 'r' }] });
  };
  const plan = await prepareMasteryTemplate(f.db, f.llm, unit, true);
  assert.equal(sessions, 2);
  assert(allMasteryContent(plan).every((step) => step.kind === 'textbook'));
  const old: MasteryPlan = { ...plan, practice: [{ ...plan.practice![0], application: { ...plan.practice![0].application, kind: 'scenario', question: 'Old scenario?' } }] };
  const row = { lesson_id: unit.id, version: 0, position: 0, plan: old, turns: [], completed_at: null, orchard_at: null };
  f.tables.unit_mastery_paths = [{ ...row, student_id: f.studentId }, { ...row, student_id: 'started', position: 1, turns: [{ outcome: 'pass', step: 0 }] }];
  assert.equal((await f.chat.getMasteryPath(f.studentId, unit.id, true)).path?.version, 1);
  assert(allMasteryContent(f.tables.unit_mastery_paths[0].plan as MasteryPlan).every((step) => step.kind === 'textbook'));
  assert.equal(f.tables.unit_mastery_paths[1].plan, old, 'a path with answers keeps its plan');
  assert.equal(sessions, 2, 'refreshing the untouched copy reuses the template');
});

test('language templates reuse clean original revisions and isolate corrections from bad insert-only entries', async () => {
  const f = fixture();
  const unit = { id: 'lesson', title: 'Plants', subject: 'English', class_name: 'Class 8' };
  const check = (i: number) => ({
    title: 'Word choice', teach: 'Pick an adjective.', example: 'A green leaf.', points: ['Look.', 'Compare.'],
    question: `What describes plant ${i}?`, type: 'written', written: true, rubric: 'Use the text.', sourceIndex: 1, kind: 'textbook',
  });
  const clean = { concepts: [check(1), check(2), check(3)], final: [check(5), check(6)] };
  const mixed = { ...clean, final: [check(5), { ...check(6), question: 'விளக்கம் என்ன?' }] };
  await cachedMasteryTemplate(f.db, unit);
  const keys = f.filters.filter(({ table, key }) => table === 'unit_mastery_templates' && key === 'revision');
  assert.equal(keys.length, 3);
  const entry = { lesson_id: unit.id, revision: keys[2].value, plan: clean };
  f.tables.unit_mastery_templates = [entry];
  assert.equal(await cachedMasteryTemplate(f.db, unit), clean);
  entry.plan = { ...clean, concepts: [clean.concepts[0], { ...clean.concepts[1], kind: 'scenario' }, clean.concepts[2]] };
  assert.equal(await cachedMasteryTemplate(f.db, unit), undefined, 'older scenario templates are not reused for language subjects');
  entry.plan = mixed;
  assert.equal(await cachedMasteryTemplate(f.db, unit), undefined);
  let calls = 0;
  f.llm.query = async () => JSON.stringify(calls++ ? clean : mixed);
  const corrected = await prepareMasteryTemplate(f.db, f.llm, unit);
  assert.equal(calls, 2);
  assert.equal(entry.plan, mixed);
  assert.equal(f.tables.unit_mastery_templates.length, 2);
  assert.equal(await cachedMasteryTemplate(f.db, unit), corrected);
});

test('Mastery Path repairs missing final answers once and caches only a fully markable plan', async () => {
  for (const repairSucceeds of [true, false]) {
    const f = fixture();
    f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
    f.tables.homework = [];
    const concept = (index: number) => ({
      title: `Concept ${index}`, teach: 'Count equal parts.', points: ['Parts have equal size.', 'Count the selected parts.'],
      example: 'Two halves make one whole.', type: 'number', answer: index, hint: 'Count carefully.', explain: 'Each equal part counts once.',
      question: `Count the parts in example ${index}.`, kind: index === 1 ? 'scenario' : 'textbook', sourceIndex: 1,
    });
    const final = [4, 5].map((answer) => ({
      title: `Final ${answer}`, type: 'number', answer, tolerance: 0, hint: 'Count the equal parts.', explain: 'The equal parts add up.',
      question: `How many parts in final example ${answer}?`, kind: answer === 4 ? 'textbook' : 'scenario', sourceIndex: 1,
    }));
    const valid = { concepts: [1, 2, 3].map(concept), final };
    const rejected = JSON.stringify({ ...valid, final: final.map(({ answer, ...step }) => step) });
    let generated = 0;
    f.llm.query = async (messages, options) => {
      assert(Array.isArray(messages));
      assert.deepEqual(options?.jsonSchema, masteryBiteSizeSchema(false));
      generated++;
      if (generated === 1) return rejected;
      assert.equal(generated, 2, 'generation is capped at one corrective retry');
      assert.match(messages[0].content, /FORMAT CORRECTION:.*final\[0\]\.answer must be a finite JSON number/);
      assert.equal(messages.find((message) => message.role === 'assistant')?.content, rejected);
      return repairSucceeds ? JSON.stringify(valid) : rejected;
    };
    const start = () => f.chat.advanceMasteryPath(f.studentId, 'lesson', { action: 'start' }, new AbortController().signal);
    if (repairSucceeds) {
      const { path } = await start();
      assert.equal(path?.completed, 0);
      assert.equal(f.tables.unit_mastery_templates.length, 1);
      assert.equal(f.tables.unit_mastery_paths.length, 1);
      const cached = f.tables.unit_mastery_templates[0].plan as { final: Array<{ answer: number }> };
      assert.deepEqual(cached.final.map(({ answer }) => answer), [4, 5]);
      await start();
      assert.equal(generated, 2, 'later visits reuse the repaired template');
    } else {
      await assert.rejects(start(), /final\[0\]\.answer must be a finite JSON number/);
      assert.equal(f.tables.unit_mastery_templates?.length || 0, 0);
      assert.equal(f.tables.unit_mastery_paths?.length || 0, 0);
    }
    assert.equal(generated, 2);
  }
});

test('Mastery Path rejects Units with no class visibility or teacher in the student school', async () => {
  const f = fixture();
  await assert.rejects(f.chat.getMasteryPath(f.studentId, 'lesson'), /not available for your class/);
  const prepare = () => f.chat.advanceMasteryPath(f.studentId, 'lesson', { action: 'prepare' }, new AbortController().signal, true);
  await assert.rejects(prepare(), /not available for your class/);
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  f.tables.lesson_class_visibility = [];
  await assert.rejects(f.chat.getMasteryPath(f.studentId, 'lesson'), /not available for your class/);
  assert.equal(f.prompts.length, 0);
});

test('preloading shares one adaptive template job without starting student progress', async () => {
  const f = fixture();
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  f.tables.homework = [];
  const started = deferred();
  const release = deferred();
  const check = (title: string, kind = 'textbook') => ({
    title, question: `${title}?`, sourceIndex: 1, kind, type: 'number', answer: 1, hint: 'Think.', explain: 'That fits.',
  });
  let maps = 0;
  f.llm.query = async (messages) => {
    assert(Array.isArray(messages));
    const prompt = messages[0].content;
    if (prompt.includes('MAP UNIT CONCEPTS')) {
      maps++;
      started.resolve();
      await release.promise;
      return JSON.stringify({ topics: [{ title: 'Leaves', objective: 'Explain what leaves do.', sources: [1] }] });
    }
    if (prompt.includes('BUILD MASTERY SESSIONS')) {
      return JSON.stringify({ sessions: [{ id: 1, basic: { ...check('Basic'), teach: 'Leaves capture light.',
        points: ['Light reaches the leaf.', 'The leaf makes food.'], example: 'A plant grows by the window.' },
        application: check('Apply', 'scenario'), reasoning: check('Reason'), recovery: check('Try again') }] });
    }
    assert.match(prompt, /BUILD MASTERY ASSESSMENTS/);
    return JSON.stringify({ final: [check('Mixed one'), check('Mixed two', 'scenario')],
      review: [check('Later one'), check('Later two', 'scenario'), check('Later three')] });
  };
  const start = () => f.chat.advanceMasteryPath(f.studentId, 'lesson', { action: 'start' }, new AbortController().signal, true);
  const prepare = () => f.chat.advanceMasteryPath(f.studentId, 'lesson', { action: 'prepare' }, new AbortController().signal, true);
  assert.deepEqual(await prepare(), { success: true, path: null });
  await started.promise;
  try {
    await prepare();
    assert.deepEqual(await start(), { success: true, path: null, preparing: true });
    assert.equal(f.tables.unit_mastery_paths?.length ?? 0, 0);
  } finally {
    release.resolve();
  }
  for (let attempt = 0; !f.tables.unit_mastery_templates?.length && attempt < 30; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(f.tables.unit_mastery_templates.length, 1);
  assert.equal(f.tables.unit_mastery_paths?.length ?? 0, 0);
  await prepare();
  const response = await start();
  assert.equal(response.path?.session?.phase, 'concept');
  assert.equal(response.path?.total, 8);
  assert.equal(maps, 1);
  assert.equal(f.tables.unit_mastery_templates.length, 1);
});

test('shared preparation runs two Units at a time, prioritizes an opened Unit, and releases failed slots', async () => {
  const f = fixture();
  const ids = ['active-a', 'active-b', 'background', 'opened'];
  const gates = new Map(ids.map((id) => [id, deferred()]));
  const started: string[] = [];
  const waitForStarts = async (count: number) => {
    for (let attempt = 0; started.length < count && attempt < 100; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  f.tables.lesson_chunks = ids.map((id) => ({ id, lesson_id: id, document_id: id, chunk_text: 'Leaves capture sunlight.' }));
  f.tables.lesson_documents = ids.map((id) => ({ id, lesson_id: id, file_name: `${id}.pdf` }));
  const check = (title: string, kind = 'textbook') => ({
    title, question: `${title}?`, sourceIndex: 1, kind, type: 'number', answer: 1, hint: 'Think.', explain: 'That fits.',
  });
  f.llm.query = async (messages) => {
    assert(Array.isArray(messages));
    const prompt = messages[0].content;
    const input = JSON.parse(messages[1].content);
    if (prompt.includes('MAP UNIT CONCEPTS')) {
      started.push(input.unit);
      await gates.get(input.unit)!.promise;
      if (input.unit === 'active-a') throw new Error('simulated preparation failure');
      return JSON.stringify({ topics: [{ title: 'Leaves', objective: 'Explain leaves.', sources: [1] }] });
    }
    if (prompt.includes('BUILD MASTERY SESSIONS')) {
      return JSON.stringify({ sessions: [{ id: 1, basic: { ...check('Basic'), teach: 'Leaves capture light.',
        points: ['Light reaches the leaf.', 'The leaf makes food.'], example: 'A plant grows by the window.' },
        application: check('Apply', 'scenario'), reasoning: check('Reason'), recovery: check('Try again') }] });
    }
    return JSON.stringify({ final: [check('Mixed one'), check('Mixed two', 'scenario')],
      review: [check('Later one'), check('Later two', 'scenario'), check('Later three')] });
  };
  const unit = (id: string) => ({ id, title: id, subject: 'Science', class_name: 'Class 8' });
  const jobs = ids.map((id) => prepareMasteryTemplate(f.db, f.llm, unit(id), true));
  const settled = Promise.allSettled(jobs);
  try {
    await waitForStarts(2);
    assert.deepEqual(started, ['active-a', 'active-b'], 'a long first Unit must not block every other Unit');
    prioritizeMasteryTemplate('opened');
    const shared = prepareMasteryTemplate(f.db, f.llm, unit('opened'), true, true);
    gates.get('active-a')!.resolve();
    await assert.rejects(jobs[0], /simulated preparation failure/);
    await waitForStarts(3);
    assert.deepEqual(started, ['active-a', 'active-b', 'opened'], 'opening a queued Unit moves it ahead of login warming');
    gates.get('opened')!.resolve();
    await shared;
    await waitForStarts(4);
    assert.deepEqual(started, ['active-a', 'active-b', 'opened', 'background']);
  } finally {
    gates.forEach((gate) => gate.resolve());
    await settled;
  }
  assert.equal(f.tables.unit_mastery_templates.length, 3, 'a failed draft is not cached and a shared job is not duplicated');
});

test('adaptive Mastery resumes guided practice and awards credit only after the timed review', async () => {
  const f = fixture();
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  f.tables.homework = [];
  const check = (title: string, answer: number) => ({
    title, question: `${title}?`, teach: '', rubric: 'private', type: 'number', answer, tolerance: 0,
    hint: 'Think about the rule.', explain: 'That fits the rule.',
  });
  f.tables.unit_mastery_paths = [{
    student_id: f.studentId, lesson_id: 'lesson', version: 0, position: 0, turns: [], completed_at: null, orchard_at: null,
    plan: { schema: 3, concepts: [check('Basic', 1)], practice: [{
      application: check('Application', 2), reasoning: check('Reasoning', 3), recovery: check('Guided practice', 8),
    }], final: [check('Mixed textbook', 4), check('Mixed scenario', 5)], review: [
      check('Recall later', 6), check('Apply later', 7), check('Reason later', 9),
    ] },
  }];
  f.llm.query = async () => { throw new Error('Prepared numeric checks should not call the model'); };
  let credits = 0;
  f.orchard.creditUnitMastery = async () => { credits++; return true; };
  await assert.rejects(f.chat.getMasteryPath(f.studentId, 'lesson'), /update your app/);
  const read = async () => (await f.chat.getMasteryPath(f.studentId, 'lesson', true)).path!;
  const submit = async (version: number, answer: string) =>
    (await f.chat.advanceMasteryPath(f.studentId, 'lesson', { action: 'answer', version, answer }, new AbortController().signal, true)).path!;
  let path = await submit(0, '10');
  assert.equal(path.completed, 0);
  assert.equal(path.session?.recovery, true);
  assert.equal((await read()).step?.question, 'Guided practice?');
  assert.doesNotMatch(JSON.stringify(path), /private|Recall later|Mixed textbook/);
  await assert.rejects(submit(0, '8'), /another device/);
  path = await submit(path.version, '8');
  assert.equal(path.completed, 0, 'guided practice does not replace independent evidence');
  assert.equal(path.step?.question, 'Basic?');
  path = await submit(path.version, '10');
  assert.equal(path.session?.recovery, false, 'the same support item is not inserted repeatedly');
  for (const answer of ['1', '2', '3', '4', '5']) path = await submit(path.version, answer);
  assert.equal(path.session?.waiting, true);
  assert.equal(path.step, null);
  assert.equal(path.mastered, false);
  assert.equal(credits, 0);
  const unlock = Date.parse(path.session!.reviewAt!);
  assert(unlock > Date.now() + 23 * 60 * 60 * 1000);
  await assert.rejects(submit(path.version, '6'), /not ready/);
  const row = f.tables.unit_mastery_paths[0];
  const plan = row.plan as { progress: { reviewAt: string } };
  plan.progress.reviewAt = new Date(Date.now() - 1).toISOString();
  path = await read();
  assert.equal(path.step?.question, 'Recall later?');
  for (const answer of ['6', '7']) path = await submit(path.version, answer);
  assert.equal(credits, 0);
  path = await submit(path.version, '9');
  assert.equal(path.mastered, true);
  assert.equal(path.orchardCredited, true);
  assert.equal(credits, 1);
});

function questionBankFixture(options: Parameters<typeof fixture>[0] = {}, locked = false) {
  const f = fixture(options);
  const bankId = randomUUID();
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  if (!locked) f.tables.homework = [];
  const check = (title: string, teach: string, answer: number) => ({
    title, teach, question: `${title}?`, rubric: 'private', type: 'number', answer, tolerance: 0, hint: 'Think.', explain: 'Because.',
  });
  f.tables.unit_mastery_paths = [{
    student_id: f.studentId, lesson_id: 'lesson', version: 0, position: 0, turns: [], completed_at: null, orchard_at: null,
    plan: { schema: 3, concepts: [check('Sunlight', 'Leaves use sunlight to make food.', 1), check('Roots', 'Roots absorb water.', 2), check('Stomata', 'Stomata let air in.', 3)],
      practice: ['a', 'b', 'c'].map((tag) => ({ application: check(`Apply ${tag}`, '', 2), reasoning: check(`Reason ${tag}`, '', 3), recovery: check(`Recover ${tag}`, '', 8) })),
      final: [check('Mixed', '', 4)], review: [check('Later', '', 5)] },
  }];
  f.tables.curriculum_question_banks = [{
    id: bankId, curriculum_school_id: f.studentId, curriculum_syllabus: null, class_name: 'Class 8', subject: 'Science',
    file_name: 'bank.pdf', status: 'completed', question_count: 3, created_at: '2026-01-01T00:00:00Z',
  }];
  f.tables.curriculum_question_bank_items = [
    { id: 'q1', bank_id: bankId, item_index: 1, question: 'Why do plants need sunlight to make food?', answer: null, marks: 2 },
    { id: 'q2', bank_id: bankId, item_index: 2, question: 'What do roots absorb from the soil?', answer: null, marks: 1 },
    { id: 'q3', bank_id: bankId, item_index: 3, question: 'Name the capital of France.', answer: null, marks: 1 },
  ];
  f.tables.unit_question_bank_plans = [];
  f.tables.unit_question_bank_stories = [];
  const base = f.llm.query;
  f.llm.query = async (input, opts) => {
    const messages = input as Array<{ role: string; content: string }>;
    const system = messages[0].content;
    const data = system.includes('QUESTION BANK') || system.includes('QUESTION STORY') ? JSON.parse(messages[1].content) : null;
    if (system.includes('QUESTION BANK PLACEMENT')) {
      return JSON.stringify({ assignments: data.questions.map(({ id, text }: { id: number; text: string }) => ({ id, concept: /sunlight/i.test(text) ? 1 : /roots/i.test(text) ? 2 : 0 })) });
    }
    if (system.includes('QUESTION BANK COACHING')) {
      return JSON.stringify({ items: data.questions.map(({ id, text }: { id: number; text: string }) => ({
        id, answerable: true, answer: `Answer: ${text}`, steps: ['First step.', 'Second step.'], remember: 'Easy hook.', keywords: ['key'],
      })) });
    }
    if (system.includes('QUESTION STORY')) {
      return JSON.stringify({ title: 'A leaf story', paragraphs: ['One.', 'Two.', 'Three.'], takeaway: 'Leaves make food from sunlight.' });
    }
    return base(input, opts);
  };
  type BankPath = {
    questionBank?: QuestionBankView; session?: { teach?: boolean };
    step?: { question?: string; diagrams?: Array<{ description: string; imageDataUrl: string }> };
  } | null;
  const read = async () => (await f.chat.getMasteryPath(f.studentId, 'lesson', true)).path as unknown as BankPath;
  return { f, read, bankId, story: (itemId: unknown) => f.chat.masteryStory(f.studentId, 'lesson', itemId, new AbortController().signal) };
}

test('question-bank exam questions appear under the concept being learned and stay out of every other step', async () => {
  const { f, read, story } = questionBankFixture();
  const first = await read();
  assert.equal(first?.session?.teach, true);
  assert.deepEqual([first?.questionBank?.status, first?.questionBank?.items], ['preparing', []]);
  await questionBankIdle();
  const ready = await read();
  assert.equal(ready?.questionBank?.status, 'ready');
  assert.equal(ready?.questionBank?.concept, 'Sunlight');
  assert.deepEqual(ready?.questionBank?.items.map((entry) => entry.id), ['q1']);
  assert.doesNotMatch(JSON.stringify(ready), /private/);
  assert.equal(f.tables.unit_question_bank_plans.length, 1);
  const prompts = f.prompts.length;
  await read();
  assert.equal(f.prompts.length, prompts, 'a ready overlay is served without another model call');

  const told = await story('q1');
  assert.deepEqual([told.success, told.story.itemId, told.story.title], [true, 'q1', 'A leaf story']);
  await assert.rejects(story('q2'), /not available in your Mastery Path/, 'questions of a concept not reached yet are not reachable');
  await assert.rejects(story('q3'), /not available/);
  await assert.rejects(story('not-a-real-id'), /not available/);
  await assert.rejects(story({ $ne: 'x' }), /Choose an exam question/);
  await assert.rejects(story('../etc'), /Choose an exam question/);
});

test('only owner-approved diagrams linked to the active concept or visible bank question reach its student', async (t) => {
  const { f, read } = questionBankFixture();
  const directory = path.join(process.cwd(), 'local-data', 'curriculum-diagrams');
  fs.mkdirSync(directory, { recursive: true });
  const urls = [randomUUID(), randomUUID(), randomUUID()].map((id) => `/curriculum-diagrams/${id}.png`);
  const files = urls.map((url) => path.join(directory, `${url.split('/').at(-1)!.replace(/\.png$/, '')}.png`));
  files.forEach((file) => fs.writeFileSync(file, Buffer.from('test-image')));
  t.after(() => files.forEach((file) => { try { fs.unlinkSync(file); } catch { /* test cleanup */ } }));
  f.tables.curriculum_diagrams.push(
    { id: 'unit-approved', lesson_id: 'lesson', status: 'approved', concept_title: 'Sunlight', bank_item_id: null, page_number: 2, description: 'Leaf diagram', file_url: urls[0] },
    { id: 'question-approved', lesson_id: 'lesson', status: 'approved', concept_title: null, bank_item_id: 'q1', page_number: 5, description: 'Question figure', file_url: urls[1] },
    { id: 'other-question', lesson_id: 'lesson', status: 'approved', concept_title: null, bank_item_id: 'q2', page_number: 6, description: 'Different figure', file_url: urls[2] },
    { id: 'pending-question', lesson_id: 'lesson', status: 'pending', concept_title: null, bank_item_id: 'q1', page_number: 7, description: 'Unreviewed figure', file_url: urls[2] },
  );

  const first = await read();
  assert.equal(first?.step?.diagrams?.[0]?.description, 'Leaf diagram');
  await questionBankIdle();
  const ready = await read();
  const visible = ready?.questionBank?.items.find((item) => item.id === 'q1');
  assert.equal(visible?.diagrams?.length, 1);
  assert.equal(visible?.diagrams?.[0]?.description, 'Question figure');
  assert.doesNotMatch(JSON.stringify(ready), /Different figure|Unreviewed figure/);
});

test('mastery diagrams are withheld when homework is locked or its status is unavailable', async (t) => {
  const id = randomUUID();
  const file = path.join(process.cwd(), 'local-data', 'curriculum-diagrams', `${id}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from('test-image'));
  t.after(() => fs.unlinkSync(file));
  for (const status of ['clear', 'locked', 'error'] as const) {
    const { f, read } = questionBankFixture(status === 'error' ? { failSourceResult: 'homework' } : {}, status === 'locked');
    f.tables.curriculum_diagrams.push({
      id: 'unit-approved', lesson_id: 'lesson', status: 'approved', concept_title: 'Sunlight', bank_item_id: null,
      page_number: 2, description: 'Leaf diagram', file_url: `/curriculum-diagrams/${id}.png`,
    });
    const result = await read();
    assert.equal(result?.step?.diagrams?.length || 0, status === 'clear' ? 1 : 0, status);
  }
});

test('the combined Mastery Path diagram images stay within the response byte budget', async (t) => {
  const { f, read } = questionBankFixture();
  const directory = path.join(process.cwd(), 'local-data', 'curriculum-diagrams');
  fs.mkdirSync(directory, { recursive: true });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const files = ids.map((id) => path.join(directory, `${id}.png`));
  files.forEach((file) => fs.writeFileSync(file, Buffer.alloc(600_000, 1)));
  t.after(() => files.forEach((file) => { try { fs.unlinkSync(file); } catch { /* test cleanup */ } }));
  f.tables.curriculum_diagrams.push(
    { id: 'unit-one', lesson_id: 'lesson', status: 'approved', concept_title: 'Sunlight', bank_item_id: null, page_number: 2, description: 'First', file_url: `/curriculum-diagrams/${ids[0]}.png` },
    { id: 'unit-two', lesson_id: 'lesson', status: 'approved', concept_title: 'Sunlight', bank_item_id: null, page_number: 3, description: 'Second', file_url: `/curriculum-diagrams/${ids[1]}.png` },
    { id: 'bank-one', lesson_id: 'lesson', status: 'approved', concept_title: null, bank_item_id: 'q1', page_number: 4, description: 'Third', file_url: `/curriculum-diagrams/${ids[2]}.png` },
  );

  await read();
  await questionBankIdle();
  const pathView = await read();
  const diagrams = [
    ...(pathView?.step?.diagrams || []),
    ...(pathView?.questionBank?.items.flatMap((item) => item.diagrams || []) || []),
  ];
  const imageBytes = diagrams.reduce((total, diagram) =>
    total + Buffer.byteLength(diagram.imageDataUrl.split(',')[1] || '', 'base64'), 0);
  assert.equal(pathView?.step?.diagrams?.length, 2);
  assert.equal(imageBytes, 1_200_000);
  assert.ok(imageBytes <= 1_500_000);
});

test('paths without a bank, with a bank for another subject, or for a client that cannot show it are unchanged', async () => {
  const { f, read, bankId } = questionBankFixture();
  f.tables.curriculum_question_banks = [];
  assert.equal('questionBank' in (await read())!, false);
  f.tables.curriculum_question_banks = [{ id: bankId, curriculum_school_id: f.studentId, class_name: 'Class 8', subject: 'History', status: 'completed', created_at: '2026-01-01T00:00:00Z' }];
  assert.equal('questionBank' in (await read())!, false);
  f.tables.curriculum_question_banks = [{ id: bankId, curriculum_school_id: f.studentId, class_name: 'Class 8', subject: 'Science', status: 'processing', created_at: '2026-01-01T00:00:00Z' }];
  assert.equal('questionBank' in (await read())!, false, 'a bank that has not finished processing is ignored');
  await assert.rejects(f.chat.getMasteryPath(f.studentId, 'lesson', false), /update your app/);
});

test('the circle example is withheld when homework is locked or its status cannot be checked', async () => {
  for (const status of ['clear', 'locked', 'error'] as const) {
    const { f } = questionBankFixture(status === 'error' ? { failSourceResult: 'homework' } : {}, status === 'locked');
    f.tables.lessons[0].subject = 'Mathematics';
    f.tables.curriculum_question_banks = [];
    const plan = f.tables.unit_mastery_paths[0].plan as MasteryPlan;
    plan.concepts[0].teach = 'The central angle is twice the angle at the circumference on the same arc.';
    const path = (await f.chat.getMasteryPath(f.studentId, 'lesson', true)).path;
    assert.equal(!!path?.step?.circleAngle, status === 'clear', status);
    assert.equal(f.tables.unit_mastery_paths[0].version, 0, 'progress is unchanged');
  }
});

test('locked homework withholds the exam questions and their stories, including when the review itself fails', async () => {
  for (const options of [{ unsafeReply: true }, { invalidReview: true }]) {
    const { read, story } = questionBankFixture(options, true);
    await read();
    await questionBankIdle();
    const held = await read();
    assert.deepEqual([held?.questionBank?.status, held?.questionBank?.items], ['withheld', []], JSON.stringify(options));
    assert.match(held?.questionBank?.message ?? '', /holding these exam questions back/);
    assert.doesNotMatch(JSON.stringify(held), /Why do plants need sunlight/);
    await assert.rejects(story('q1'), /holding these exam questions back/);
  }
});

test('an unlocked student with open homework that does not match sees the exam questions', async () => {
  const { f, read } = questionBankFixture({}, true);
  f.tables.homework = [{ id: randomUUID(), subject: 'Science', title: 'Another sheet', note: 'Draw a leaf' }];
  f.llm.query = ((base) => async (input, opts) => (input as Array<{ content: string }>)[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW')
    ? JSON.stringify({ homeworkIndex: null, safe: true }) : base(input, opts))(f.llm.query);
  await read();
  await questionBankIdle();
  assert.equal((await read())?.questionBank?.status, 'ready');
});

function curriculumFixture(f: ReturnType<typeof fixture>) {
  f.tables.teachers = [{ id: f.studentId, school_id: f.studentId }];
  const flashcards: FlashcardsService = Object.create(FlashcardsService.prototype);
  const quiz: QuizRushService = Object.create(QuizRushService.prototype);
  flashcards.generateForLesson = async () => ({ success: true });
  quiz.generateForLesson = async () => ({ success: true });
  return new CurriculumService(f.db, f.embeddings, flashcards, quiz, f.llm, f.materials);
}

test('owner text upload becomes available to Home and Unit Sam without a teacher', async (t) => {
  const f = fixture();
  const curriculum = curriculumFixture(f);
  f.tables.teachers = [];
  f.tables.schools[0].syllabus = 'CBSE';
  f.tables.lessons = [];
  f.tables.lesson_class_visibility = [];
  f.tables.lesson_chunks = [];
  f.tables.lesson_documents = [];
  f.tables.homework = [];
  f.auth.listClassTeachers = async () => [];
  const { id } = await curriculum.createOwnerUnit(curriculum.ownerTarget('', 'CBSE'), {
    className: 'Class 8', subject: 'Science', title: 'Leaves', fileName: 'unit.txt',
    text: 'Leaves use sunlight to make food.',
  });
  const document = f.tables.lesson_documents[0];
  t.after(() => fs.unlinkSync(path.join(process.cwd(), 'local-data', String(document.file_url).replace(/^\//, ''))));
  assert.equal(document.teacher_id, null);
  assert.equal(f.tables.lesson_chunks[0].teacher_id, null);
  const home = await f.chat.handleQuickMessage(f.studentId, 'Explain how leaves use sunlight');
  assert.match(home.reply, /Leaves use sunlight/);
  const unit = await f.chat.handleMessage(f.studentId, 'Explain how leaves use sunlight', { lessonId: id });
  assert.match(unit.reply, /Leaves use sunlight/);
  f.tables.school_curriculum_hidden_units = [{ school_id: f.studentId, lesson_id: id }];
  await assert.rejects(f.chat.handleMessage(f.studentId, 'Explain sunlight', { lessonId: id }), /not available/);
  assert.equal((await f.chat['loadQuickClassContext'](f.studentId, 'Class 8')).chunks.length, 0);
});

test('only reviewed or unlocked homework can reach a streaming client', async () => {
  for (const locked of [false, true]) {
    const f = fixture({ unsafeReply: locked });
    if (!locked) f.tables.homework = [];
    const query = f.llm.query.bind(f.llm);
    const deltas: string[] = [];
    f.llm.query = async (messages, opts) => {
      const reply = await query(messages, opts);
      if (opts?.onDelta) await opts.onDelta(reply);
      return reply;
    };
    const response = await f.chat.handleMessage(f.studentId, 'Explain sunlight', {
      lessonId: 'lesson', onDelta: async (text) => { deltas.push(text); },
    });
    if (locked) {
      assert.deepEqual(deltas, []);
      assert(f.requestOptions.every((opts) => !opts?.onDelta));
      assert.doesNotMatch(response.reply, /180|half a turn/);
    } else {
      assert.equal(deltas.length, 1);
      assert.equal(f.prompts.length, 1);
    }
  }
  const f = fixture({ invalidReview: true });
  const deltas: string[] = [];
  await assert.rejects(f.chat.handleMessage(f.studentId, 'Explain sunlight', {
    lessonId: 'lesson', onDelta: async (text) => { deltas.push(text); },
  }), /verify a safe homework hint/);
  assert.deepEqual(deltas, []);
  assert(!f.chat['getCacheHistory'](f.studentId, `conv-${f.studentId}`).some((turn) => turn.role === 'assistant'));
});

test('HTTP chat streams before completion, preserves final metadata, and cancels on disconnect', async () => {
  for (const stop of [false, true]) {
    const f = fixture();
    f.tables.homework = [];
    f.feed.logStudentActivity = () => null;
    f.db.verifyJwt = async (token) => token === 'Bearer fixture-token' ? { role: 'student', sub: f.studentId } : null;
    const finished = deferred();
    let modelSignal: AbortSignal | undefined;
    f.llm.query = async (_messages, opts) => {
      modelSignal = opts?.signal;
      await opts?.onDelta?.('Leaves use ');
      await finished.promise;
      opts?.signal?.throwIfAborted();
      await opts?.onDelta?.('sunlight.');
      return 'Leaves use sunlight.';
    };
    @Module({
      controllers: [ChatController],
      providers: [
        { provide: ChatService, useValue: f.chat },
        { provide: LocalFeedService, useValue: f.feed },
        { provide: SupabaseService, useValue: f.db },
        { provide: ExamControlService, useValue: { assertTutorAccess: async () => {} } },
        AuthGuard,
      ],
    })
    class StreamTestModule {}
    const app = await NestFactory.create(StreamTestModule, { logger: false, abortOnError: false });
    app.useGlobalInterceptors(new RequestPerformanceInterceptor());
    const oldLogging = process.env.PERFORMANCE_LOGGING;
    const oldInfo = console.info;
    const logs: string[] = [];
    process.env.PERFORMANCE_LOGGING = 'true';
    console.info = (message) => { logs.push(String(message)); };
    const abort = new AbortController();
    try {
      await app.listen(0, '127.0.0.1');
      const url = await app.getUrl();
      const forbidden = await fetch(`${url}/chat/stream`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token' },
        body: JSON.stringify({ studentId: 'another-student', message: 'Hi' }),
      });
      assert.equal(forbidden.status, 403);
      assert(!forbidden.headers.get('content-type')?.includes('ndjson'));
      const response = await fetch(`${url}/chat/stream`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token' }, signal: abort.signal,
        body: JSON.stringify({ studentId: f.studentId, message: 'Explain sunlight',
          lessonId: 'lesson', conversationId: f.conversationId }),
      });
      assert.match(response.headers.get('content-type')!, /application\/x-ndjson/);
      const reader = response.body!.getReader();
      const first = new TextDecoder().decode((await reader.read()).value);
      assert.match(first, /"type":"delta"/);
      assert.doesNotMatch(first, /"type":"done"/);
      assert.equal(f.snapshots.length, 0);
      if (stop) {
        abort.abort();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(modelSignal?.aborted, true);
        finished.resolve();
        assert(!f.chat['getCacheHistory'](f.studentId, f.conversationId).some((turn) => turn.role === 'assistant'));
      } else {
        finished.resolve();
        let tail = '';
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          tail += new TextDecoder().decode(chunk.value);
        }
        const done = tail.trim().split('\n').map((line) => JSON.parse(line)).find((event) => event.type === 'done');
        assert.equal(done.result.success, true);
        assert.match(done.result.reply, /Leaves use sunlight/);
        assert.equal(done.result.conversationId, f.conversationId);
        assert.equal(done.result.speechLanguage, 'en-US');
        assert(Array.isArray(done.result.followups));
        assert.equal(f.chat['getCacheHistory'](f.studentId, f.conversationId).filter((turn) => turn.role === 'assistant').length, 1);
      }
      await new Promise((resolve) => setImmediate(resolve));
      const trace = logs.filter((line) => line.startsWith('{"event":"request_performance"')).map((line) => JSON.parse(line))
        .reverse().find((record) => record.handler === 'ChatController.stream');
      assert.equal(trace.outcome, stop ? 'cancelled' : 'success');
      assert(!JSON.stringify(trace).includes(f.studentId));
    } finally {
      finished.resolve();
      abort.abort();
      await app.close();
      console.info = oldInfo;
      if (oldLogging === undefined) delete process.env.PERFORMANCE_LOGGING;
      else process.env.PERFORMANCE_LOGGING = oldLogging;
    }
  }
});

test('Sam voice streams audio bytes before synthesis completes and cancels the provider on disconnect', async () => {
  for (const scenario of ['complete', 'stop', 'unavailable'] as const) {
    const f = fixture();
    const activity: unknown[] = [];
    f.feed.logStudentActivity = (...args) => { activity.push(args); return null; };
    f.db.verifyJwt = async (token) => token === 'Bearer fixture-token' ? { role: 'student', sub: f.studentId } : null;
    let providerSignal: AbortSignal | undefined;
    const upstream = new PassThrough();
    f.chat.streamLocalTtsAudio = async (text, language, voice, speed, subject, prepared, signal) => {
      providerSignal = signal;
      assert.deepEqual([text, language, voice, speed, subject, prepared], ['Leaves make food.', 'en-US', 'shimmer', 1.15, 'Science', false]);
      if (scenario === 'unavailable') return null;
      upstream.write(Buffer.from([1, 2, 3]));
      signal?.addEventListener('abort', () => upstream.destroy(new Error('aborted')), { once: true });
      return { mimeType: 'audio/mpeg', voice: 'shimmer', body: upstream };
    };
    @Module({
      controllers: [ChatController],
      providers: [
        { provide: ChatService, useValue: f.chat },
        { provide: LocalFeedService, useValue: f.feed },
        { provide: SupabaseService, useValue: f.db },
        { provide: ExamControlService, useValue: { assertTutorAccess: async () => {} } },
        AuthGuard,
      ],
    })
    class VoiceStreamTestModule {}
    const app = await NestFactory.create(VoiceStreamTestModule, { logger: false, abortOnError: false });
    const abort = new AbortController();
    try {
      await app.listen(0, '127.0.0.1');
      const url = await app.getUrl();
      const request = (studentId: string, signal?: AbortSignal) => fetch(`${url}/chat/tts-stream`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token' }, signal,
        body: JSON.stringify({ studentId, text: 'Leaves make food.', targetLanguage: 'en-US', voice: 'shimmer', speed: 1.15, subject: 'Science' }),
      });
      assert.equal((await request('another-student')).status, 403);
      const response = await request(f.studentId, abort.signal);
      if (scenario === 'unavailable') {
        assert.equal(response.status, 502);
        assert.equal(((await response.json()) as { success: boolean }).success, false);
        assert.equal(activity.length, 0);
        continue;
      }
      assert.equal(response.headers.get('content-type'), 'audio/mpeg');
      const reader = response.body!.getReader();
      assert.deepEqual([...(await reader.read()).value!], [1, 2, 3]);
      assert.equal(activity.length, 1);
      if (scenario === 'stop') {
        abort.abort();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(providerSignal?.aborted, true);
        continue;
      }
      upstream.end(Buffer.from([4]));
      assert.deepEqual([...(await reader.read()).value!], [4]);
      assert.equal((await reader.read()).done, true);
      assert.equal(providerSignal?.aborted, false);
    } finally {
      abort.abort();
      await app.close();
    }
  }
});

test('streamed and whole Sam voice share the same TTS request and only the stream skips buffering', async () => {
  const f = fixture();
  const oldKey = process.env.OPENAI_API_KEY;
  const bodies: Record<string, unknown>[] = [];
  process.env.OPENAI_API_KEY = 'fixture-key';
  f.chat['requestOpenAiSpeech'] = async (_key: string, _signal: AbortSignal | undefined, body: Record<string, unknown>) => {
    bodies.push(body);
    return new NodeFetchResponse(Readable.from([Buffer.from([7]), Buffer.from([8])]), { status: 200 });
  };
  try {
    const stream = await f.chat.streamLocalTtsAudio('Leaves make food.', 'en-US', 'shimmer', 1.15, 'Science', false);
    const whole = await f.chat.generateLocalTtsAudio('Leaves make food.', 'en-US', 'shimmer', 1.15, 'mp3', 'Science', false);
    assert.equal(stream!.mimeType, 'audio/mpeg');
    const streamed: number[] = [];
    for await (const chunk of stream!.body) streamed.push(...chunk);
    assert.deepEqual(streamed, [7, 8]);
    assert.equal(whole!.audioBase64, Buffer.from([7, 8]).toString('base64'));
    assert.deepEqual(bodies[0], bodies[1]);
    assert.equal(bodies[0].response_format, 'mp3');
    assert.equal(bodies[0].input, 'Leaves make food.');
  } finally {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  }
});

test('voice transcription uses the new model while preserving the existing upload and override', async () => {
  const f = fixture();
  const oldKey = process.env.OPENAI_API_KEY;
  const oldModel = process.env.OPENAI_STT_MODEL;
  process.env.OPENAI_API_KEY = 'fixture-key';
  delete process.env.OPENAI_STT_MODEL;
  const bodies: string[] = [];
  f.chat['requestOpenAiTranscription'] = async (_key, boundary, body) => {
    assert.match(boundary, /^----AcademiXBoundary/);
    bodies.push(body.toString('utf8'));
    return new NodeFetchResponse(JSON.stringify({ text: '  Hello Sam  ' }));
  };
  try {
    assert.deepEqual(await f.chat.transcribeAudio(Buffer.from('audio').toString('base64'), 'audio/mp4'), { success: true, text: 'Hello Sam' });
    assert.match(bodies[0], /name="model"\r\n\r\ngpt-transcribe\r\n/);
    assert.match(bodies[0], /filename="student-voice\.m4a"/);
    assert.match(bodies[0], /Content-Type: audio\/mp4\r\n\r\naudio/);
    process.env.OPENAI_STT_MODEL = 'custom-transcribe';
    await f.chat.transcribeAudio(Buffer.from('audio').toString('base64'));
    assert.match(bodies[1], /name="model"\r\n\r\ncustom-transcribe\r\n/);
  } finally {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.OPENAI_STT_MODEL;
    else process.env.OPENAI_STT_MODEL = oldModel;
  }
});

test('experimental voice withholds audio unless independent transcription matches and remains opt-in', async () => {
  const f = fixture();
  const oldKey = process.env.OPENAI_API_KEY;
  const oldFlag = process.env.SAM_REALTIME_TTS_EXPERIMENT;
  process.env.OPENAI_API_KEY = 'fixture-key';
  process.env.SAM_REALTIME_TTS_EXPERIMENT = 'true';
  let transcript = 'Leaves use sunlight.';
  f.chat['generateRealtimeSpeech'] = async () => Buffer.alloc(48000);
  f.chat.transcribeAudio = async (_base64, mime) => {
    assert.equal(mime, 'audio/wav');
    return { success: true, text: transcript };
  };
  try {
    const audio = await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'en-US', 'shimmer', 1, 'wav');
    assert.equal(audio?.mimeType, 'audio/wav');
    assert.equal(Buffer.from(audio!.audioBase64, 'base64').toString('ascii', 0, 4), 'RIFF');
    const stream = await f.chat.streamLocalTtsAudio('Leaves use sunlight.', 'en-US', 'shimmer', 1);
    assert.equal(stream?.mimeType, 'audio/mpeg');
    const chunks: Buffer[] = [];
    for await (const chunk of stream!.body) chunks.push(Buffer.from(chunk));
    assert(Buffer.concat(chunks).length > 0);
    transcript = 'Leaves use sunlight. The answer is 42.';
    assert.equal(await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'en-US', 'shimmer', 1, 'wav'), null);
    assert.equal(await f.chat.streamLocalTtsAudio('Leaves use sunlight.', 'en-US', 'shimmer', 1), null);
    delete process.env.SAM_REALTIME_TTS_EXPERIMENT;
    let legacyCalled = false;
    f.chat['requestOpenAiSpeech'] = async () => {
      legacyCalled = true;
      return new NodeFetchResponse(Buffer.from('legacy'));
    };
    assert(await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'en-US', 'shimmer', 1, 'wav'));
    assert(legacyCalled);
  } finally {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    if (oldFlag === undefined) delete process.env.SAM_REALTIME_TTS_EXPERIMENT;
    else process.env.SAM_REALTIME_TTS_EXPERIMENT = oldFlag;
  }
});

test('ElevenLabs voice is opt-in, sanitises cues, and falls back to OpenAI when unavailable or unsupported', async () => {
  const f = fixture();
  const saved = ['OPENAI_API_KEY', 'SAM_TTS_PROVIDER', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID'].map((key) => [key, process.env[key]] as const);
  process.env.OPENAI_API_KEY = 'fixture-key';
  process.env.SAM_TTS_PROVIDER = 'elevenlabs';
  process.env.ELEVENLABS_API_KEY = 'eleven-fixture-key';
  delete process.env.ELEVENLABS_VOICE_ID;
  const calls: { voiceId: string; options: { text: string; languageCode: string; speed: number; format: string } }[] = [];
  let statuses: number[] = [];
  f.chat['requestElevenLabsSpeech'] = async (config: { voiceId: string }, options: { text: string; languageCode: string; speed: number; format: string }) => {
    calls.push({ voiceId: config.voiceId, options });
    const status = statuses.shift() ?? 200;
    if (status !== 200) return new NodeFetchResponse('{"detail":"unavailable"}', { status });
    return new NodeFetchResponse(options.format === 'pcm' ? Buffer.alloc(4800) : Readable.from([Buffer.from([1]), Buffer.from([2])]));
  };
  let openAiCalls = 0;
  f.chat['requestOpenAiSpeech'] = async () => {
    openAiCalls += 1;
    return new NodeFetchResponse(Buffer.from('openai'));
  };
  try {
    const stream = await f.chat.streamLocalTtsAudio('Fill in the [laughs] blank 😊', 'en-US', 'shimmer', 1.5);
    const streamed: number[] = [];
    for await (const chunk of stream!.body) streamed.push(...chunk);
    assert.deepEqual(streamed, [1, 2]);
    assert.deepEqual(calls[0], { voiceId: 'g7LVvkPWALzPxOQbF6OE', options: { text: 'Fill in the (laughs) blank', languageCode: 'en', speed: 1.2, format: 'mp3', signal: undefined } });

    const wav = await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'hi-IN', 'shimmer', 0.5, 'wav', 'Science', true);
    assert.equal(wav?.provider, 'elevenlabs-tts');
    assert.equal(Buffer.from(wav!.audioBase64, 'base64').toString('ascii', 0, 4), 'RIFF');
    assert.equal(calls[1].options.languageCode, 'hi');
    assert.equal(calls[1].options.speed, 0.7);
    assert.equal(openAiCalls, 0);

    const sanskrit = await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'sa-IN', 'shimmer', 1, 'mp3', 'Sanskrit', true);
    assert.equal(sanskrit?.provider, 'openai-tts');
    assert.equal(calls.length, 2);
    const teacher = await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'en-US', 'ash', 1, 'mp3');
    assert.equal(teacher?.voice, 'ash');
    assert.equal(teacher?.provider, 'openai-tts');
    assert.equal((await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'en-US', undefined, 1, 'mp3'))?.provider, 'elevenlabs-tts');
    assert.equal(calls.length, 3);

    statuses = [429, 503];
    assert.equal((await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'en-US', 'shimmer', 1, 'mp3'))?.provider, 'openai-tts');
    assert.equal(calls.length, 5);
    statuses = [401];
    assert.equal((await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'en-US', 'shimmer', 1, 'mp3'))?.provider, 'openai-tts');
    assert.equal(calls.length, 6);
    assert.equal(openAiCalls, 4);

    delete process.env.SAM_TTS_PROVIDER;
    assert.equal((await f.chat.generateLocalTtsAudio('Leaves use sunlight.', 'en-US', 'shimmer', 1, 'mp3'))?.provider, 'openai-tts');
    assert.equal(calls.length, 6);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Home Sam streams only unlocked answers and withholds the out-of-scope marker', async () => {
  for (const mode of ['unlocked', 'locked', 'out-of-scope']) {
    const f = fixture({ unsafeReply: mode === 'locked', outOfScopeReply: mode === 'out-of-scope' });
    if (mode !== 'locked') f.tables.homework = [];
    const query = f.llm.query.bind(f.llm);
    const drafts: string[] = [];
    const deltas: string[] = [];
    f.llm.query = async (messages, opts) => {
      const reply = await query(messages, opts);
      for (const character of reply) {
        await opts?.onDraft?.(character);
        await opts?.onDelta?.(character);
      }
      return reply;
    };
    const response = await f.chat.handleQuickMessage(f.studentId, 'Explain sunlight', {
      onDelta: async (text) => { deltas.push(text); },
      onDraft: (text) => { drafts.push(text); },
    });
    assert(drafts.length > 0);
    if (mode === 'unlocked') {
      assert.match(deltas.join(''), /Leaves use sunlight/);
      assert.equal(f.prompts.length, 1);
    } else {
      assert.deepEqual(deltas, []);
      assert.doesNotMatch(response.reply, /180|half a turn|OUT_OF_SCOPE/);
    }
    assert.equal(f.writes.length, 0);
  }
});

test('Home and Tutor Sam prepare audio during generation without publishing drafts; Stop cancels both', async () => {
  const cases = ['unlocked', 'long', 'locked', 'stop', 'rewritten'].flatMap((mode) =>
    ['home', 'tutor'].map((portal) => ({ mode, portal })));
  cases.push({ mode: 'short', portal: 'tutor' });
  for (const { mode, portal } of cases) {
    const f = fixture();
    const unlocked = mode === 'unlocked' || mode === 'long' || mode === 'short';
    if (unlocked) f.tables.homework = [];
    f.feed.logStudentActivity = () => null;
    f.db.verifyJwt = async (token) => token === 'Bearer fixture-token' ? { role: 'student', sub: f.studentId } : null;
    const modelDone = deferred();
    const modelStarted = deferred();
    const voiceDone = deferred();
    const voiceStarted = deferred();
    const reviewStarted = deferred();
    const reviewDone = deferred();
    let modelSignal: AbortSignal | undefined;
    let voiceSignal: AbortSignal | undefined;
    let synthesisCalls = 0;
    const opening = mode === 'rewritten' ? 'The final angle is 180 degrees.'
      : mode === 'long' ? 'Leaves need sunlight '.repeat(7).trim() : 'Leaves use sunlight to make food.';
    const prefix = mode === 'long' ? `${opening} photosynthesis ` : `${opening} `;
    const firstDraft = portal === 'tutor' && mode !== 'short' ? `${prefix}${'Keep thinking about sunlight. '.repeat(7)}` : prefix;
    const reply = `${firstDraft}${mode === 'long' ? 'Photosynthesis continues through the day. ' : ''}Why is sunlight important?`;
    f.llm.query = async (messages, opts) => {
      if (Array.isArray(messages) && messages[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW')) {
        reviewStarted.resolve();
        await reviewDone.promise;
        opts?.signal?.throwIfAborted();
        return mode === 'rewritten' ? '{"homeworkIndex":0,"safe":false}' : '{"homeworkIndex":null,"safe":true}';
      }
      modelSignal = opts?.signal;
      await opts?.onDraft?.(firstDraft);
      await opts?.onDelta?.(firstDraft);
      modelStarted.resolve();
      await modelDone.promise;
      opts?.signal?.throwIfAborted();
      await opts?.onDraft?.(reply.slice(firstDraft.length));
      await opts?.onDelta?.(reply.slice(firstDraft.length));
      return reply;
    };
    f.chat.generateLocalTtsAudio = async (text, language, voice, speed, format, subject, prepared, signal) => {
      synthesisCalls++;
      voiceSignal = signal;
      assert.deepEqual([text, language, voice, speed, format, subject, prepared], [opening, 'en-US', 'shimmer', 1, 'mp3', 'Science', true]);
      voiceStarted.resolve();
      await voiceDone.promise;
      signal?.throwIfAborted();
      return { audioBase64: 'YXVkaW8=', mimeType: 'audio/mpeg', provider: 'fixture', voice: 'shimmer', text, targetLanguage: 'en-US' };
    };
    @Module({
      controllers: [ChatController],
      providers: [
        { provide: ChatService, useValue: f.chat },
        { provide: LocalFeedService, useValue: f.feed },
        { provide: SupabaseService, useValue: f.db },
        { provide: ExamControlService, useValue: { assertTutorAccess: async () => {} } },
        AuthGuard,
      ],
    })
    class QuickStreamTestModule {}
    const app = await NestFactory.create(QuickStreamTestModule, { logger: false, abortOnError: false });
    const abort = new AbortController();
    try {
      await app.listen(0, '127.0.0.1');
      const url = await app.getUrl();
      const route = portal === 'tutor' ? '/chat/stream' : '/chat/quick-stream';
      const forbidden = await fetch(`${url}${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token' },
        body: JSON.stringify({ studentId: 'another-student', message: 'Hi', prepareVoice: true }),
      });
      assert.equal(forbidden.status, 403);
      assert.equal(synthesisCalls, 0);
      const response = await fetch(`${url}${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token' }, signal: abort.signal,
        body: JSON.stringify({ studentId: f.studentId, message: 'Explain sunlight', prepareVoice: true,
          ...(portal === 'tutor' ? { lessonId: 'lesson', conversationId: f.conversationId } : {}) }),
      });
      if (mode === 'short') {
        await modelStarted.promise;
        assert.equal(synthesisCalls, 0);
        modelDone.resolve();
        const frames = (await response.text()).trim().split('\n').map((line) => JSON.parse(line));
        assert.equal(frames.find((frame) => frame.type === 'done').result.voiceStart, undefined);
        assert.equal(synthesisCalls, 0);
        continue;
      }
      const reader = response.body!.getReader();
      await voiceStarted.promise;
      assert.equal(synthesisCalls, 1);
      if (mode === 'stop') {
        abort.abort();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(modelSignal?.aborted, true);
        assert.equal(voiceSignal?.aborted, true);
        continue;
      }
      let received = '';
      let bytesArrived = false;
      const firstRead = reader.read().then((chunk) => {
        bytesArrived = true;
        received += new TextDecoder().decode(chunk.value);
      });
      if (unlocked) {
        await firstRead;
        assert.match(received, /"type":"delta"/);
      }
      if (mode === 'locked') voiceDone.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.doesNotMatch(received, /audioBase64|"type":"reply"/);
      if (!unlocked) assert.equal(bytesArrived, false);
      modelDone.resolve();
      if (!unlocked) {
        await reviewStarted.promise;
        assert.equal(bytesArrived, false);
      }
      reviewDone.resolve();
      await firstRead;
      if (unlocked) {
        while (!received.includes('"type":"reply"')) {
          const chunk = await reader.read();
          assert.equal(chunk.done, false);
          received += new TextDecoder().decode(chunk.value);
        }
        assert.doesNotMatch(received, /audioBase64|"type":"done"/);
        voiceDone.resolve();
      }
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        received += new TextDecoder().decode(chunk.value);
      }
      const events = received.trim().split('\n').map((line) => JSON.parse(line));
      const approved = events.find((event) => event.type === 'reply');
      const done = events.find((event) => event.type === 'done');
      if (mode === 'rewritten') {
        assert.doesNotMatch(received, /180|audioBase64/);
        assert.equal(approved.voicePending, false);
        assert.equal(done.result.voiceStart, undefined);
        assert.equal(voiceSignal?.aborted, true);
        continue;
      }
      assert.match(approved.result.reply, /Leaves (use|need) sunlight/);
      assert.equal(approved.voicePending, true, `Opening "${opening}" was not reused for ${JSON.stringify(approved.result.reply)}`);
      assert.equal(done.result.voiceStart.text, opening);
      assert(done.result.voiceStart.text.length <= 160);
      assert.equal(done.result.voiceStart.audioBase64, 'YXVkaW8=');
      assert.equal(synthesisCalls, 1);
      if (mode === 'locked') assert(!events.some((event) => event.type === 'delta'));
    } finally {
      modelDone.resolve();
      voiceDone.resolve();
      reviewDone.resolve();
      abort.abort();
      await app.close();
    }
  }
});

test('warm Unit questions cut measured retrieval time without reusing answers or homework checks', async (t) => {
  const f = fixture({ latencyMs: 10, curriculumLatencyMs: 70 });
  const ask = async (message: string) => {
    const trace = new RequestPerformance();
    await trace.run(() => f.chat.handleMessage(f.studentId, message, {
      conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
    }));
    return trace.finish('ChatController.chat', 'success');
  };
  const cold = await ask('Explain sunlight');
  const warm = await ask('Give another sunlight example');
  assert.equal(f.reads.filter((table) => table === 'lesson_chunks').length, 1);
  assert.equal(f.reads.filter((table) => table === 'lesson_documents').length, 1);
  assert.equal(f.reads.filter((table) => table === 'lessons').length, 2);
  assert.equal(f.prompts.length, 4);
  assert.equal(warm.stages.homework_context?.calls, 1);
  assert.equal(warm.stages.homework_safety?.calls, 1);
  assert(f.embeddingTexts.includes('Explain sunlight'));
  assert(f.embeddingTexts.includes('Give another sunlight example'));
  const coldMs = cold.stages.lesson_reads!.durationMs;
  const warmMs = warm.stages.lesson_reads!.durationMs;
  assert(warmMs < coldMs * 0.65, `Warm retrieval ${warmMs}ms versus cold ${coldMs}ms`);
  assert(warm.durationMs < cold.durationMs * 0.65, `Warm handler ${warm.durationMs}ms versus cold ${cold.durationMs}ms`);
  t.diagnostic(`Stubbed model: curriculum ${coldMs.toFixed(1)} -> ${warmMs.toFixed(1)}ms; handler ${cold.durationMs.toFixed(1)} -> ${warm.durationMs.toFixed(1)}ms. Not production timings.`);
});

test('cached material is reranked for each question and refreshed after curriculum edits', async () => {
  const f = fixture();
  f.tables.lesson_chunks[1].chunk_text = 'Roots absorb water.';
  f.tables.lesson_chunks[1].embedding = [0, 1];
  f.embeddings.embed = async (text) => text.includes('roots') ? [0, 1] : [1, 0];
  await f.chat.handleMessage(f.studentId, 'Explain sunlight', { lessonId: 'lesson' });
  await f.chat.handleMessage(f.studentId, 'Explain roots', { lessonId: 'lesson' });
  const prompts = f.prompts.filter((turns) => !turns[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW'));
  assert(prompts[0][0].content.indexOf('[Lesson.pdf]') < prompts[0][0].content.indexOf('[Important questions.pdf]'));
  assert(prompts[1][0].content.indexOf('[Important questions.pdf]') < prompts[1][0].content.indexOf('[Lesson.pdf]'));
  await curriculumFixture(f).updateLessonAsSchoolAdmin({ schoolId: f.studentId, lessonId: 'lesson', title: 'Plant systems' });
  await f.chat.handleMessage(f.studentId, 'Explain roots again', { lessonId: 'lesson' });
  assert.match(f.prompts[f.prompts.length - 2][0].content, /Plant systems/);
  assert.equal(f.reads.filter((table) => table === 'lesson_chunks').length, 2);
});

test('Unit retrieval finds misspelled concepts even without useful chunk embeddings', async () => {
  for (const question of ['Explain photosynhesis', 'What is photosyntheiss?', 'Tell me about photosynthesiz', 'photosynthessis']) {
    const f = fixture();
    f.tables.homework = [];
    f.tables.lesson_chunks = [
      ...Array.from({ length: 24 }, (_, index) => ({
        id: `other-${index}`, lesson_id: 'lesson', document_id: 'textbook',
        chunk_text: `Roots absorb water from soil, section ${index}.`,
      })),
      { id: 'target', lesson_id: 'lesson', document_id: 'textbook',
        chunk_text: 'Photosynthesis uses sunlight to make food in leaves.' },
    ];
    f.llm.query = async (messages) => {
      assert(Array.isArray(messages));
      const source = messages[0].content.split('--- LESSON MATERIALS')[1] || '';
      assert.match(source, /Photosynthesis uses sunlight/, question);
      assert.match(messages[0].content, /Minor spelling mistakes/);
      assert.match(messages[0].content, /If multiple meanings are plausible, ask one short clarifying question/);
      assert.match(messages[0].content, /Keep the selected Unit teaching boundary and every locked-homework restriction/);
      assert.equal(messages.at(-1)?.content, question);
      return 'Photosynthesis lets leaves use sunlight to make food. What provides the energy?';
    };
    const result = await f.chat.handleMessage(f.studentId, question, { lessonId: 'lesson' });
    assert.match(result.reply, /Photosynthesis/);
    assert.equal(f.embeddingTexts[0], question, 'the original student question is not rewritten or stored differently');
  }
});

test('Unit typo retrieval stays within the selected subject and preserves locked-homework review', async () => {
  const f = fixture({ unsafeReply: true });
  f.tables.lesson_chunks = [
    { id: 'target', lesson_id: 'lesson', document_id: 'textbook',
      chunk_text: 'Photosynthesis uses sunlight to make food in leaves.' },
  ];
  await f.chat.handleMessage(f.studentId, 'Explain photosynhesis', { lessonId: 'lesson', lessonSubject: 'Science' });
  assert.match(f.prompts[0][0].content, /Photosynthesis uses sunlight/);
  assert.match(f.prompts[0][0].content, /Minor spelling mistakes/);
  assert.match(f.prompts[0][0].content, /LOCKED/);
  assert(f.prompts.some((messages) => messages[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW')));
  assert(f.requestOptions.every((options) => !options?.onDelta));
  assert(f.filters.some((filter) => filter.table === 'lesson_chunks' && filter.key === 'lesson_id' && filter.value === 'lesson'));
});

test('warm teacher material cannot bypass a revoked unit ownership check', async () => {
  const f = fixture({ teacher: true });
  const actorId = `teacher-${f.studentId}`;
  await f.chat.handleMessage(actorId, 'Explain sunlight', { lessonId: 'lesson' });
  f.tables.lessons[0].teacher_id = 'other-teacher';
  await assert.rejects(f.chat.handleMessage(actorId, 'Explain again', { lessonId: 'lesson' }), /not available/);
  assert.equal(f.reads.filter((table) => table === 'lesson_chunks').length, 1);
  assert.equal(f.prompts.length, 1);
});

test('failed chunk or document responses retry instead of caching missing curriculum', async () => {
  for (const table of ['lesson_chunks', 'lesson_documents']) {
    const options = { teacher: true, failSourceResult: table };
    const f = fixture(options);
    const actorId = `teacher-${f.studentId}`;
    await assert.rejects(f.chat.handleMessage(actorId, 'Explain sunlight', { lessonId: 'lesson' }), /Unable to load/);
    options.failSourceResult = '';
    await f.chat.handleMessage(actorId, 'Explain sunlight', { lessonId: 'lesson' });
    assert.match(f.prompts[0][0].content, /Lesson.pdf/);
    assert.equal(f.reads.filter((read) => read === table).length, 2);
  }
});

test('document deletion refreshes warm material in both Unit and Home Sam', async () => {
  const f = fixture({ teacher: true });
  await f.chat.handleMessage(`teacher-${f.studentId}`, 'Explain sunlight', { lessonId: 'lesson' });
  await f.chat.handleQuickMessage(f.studentId, 'Explain sunlight');
  await curriculumFixture(f).deleteLessonDocumentAsSchoolAdmin({
    schoolId: f.studentId, lessonId: 'lesson', documentId: 'textbook',
  });
  await f.chat.handleMessage(`teacher-${f.studentId}`, 'Give an example', { lessonId: 'lesson' });
  await f.chat.handleQuickMessage(f.studentId, 'Give an example');
  const modelPrompts = f.prompts.filter((turns) => !turns[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW'));
  for (const prompt of modelPrompts.slice(-2)) {
    assert.doesNotMatch(prompt[0].content, /Leaves use sunlight to make food\./);
    assert.match(prompt[0].content, /Important question/);
  }
});

test('visibility revocation and unit deletion refresh Home Sam without cached sources', async () => {
  for (const mutation of ['visibility', 'delete']) {
    const f = fixture({ teacher: true });
    await f.chat.handleQuickMessage(f.studentId, 'Explain sunlight');
    const curriculum = curriculumFixture(f);
    if (mutation === 'visibility') {
      await curriculum.setLessonVisibility({ teacherId: f.studentId, lessonId: 'lesson', classNames: ['Class 8'], isVisible: false });
    } else {
      await curriculum.deleteLessonAsSchoolAdmin({ schoolId: f.studentId, lessonId: 'lesson' });
      await assert.rejects(f.chat.handleMessage(`teacher-${f.studentId}`, 'Explain sunlight', { lessonId: 'lesson' }), /not available/);
    }
    const calls = f.prompts.length;
    const next = await f.chat.handleQuickMessage(f.studentId, 'Explain sunlight again');
    assert.equal(f.prompts.length, calls);
    assert.doesNotMatch(next.reply, /Leaves use sunlight to make food\.|Important question/);
    assert.equal((await f.chat['loadQuickClassContext'](f.studentId, 'Class 8')).chunks.length, 0);
  }
});

test('upload indexing invalidates warm unit material before the next question', async (t) => {
  const f = fixture({ teacher: true });
  const actorId = `teacher-${f.studentId}`;
  await f.chat.handleMessage(actorId, 'Explain sunlight', { lessonId: 'lesson' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'academix-curriculum-cache-'));
  const fullPath = path.join(dir, 'new-unit.txt');
  fs.writeFileSync(fullPath, 'Flowers contain the reproductive parts of plants.');
  t.after(() => { fs.unlinkSync(fullPath); fs.rmdirSync(dir); });
  const curriculum = curriculumFixture(f);
  Object.defineProperty(curriculum, 'savePdfUpload', { value: () => ({
    fullPath, fileName: 'Flowers.txt', relativeUrl: '/uploads/curriculum/flowers.txt',
  }) });
  const result = await curriculum.uploadLessonDocument({
    teacherId: f.studentId, lessonId: 'lesson', fileName: 'Flowers.txt',
    data: Buffer.from('Flowers').toString('base64'), mimeType: 'text/plain',
  });
  assert.equal(result.document.extraction_status, 'completed');
  await f.chat.handleMessage(actorId, 'Explain flowers', { lessonId: 'lesson' });
  assert.match(f.prompts.at(-1)![0].content, /Flowers.txt.*Flowers contain/);
  assert.equal(f.materialReads.filter((table) => table === 'lesson_chunks').length, 2);
});

test('new manual and multi-unit PDFs index page-scoped diagram evidence that Sam retrieves, and deletion removes it', async (t) => {
  const f = fixture({ teacher: true });
  f.tables.homework = [];
  const curriculum = curriculumFixture(f);
  f.tables.teachers[0] = { id: f.studentId, school_id: f.studentId, subject: 'Science', grades: ['Class 8'] };
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText('Unit 1 Plant diagram', { font, size: 28, y: 740 });
  pdf.addPage();
  const diagram = pdf.addPage();
  diagram.drawText('Roots take in water from the soil.', { font, y: 700 });
  diagram.drawRectangle({ x: 50, y: 100, width: 90, height: 100, color: rgb(0, 0.6, 0) });
  const buffer = Buffer.from(await pdf.save());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'academix-diagram-index-'));
  t.after(() => {
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
  });
  let documentNumber = 0;
  Object.defineProperty(curriculum, 'savePdfUpload', { value: (input: { data?: string }, data?: Buffer) => {
    const fileName = `diagram-${++documentNumber}.pdf`;
    const fullPath = path.join(dir, fileName);
    fs.writeFileSync(fullPath, data || Buffer.from(input.data || '', 'base64'));
    return { fullPath, fileName, relativeUrl: `/uploads/curriculum/${fileName}` };
  } });
  const query = f.llm.query.bind(f.llm);
  f.llm.query = async (messages, options) => {
    assert(Array.isArray(messages));
    if (messages[0].content.includes('Extract educational visual evidence')) {
      assert.match(messages[1].content, /page 3/);
      assert.equal(options?.imageBase64List?.length, 1);
      return '{"description":"A green rectangular plant diagram labels the roots as absorbing soil water."}';
    }
    if (messages[0].content.includes('MISSED unit boundaries')) return '{"verified":true}';
    if (messages[0].content.includes('Validate textbook unit boundaries')) {
      return '{"units":[{"page":1,"title":"Plant diagram","heading":"Unit 1 Plant diagram"}]}';
    }
    return query(messages, options);
  };
  const uploaded = await curriculum.uploadLessonDocument({
    teacherId: f.studentId, lessonId: 'lesson', data: buffer.toString('base64'), fileName: 'manual.pdf',
  });
  assert.equal(uploaded.document.extraction_status, 'completed');
  const manualVisuals = f.tables.lesson_chunks.filter((row) =>
    row.document_id === uploaded.document.id && String(row.chunk_text).includes('green rectangular'));
  assert.equal(manualVisuals.length, 1);
  assert.equal(manualVisuals[0].page_number, 3);
  await f.chat.handleMessage(f.studentId, 'Explain the plant diagram', { lessonId: 'lesson' });
  assert.match(f.prompts.at(-1)![0].content, /green rectangular/);

  const preview = await curriculum.previewMultiLessonPdf({
    schoolId: f.studentId, teacherId: f.studentId, subject: 'Science', className: 'Class 8',
    fileName: 'multi.pdf', data: buffer.toString('base64'),
  });
  const previewPath = curriculum['pdfImportPreviews'].get(preview.previewId)!.sourcePath;
  assert(fs.existsSync(previewPath));
  const published = await curriculum.publishMultiLessonPdf({ schoolId: f.studentId, previewId: preview.previewId, confirmed: true });
  assert.equal(published.lessonCount, 1);
  assert(!fs.existsSync(previewPath));
  const importedId = published.lessons[0].id;
  const importedVisuals = f.tables.lesson_chunks.filter((row) =>
    row.lesson_id === importedId && String(row.chunk_text).includes('green rectangular'));
  assert.equal(importedVisuals.length, 1);
  assert.equal(importedVisuals[0].page_number, 3);
  await curriculum.deleteLessonDocumentAsSchoolAdmin({
    schoolId: f.studentId, lessonId: 'lesson', documentId: uploaded.document.id,
  });
  await f.chat.handleMessage(f.studentId, 'Explain the plant diagram again', { lessonId: 'lesson' });
  assert.doesNotMatch(f.prompts.at(-1)![0].content, /green rectangular/);
});

test('permanent school deletion clears teacher and Home material even when the database reports a failure', async () => {
  const f = fixture({ teacher: true });
  const actorId = `teacher-${f.studentId}`;
  await f.chat.handleMessage(actorId, 'Explain sunlight', { lessonId: 'lesson' });
  await f.chat.handleQuickMessage(f.studentId, 'Explain sunlight');
  const school: SchoolManagementService = Object.create(SchoolManagementService.prototype);
  Object.assign(school, { db: f.db, studentAuth: f.auth, chat: f.chat });
  Object.defineProperties(school, {
    assertSchoolExists: { value: async () => {} },
    querySchoolById: { value: async () => ({ school_name: 'School' }) },
  });
  f.auth.listLocalSchools = () => [];
  f.db.client.rpc = async () => {
    f.tables.lesson_chunks = [];
    return { data: null, error: { message: 'simulated deletion failure' } };
  };
  await assert.rejects(school.deleteSchool(f.studentId, 'owner', 'delete School permanently'), /School deletion could not be completed/);
  await f.chat.handleMessage(actorId, 'Explain again', { lessonId: 'lesson' });
  assert.doesNotMatch(f.prompts.at(-1)![0].content, /Leaves use sunlight to make food\.|Important question/);
  assert.equal((await f.chat['loadQuickClassContext'](f.studentId, 'Class 8')).chunks.length, 0);
});

test('tutor diagnostics separate context and safety stages without adding model calls', async () => {
  const f = fixture();
  const trace = new RequestPerformance();
  const response = await trace.run(() => f.chat.handleMessage(f.studentId, 'Explain sunlight', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  }));
  const record = trace.finish('ChatController.chat', 'success');
  assert.match(response.reply, /Leaves/);
  for (const stage of ['chat_context', 'history_reads', 'lesson_reads', 'homework_context', 'input_embedding', 'profile_read', 'homework_safety'] as const) {
    assert.equal(record.stages[stage]?.calls, 1, stage);
  }
  assert.equal(f.prompts.length, 2);
  assert(!JSON.stringify(record).includes(f.studentId));
  assert(!JSON.stringify(record).includes('Explain sunlight'));
});

test('disconnecting a tutor request cancels generation and prevents a late reply from entering history', async () => {
  const f = fixture();
  const started = deferred();
  const finish = deferred();
  let signal: AbortSignal | undefined;
  f.llm.query = async (_messages, opts) => {
    signal = opts?.signal;
    started.resolve();
    await finish.promise;
    return 'A late reply';
  };
  const response = Object.assign(new EventEmitter(), { writableEnded: false });
  const req = { user: { sub: f.studentId, role: 'student' }, res: response };
  const request = new ChatController(f.chat, f.feed).chat(req, {
    studentId: f.studentId, message: 'Explain sunlight', conversationId: f.conversationId,
    lessonId: 'lesson', lessonSubject: 'Science',
  });
  await started.promise;
  response.emit('close');
  assert.equal(signal?.aborted, true);
  finish.resolve();
  await request;
  assert.equal(response.listenerCount('close'), 0);
  assert.equal(f.chat['getCacheHistory'](f.studentId, f.conversationId).some((turn) => turn.content === 'A late reply'), false);
  assert.equal(f.snapshots.length, 0);
  assert.equal(f.writes.some((write) => write.rows.some((row) => row.message === 'A late reply')), false);
});

test('model cancellation aborts the provider request without trying a fallback', async () => {
  const started = deferred();
  let requests = 0;
  const server = createServer(() => { requests++; started.resolve(); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const llm = new LlmService();
    llm.llmUrl = `http://127.0.0.1:${address.port}`;
    llm.ollamaOnly = true;
    const controller = new AbortController();
    const request = llm.query('Explain plants', { signal: controller.signal });
    await started.promise;
    controller.abort();
    await assert.rejects(request, { name: 'AbortError' });
    assert.equal(requests, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('teacher assistant replies and reloads its own history without student homework or progress operations', async () => {
  const f = fixture({ teacher: true });
  const actorId = `teacher-${f.studentId}`;
  const conversationId = `conv-${actorId}:subject-science:lesson-lesson`;
  f.feed.logStudentActivity = () => { throw new Error('Teacher chat must not record student activity'); };
  const controller = new ChatController(f.chat, f.feed);
  const req = { user: { sub: f.studentId, role: 'teacher' }, studentId: f.studentId };
  const response = await controller.chat(req, {
    studentId: actorId, message: 'Explain sunlight', conversationId,
    lessonId: 'lesson', lessonTitle: 'Untrusted title', lessonSubject: 'Untrusted subject',
    imageDataUrls: ['data:image/png;base64,dGVzdA=='],
  });
  assert.equal(response.success, true);
  assert('reply' in response && response.reply.includes('Leaves'));
  assert.equal(f.requestOptions[0].requireModelResponse, true);
  assert.deepEqual(f.requestOptions[0].imageBase64List, ['dGVzdA==']);
  const prompt = f.prompts[0][0].content;
  assert.match(prompt, /helping a teacher/);
  assert(prompt.includes(String.raw`\frac{numerator}{denominator}`));
  assert.match(prompt, /regional-language prose in its original script/);
  assert.match(prompt, /Plants.*Science/);
  assert.match(prompt, /Lesson.pdf|Important questions.pdf/);
  assert.doesNotMatch(prompt, /Untrusted title|Untrusted subject|ASSIGNED HOMEWORK GUARDRAIL/);
  assert.deepEqual([...new Set(f.reads)].sort(), ['lesson_chunks', 'lesson_documents', 'lessons']);
  assert.deepEqual(f.writes, []);
  assert.equal(f.growth(), 0);
  const history = await controller.history(req, actorId, conversationId);
  assert.equal(history.messages.length, 2);
  assert.equal(history.messages[0].text, 'Explain sunlight');
  assert(history.messages[1].text.includes('Leaves'));
  await controller.chat(req, { studentId: actorId, message: 'Give an example', conversationId, lessonId: 'lesson' });
  assert(f.prompts[1].some((turn) => turn.role === 'assistant' && turn.content.includes('Leaves')));
  assert.equal(f.snapshots.length, 2);
});

test('teacher chat rejects foreign identities, conversations and units; student-only helpers remain restricted', async () => {
  const f = fixture({ teacher: true });
  const actorId = `teacher-${f.studentId}`;
  const req = { user: { sub: f.studentId, role: 'teacher' } };
  const controller = new ChatController(f.chat, f.feed);
  await assert.rejects(controller.chat(req, { studentId: 'teacher-other', message: 'Hi', lessonId: 'lesson' }), /another chat account/);
  await assert.rejects(controller.history(req, actorId, 'conv-teacher-other:subject-science'), /another chat conversation/);
  await assert.rejects(controller.quickChat(req, { studentId: actorId, message: 'Hi' }), /Student access required/);
  await assert.rejects(controller.chat({ user: { sub: f.studentId, role: 'student' } }, {
    studentId: actorId, message: 'Hi', lessonId: 'lesson',
  }), /another student/);
  await assert.rejects(controller.chat({ user: { sub: f.studentId, role: 'school_admin' } }, {
    message: 'Hi', lessonId: 'lesson',
  }), /Student access required/);
  f.tables.lessons[0].teacher_id = 'another-teacher';
  await assert.rejects(f.chat.handleMessage(actorId, 'Hi', { lessonId: 'lesson' }), /not available/);
  assert.deepEqual(f.prompts, []);
  assert.deepEqual(f.snapshots, []);
});

test('teacher voice uses the authenticated teacher identity and does not add student activity', async () => {
  const f = fixture({ teacher: true });
  const actorId = `teacher-${f.studentId}`;
  const req = { user: { sub: f.studentId, role: 'teacher' } };
  f.feed.logStudentActivity = () => { throw new Error('Teacher voice must not record student activity'); };
  f.chat.generateLocalTtsAudio = async () => ({
    audioBase64: 'dGVzdA==', mimeType: 'audio/mpeg', provider: 'fixture',
    voice: 'ash', text: 'Leaves', targetLanguage: 'en-US',
  });
  f.chat.prepareSpokenExplanation = async () => 'A spoken explanation.';
  const controller = new ChatController(f.chat, f.feed);
  assert.equal((await controller.localTtsAudio(req, { studentId: actorId, text: 'Leaves' })).success, true);
  assert.equal((await controller.speechScript(req, { studentId: actorId, text: 'Leaves' })).success, true);
});

test('teacher source and model failures return explicit errors without recording a successful conversation', async () => {
  for (const options of [{ failChunks: true }, { reply: '' }]) {
    const f = fixture({ teacher: true, ...options });
    const actorId = `teacher-${f.studentId}`;
    f.feed.logStudentActivity = () => { throw new Error('Failed teacher chat must not record student activity'); };
    const controller = new ChatController(f.chat, f.feed);
    const result = await controller.chat({ user: { sub: f.studentId, role: 'teacher' } }, {
      studentId: actorId, lessonId: 'lesson', message: 'Explain sunlight',
    });
    assert.equal(result.success, false);
    assert('error' in result && result.error.length > 0);
    assert(!('reply' in result));
    assert.deepEqual(f.snapshots, []);
    assert.deepEqual(f.writes, []);
  }
});

test('Home Sam reports today’s assigned homework and submissions without curriculum or a model call', async () => {
  const f = fixture({ holdEmbedding: true });
  const now = new Date().toISOString();
  f.tables.homework = [
    { id: 'todo', subject: 'Science', title: 'Leaves worksheet', note: 'Private question text', due_at: now },
    { id: 'done', subject: 'Science', title: 'Roots worksheet', created_at: now },
    { id: 'other-class', subject: 'Science', title: 'Other class assignment', class_name: 'Class 9', due_at: now },
    { id: 'future', subject: 'Science', title: 'Invisible assignment', start_at: '2099-12-01T10:00:00Z', created_at: now },
  ];
  f.tables.homework_attempts = [{ id: 'attempt', homework_id: 'done' }];
  const result = await f.chat.handleQuickMessage(f.studentId, 'What is the homeworks today?');
  assert.match(result.reply, /1 pending, 1 submitted/);
  assert.match(result.reply, /Leaves worksheet — not submitted/);
  assert.match(result.reply, /Roots worksheet — submitted/);
  assert.doesNotMatch(result.reply, /Other class assignment|Invisible assignment|Private question text/);
  assert.deepEqual(f.prompts, []);
  assert(!f.reads.includes('lesson_chunks'));
  assert(!f.reads.includes('test_attempts'));
  assert(f.filters.filter((filter) => /homework/.test(filter.table)).every((filter) => filter.value === f.studentId));
});

test('Unit Sam only lists linked homework and redirects the rest to the right Unit or Home', async () => {
  const f = fixture({ holdEmbedding: true });
  f.tables.homework = [
    { id: 'mine', subject: 'Science', title: 'Leaf activity', tasks: { meta: { lessonIds: ['lesson'] } } },
    { id: 'other', subject: 'Science', title: 'Unshown worksheet', tasks: { meta: { lessonIds: ['energy'], lessonTitles: ['Energy'] } } },
  ];
  const result = await f.chat.handleMessage(f.studentId, 'What is my homework?', {
    lessonId: 'lesson', lessonSubject: 'Science', conversationId: f.conversationId,
  });
  assert.equal(result.conversationId, f.conversationId);
  assert.match(result.reply, /Leaf activity/);
  assert.match(result.reply, /Science → Energy.*ask Sam on Home/);
  assert.doesNotMatch(result.reply, /Unshown worksheet/);
  assert.deepEqual(f.prompts, []);
  assert.equal(f.growth(), 0, 'a status lookup is not Unit mastery activity');
});

test('unrelated homework cannot hijack Rational Numbers teaching in Home or Unit Sam', async () => {
  const explanation = 'A rational number can be written as p/q, where p and q are integers and q is not zero.';
  const redirect = 'That homework belongs outside the selected Unit. Select Telugu and the matching Unit in AI Tutor, or ask Sam on Home for a hint.';
  const assignments = [
    { title: 'Telugu worksheet', note: 'What is a' },
    { title: 'What is', note: 'Translate a poem into Telugu' },
    { title: 'Rational Numbers', note: 'Translate "What is rational numbers?" into Telugu' },
  ];
  for (const unitMode of [true, false]) {
    for (const assignment of assignments) {
      const f = fixture({ reply: explanation });
      f.auth.listClassTeachers = async () => [{ id: 'maths-teacher', name: 'Mathematics teacher', subject: 'Mathematics' }];
      f.tables.lessons = [{ id: 'lesson', title: 'Rational Numbers', subject: 'Mathematics' }];
      f.tables.lesson_chunks = [{ id: 'rational-chunk', lesson_id: 'lesson', document_id: 'textbook', chunk_text: explanation, embedding: [1, 0] }];
      f.tables.homework = [{ id: 'telugu-homework', subject: 'Telugu', ...assignment }];
      const recentMessages = [
        { role: 'user', content: 'What is rational numbers?' },
        { role: 'assistant', content: redirect },
      ];
      f.tables.messages = [{ role: 'ai', message: redirect }];
      const result = unitMode
        ? await f.chat.handleMessage(f.studentId, 'What is rational numbers?', {
            lessonId: 'lesson', lessonSubject: 'Mathematics', conversationId: f.conversationId, recentMessages,
          })
        : await f.chat.handleQuickMessage(f.studentId, 'What is rational numbers?', { recentMessages });
      assert.equal(result.reply, explanation);
      assert(result.followups.length > 0);
      assert.doesNotMatch(f.prompts[0][0].content, /Do NOT solve this specific problem/);
      assert(!JSON.stringify(f.prompts).includes(redirect), 'old routing notices must not poison teaching or homework review');
      const review = f.prompts.find((prompt) => prompt[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW'));
      assert(review, 'unrelated matches must not bypass the locked-homework safety review');
      const payload = JSON.parse(review[1].content);
      assert.equal(payload.knownAssignedHomework, null);
      assert.equal(payload.assignments[0].homeworkId, 'telugu-homework');
    }
  }
});

test('specific locked questions still get concept-only teaching in Home and Unit Sam', async () => {
  for (const unitMode of [false, true]) {
    for (const question of ['What is photosynthesis?', 'Simplify 3/5 * (35/24 + 10/1)']) {
      const hint = 'Think about the first idea in your unit. Which step could you try yourself?';
      const f = fixture({ reply: hint });
      f.tables.homework = [{ id: 'locked-homework', subject: 'Science', title: 'Current worksheet', note: question }];
      const result = unitMode
        ? await f.chat.handleMessage(f.studentId, question, { lessonId: 'lesson', conversationId: f.conversationId })
        : await f.chat.handleQuickMessage(f.studentId, question);
      assert.equal(result.reply, hint);
      assert.match(f.prompts[0][0].content, /Do NOT solve this specific problem/);
      const review = f.prompts.find((prompt) => prompt[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW'));
      assert(review);
      assert.equal(JSON.parse(review[1].content).knownAssignedHomework.questionText, question);
    }
  }
});

test('a selected Unit question takes precedence over a duplicate question in another subject', async () => {
  const hint = 'Think about how a rational number is represented in your unit. What do you notice about the denominator?';
  const question = 'What is rational numbers?';
  const f = fixture({ reply: hint });
  f.tables.lessons = [{ id: 'lesson', title: 'Rational Numbers', subject: 'Mathematics' }];
  f.tables.lesson_chunks = [{ id: 'rational-chunk', lesson_id: 'lesson', document_id: 'textbook',
    chunk_text: 'A rational number can be written as p/q, where p and q are integers and q is not zero.', embedding: [1, 0] }];
  f.tables.homework = [
    { id: 'telugu-homework', subject: 'Telugu', title: 'Telugu worksheet', note: question },
    { id: 'maths-homework', subject: 'Mathematics', title: 'Rational Numbers worksheet', note: question,
      tasks: { meta: { lessonIds: ['lesson'] } } },
  ];
  const result = await f.chat.handleMessage(f.studentId, question, {
    lessonId: 'lesson', lessonSubject: 'Mathematics', conversationId: f.conversationId,
  });
  assert.equal(result.reply, hint);
  assert.match(f.prompts[0][0].content, /lesson "Rational Numbers"/);
  assert.match(f.prompts[0][0].content, /Do NOT solve this specific problem/);
  const review = f.prompts.find((prompt) => prompt[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW'));
  assert(review);
  const payload = JSON.parse(review[1].content);
  assert.deepEqual(payload.assignments.map((entry: { homeworkId: string }) => entry.homeworkId),
    ['telugu-homework', 'maths-homework']);
  assert.equal(payload.knownAssignedHomework.title, 'Rational Numbers worksheet');
});

test('Unit Sam redirects an identified worksheet from another Unit without teaching it', async () => {
  const f = fixture();
  f.tables.homework = [{
    id: 'outside', subject: 'Science', title: 'Electric circuits worksheet',
    tasks: { meta: { lessonIds: ['energy'], lessonTitles: ['Energy'] } },
  }];
  const result = await f.chat.handleMessage(f.studentId, 'Give me a hint for the Electric circuits worksheet.', {
    lessonId: 'lesson', lessonSubject: 'Science', conversationId: f.conversationId,
  });
  assert.match(result.reply, /Science → Energy.*ask Sam on Home/);
  assert.deepEqual(f.prompts, []);
});

test('Home Sam reports scheduled tests, recorded zero scores and the real monthly graph trend', async () => {
  const f = fixture({ holdEmbedding: true });
  f.tables.tests = [
    { id: 'next', subject: 'Science', title: 'Upcoming quiz', start_at: '2099-01-19T04:30:00Z' },
    { id: 'done', subject: 'Science', title: 'Plants quiz' },
  ];
  f.tables.test_attempts = [{ id: 'a', test_id: 'done', score: 0, created_at: '2020-01-01T00:00:00Z' }];
  const result = await f.chat.handleQuickMessage(f.studentId, 'Show me my mock test results and my progress graph');
  assert.match(result.reply, /Upcoming quiz — scheduled/);
  assert.match(result.reply, /Plants quiz — completed, 0%/);
  assert.match(result.reply, /580 to 612 \(up\)/);
  assert.match(result.reply, /Start with Science \(55%\)/);
  assert.deepEqual(f.prompts, []);
});

test('Home Sam reads homework during embedding and still reviews the class-grounded reply', async () => {
  const f = fixture({ holdEmbedding: true });
  const response = f.chat.handleQuickMessage(f.studentId, 'Why do plants use sunlight?');
  await Promise.race([f.embeddingStarted.promise, response]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const startedDuringEmbedding = f.reads.includes('homework');
  f.embedding.resolve();
  const result = await response;
  assert(startedDuringEmbedding);
  assert.match(f.prompts[0][0].content, /Leaves use sunlight to make food/);
  assert.match(f.prompts[1][0].content, /HOMEWORK ANSWER-LEAK REVIEW/);
  assert.deepEqual(result.subjects, ['Science']);
  assert.match(result.reply, /Leaves use sunlight to make food/);
});

test('Home and Unit Sam retrieve the current concept rather than the requested speech language', async () => {
  for (const unitMode of [false, true]) {
    const f = fixture();
    const recentMessages = [
      { role: 'user', content: 'Why do plants need sunlight?' },
      { role: 'assistant', content: 'Leaves use sunlight to make food. Why is sunlight important?' },
      { role: 'user', content: 'Explain in Hindi' },
    ];
    const message = 'Please explain the same concept again in Telugu so I can understand it';
    const result = unitMode
      ? await f.chat.handleMessage(f.studentId, message, { recentMessages, lessonId: 'lesson', lessonSubject: 'Science', conversationId: f.conversationId })
      : await f.chat.handleQuickMessage(f.studentId, message, { recentMessages });
    assert.equal(f.embeddingTexts[0], 'Why do plants need sunlight?');
    assert.match(f.prompts[0][0].content, /presentation preference, NOT a new subject or topic/);
    assert.equal(f.prompts[0][f.prompts[0].length - 1].content, 'Why do plants need sunlight?');
    assert('speechLanguage' in result && 'speechSubject' in result);
    assert.equal(result.speechLanguage, 'te-IN');
    assert.equal(result.speechSubject, 'Science');
    assert.match(result.reply, /Leaves use sunlight/);
  }
});

test('a language-only follow-up cannot bypass the outside-Unit homework redirect', async () => {
  const f = fixture();
  f.tables.homework = [{
    id: 'outside', subject: 'Science', title: 'Electric circuits worksheet',
    tasks: { meta: { lessonIds: ['energy'], lessonTitles: ['Energy'] } },
  }];
  const result = await f.chat.handleMessage(f.studentId, 'Explain in Telugu', {
    lessonId: 'lesson', lessonSubject: 'Science', conversationId: f.conversationId,
    recentMessages: [{ role: 'user', content: 'Give me a hint for the Electric circuits worksheet.' }],
  });

  assert.match(result.reply, /Science → Energy.*ask Sam on Home/);
  assert.deepEqual(f.prompts, []);
});

test('a language-only follow-up still drops leaked answers and applies locked-homework checks', async () => {
  const f = fixture({ unsafeReply: true });
  const result = await f.chat.handleMessage(f.studentId, 'Explain the same concept in Telugu', {
    lessonId: 'lesson', lessonSubject: 'Science', conversationId: f.conversationId,
    recentMessages: [
      { role: 'user', content: 'Describe the function of a leaf' },
      { role: 'assistant', content: 'An old direct homework answer' },
    ],
  });
  assert.equal(f.prompts[0].length, 2);
  assert.match(f.prompts[0][0].content, /Do NOT solve this specific problem/);
  assert(!JSON.stringify(f.prompts[0]).includes('An old direct homework answer'));
  assert.doesNotMatch(result.reply, /180|half a turn/);
});

test('a language switch after reopening uses stored student context for retrieval', async () => {
  const f = fixture();
  f.tables.messages = [{ role: 'user', message: 'Why do plants need sunlight?' }];
  await f.chat.handleMessage(f.studentId, 'Explain in Telugu', {
    lessonId: 'lesson', lessonSubject: 'Science', conversationId: f.conversationId,
  });
  assert.equal(f.embeddingTexts[0], 'Why do plants need sunlight?');
});

test('a new uncovered concept stays out of scope even when requested in Telugu', async () => {
  const f = fixture({ outOfScopeReply: true });
  const result = await f.chat.handleQuickMessage(f.studentId, 'Explain black holes in Telugu', {
    recentMessages: [{ role: 'user', content: 'Why do plants need sunlight?' }],
  });
  assert.equal(f.embeddingTexts[0], 'Explain black holes');
  assert.match(result.reply, /isn't covered in your class lessons/);
  assert.match(f.prompts[0][0].content, /Teach ONLY what is covered by the CLASS MATERIALS/);
});

test('embedding, history, profile, lesson and homework reads start together without losing context', async () => {
  const f = fixture({ holdEmbedding: true });
  const response = f.chat.handleMessage(f.studentId, 'Why do plants need sunlight?', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  for (const table of ['students', 'memories', 'messages', 'conversation_snapshots', 'lessons', 'lesson_chunks', 'homework']) {
    assert(f.reads.includes(table), `${table} should start before the embedding finishes`);
  }
  f.embedding.resolve();
  const result = await response;
  await f.backgroundDone.promise;
  assert.equal(result.conversationId, f.conversationId);
  assert(result.reply.includes('Leaves'));
  assert(result.followups.length > 0);
  const system = f.prompts[0][0].content;
  for (const text of ['Learner', 'Class 8', 'Use garden examples', 'Lesson.pdf', 'Important questions.pdf',
    'Leaves use sunlight', 'Why do plants need sunlight?', 'CRITICAL TOPIC BOUNDARY', 'LOCKED']) {
    assert(system.includes(text), `Prompt must retain ${text}`);
  }
  assert(f.prompts[0].some((turn) => turn.content === 'What do roots absorb?'));
  assert(f.filters.some((filter) => filter.table === 'messages' && filter.key === 'student_id' && filter.value === f.studentId));
  assert(f.filters.some((filter) => filter.table === 'messages' && filter.key === 'conversation_id' && filter.value === f.conversationId));
  assert.equal(f.writes.filter((write) => write.table === 'messages').length, 2);
  assert.equal(f.snapshots.length, 1);
  assert.equal(f.growth(), 1);
});

test('parallel retrieval still blocks direct answers to locked homework and drops prior answers', async () => {
  const f = fixture();
  await f.chat.handleMessage(f.studentId, 'Describe the function of a leaf', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
    recentMessages: [{ role: 'assistant', content: 'An old direct homework answer' }],
  });
  await f.backgroundDone.promise;
  assert.equal(f.prompts[0].length, 2);
  assert(f.prompts[0][0].content.includes('Do NOT solve this specific problem'));
  assert(!JSON.stringify(f.prompts[0]).includes('An old direct homework answer'));
});

test('image questions and short follow-ups cannot leak a homework constant or repeat old answers', async () => {
  const f = fixture({ unsafeReply: true });
  f.tables.homework[0].note = 'Using the Polygon tool, draw a triangle and mark its angles. What is the sum of all angles?';
  const sharedHeader = 'fixture-worksheet-image-header'.repeat(4);
  const imageBase64 = Buffer.from(sharedHeader + '-first').toString('base64');
  const secondImageBase64 = Buffer.from(sharedHeader + '-second').toString('base64');
  const image = 'data:image/png;base64,' + imageBase64;
  const first = await f.chat.handleMessage(f.studentId, 'Please explain these images.', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science', imageDataUrls: [image, 'data:image/png;base64,' + secondImageBase64],
  });
  await f.backgroundDone.promise;
  assert(!/180|half a turn/.test(first.reply));
  assert.deepEqual(f.requestOptions[0].imageBase64List, [imageBase64, secondImageBase64], 'Different worksheets with matching image headers must not be collapsed');
  const priorCallCount = f.prompts.length;
  assert.deepEqual(first.followups, ['Give me one more small hint', 'Explain the concept as a story', 'Ask me a check question']);
  const second = await f.chat.handleMessage(f.studentId, 'What is the sum?', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
    recentMessages: [{ role: 'assistant', content: 'The answer is 180 degrees.' }],
  });
  assert(!/180|half a turn/.test(second.reply));
  const followupReviewIndex = f.prompts.findIndex((prompt, index) => index >= priorCallCount && prompt[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW'));
  assert.deepEqual(f.requestOptions[followupReviewIndex].imageBase64List, [imageBase64, secondImageBase64], 'Image context must remain available for short text follow-ups');
  assert(f.prompts.filter((prompt) => prompt[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW')).length >= 4);
  assert(f.writes.filter((write) => write.table === 'messages').flatMap((write) => write.rows)
    .filter((row) => row.role === 'ai').every((row) => !String(row.message).includes('180')));
});

test('an invalid homework reply review fails explicitly instead of returning the unchecked answer', async () => {
  const f = fixture({ invalidReview: true });
  await assert.rejects(f.chat.handleMessage(f.studentId, 'Describe the function of a leaf', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  }), /could not verify a safe homework hint/);
  assert.equal(f.writes.filter((write) => write.table === 'messages').flatMap((write) => write.rows)
    .filter((row) => row.role === 'ai').length, 0);
});

test('a transient malformed safety review retries in JSON mode and returns only the approved hint', async () => {
  const f = fixture({ reviewOnceInvalid: true });
  const result = await f.chat.handleMessage(f.studentId, 'Describe the function of a leaf', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  });
  await f.backgroundDone.promise;
  assert(result.reply.includes('get started'));
  const reviews = f.prompts.map((prompt, index) => ({ prompt, opts: f.requestOptions[index] }))
    .filter(({ prompt }) => prompt[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW'));
  assert.equal(reviews.length, 2);
  assert(reviews.every(({ opts }) => opts.responseFormat === 'json' && opts.requireModelResponse));
});

test('the tutor controller surfaces safety-check failures without a generic 500 or an AI reply', async () => {
  const f = fixture({ invalidReview: true });
  const feed: LocalFeedService = Object.create(LocalFeedService.prototype);
  feed.logStudentActivity = () => { throw new Error('A failed chat must not log a successful send'); };
  const controller = new ChatController(f.chat, feed);
  const response = await controller.chat({ user: { sub: f.studentId, role: 'student' } }, {
    message: 'Describe the function of a leaf', conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  });
  assert.equal(response.success, false);
  assert('error' in response);
  assert.match(response.error, /could not verify a safe homework hint/);
  assert(!('reply' in response));
});

test('subject resolved from lesson metadata still scopes homework checks', async () => {
  const f = fixture();
  f.tables.homework.push({ id: randomUUID(), subject: 'Math', title: 'Other subject secret', note: 'Solve 2 + 2' });
  await f.chat.handleMessage(f.studentId, 'Explain sunlight', {
    conversationId: f.conversationId, lessonId: 'lesson',
  });
  await f.backgroundDone.promise;
  assert(f.prompts[0][0].content.includes('Plant worksheet'));
  assert(!f.prompts[0][0].content.includes('Other subject secret'));
});

test('history outages retain client context and are explicitly logged', async () => {
  const f = fixture({ failHistory: true });
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    await f.chat.handleMessage(f.studentId, 'Explain sunlight', {
      conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
      recentMessages: [
        { role: 'user', content: 'Earlier question' },
        { role: 'assistant', content: 'Earlier explanation' },
      ],
    });
    await f.backgroundDone.promise;
    assert(f.prompts[0].some((turn) => turn.content === 'Earlier explanation'));
    assert(warnings.some((args) => String(args[0]).includes('Tutor history lookup failed')));
  } finally {
    console.warn = warn;
  }
});

test('slow snapshot writes do not delay the reply or discard persistence', async () => {
  const f = fixture({ holdPersistence: true });
  const result = await f.chat.handleMessage(f.studentId, 'Explain sunlight', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  });
  assert(result.reply);
  assert.equal(f.snapshots.length, 0);
  f.persistence.resolve();
  await f.backgroundDone.promise;
  assert.equal(f.snapshots.length, 1);
  assert.equal(f.writes.filter((write) => write.table === 'messages').length, 2);
});

test('a chunk lookup failure does not lose the resolved lesson boundary or homework scope', async () => {
  const f = fixture({ failChunks: true });
  f.tables.homework.push({ id: randomUUID(), subject: 'Math', title: 'Other subject secret' });
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    await f.chat.handleMessage(f.studentId, 'Explain sunlight', {
      conversationId: f.conversationId, lessonId: 'lesson',
    });
    await f.backgroundDone.promise;
    const system = f.prompts[0][0].content;
    assert(system.includes('CRITICAL TOPIC BOUNDARY'));
    assert(system.includes('lesson "Plants"'));
    assert(system.includes('Plant worksheet'));
    assert(!system.includes('Other subject secret'));
    assert(warnings.some((args) => String(args[0]).includes('lesson context lookup failed')));
  } finally {
    console.warn = warn;
  }
});

test('lesson reply preparation takes fewer than seven simulated network round trips', async (t) => {
  const latencyMs = 40;
  const f = fixture({ latencyMs });
  const start = performance.now();
  await f.chat.handleMessage(f.studentId, 'Explain sunlight', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  });
  const elapsed = performance.now() - start;
  await f.backgroundDone.promise;
  t.diagnostic(`Reply preparation: ${elapsed.toFixed(1)}ms with ${latencyMs}ms per embedding/database request; model is stubbed.`);
  assert(elapsed < latencyMs * 7, `Preparation took ${elapsed.toFixed(1)}ms; independent requests should overlap`);
});

test('week-old Rational Numbers submissions do not block a Telugu Unit explanation', async () => {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  for (const submission of ['saved-status', 'attempt', 'local-status']) {
    const explanation = 'A rational number can be written as p/q, where p and q are integers and q is not zero.';
    const f = fixture({ reply: explanation });
    f.tables.lessons = [{ id: 'lesson', title: 'Rational Numbers', subject: 'Mathematics' }];
    f.tables.lesson_chunks = [{ id: 'rational-chunk', lesson_id: 'lesson', document_id: 'textbook', chunk_text: explanation, embedding: [1, 0] }];
    f.tables.homework = [{
      id: 'rational-homework', subject: 'Mathematics', title: 'testing notifications',
      note: 'Explain rational numbers', created_at: new Date(Date.now() - 8 * 86_400_000).toISOString(),
      status: submission === 'saved-status' ? 'submitted' : 'pending',
      updated_at: submission === 'saved-status' ? weekAgo : undefined,
    }];
    if (submission === 'attempt') f.tables.homework_attempts = [{ homework_id: 'rational-homework', created_at: weekAgo }];
    if (submission === 'local-status') f.feed.listHomeworkForStudent = () => [{ ...f.tables.homework[0], status: 'submitted', submittedAt: weekAgo }];
    const result = await f.chat.handleMessage(f.studentId, 'explain rational numbers in telugu language', {
      conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Mathematics',
      recentMessages: [{ role: 'assistant', content: "I can't give or confirm the finished homework answer." }],
    });
    await f.backgroundDone.promise;
    assert.match(result.reply, /A rational number can be written as p\/q/);
    assert.equal(result.speechLanguage, 'te-IN');
    assert.match(f.prompts[0][0].content, /ANSWER ALLOWED — submitted at least 1 hour ago/);
    assert.equal(f.prompts.length, 1, `${submission} must not enter the locked-homework review`);
  }
});

test('older unsubmitted homework is explainable while the latest assignment in each subject stays protected', async () => {
  const f = fixture();
  const now = Date.now();
  f.tables.homework = [
    { id: 'older', subject: 'Science', title: 'Older worksheet', note: 'Explain leaf functions', created_at: new Date(now - 86_400_000).toISOString() },
    { id: 'maths', subject: 'Mathematics', title: 'Maths worksheet', note: 'Add two thirds and one third', created_at: new Date(now).toISOString() },
    { id: 'science', subject: 'Science', title: 'Science worksheet', note: 'Describe root functions', created_at: new Date(now - 60_000).toISOString() },
  ];
  await f.chat.handleQuickMessage(f.studentId, 'Explain leaf functions in Telugu');
  assert.match(f.prompts[0][0].content, /Older worksheet.*ANSWER ALLOWED — older or history-only homework/);
  const firstReview = f.prompts.find((prompt) => prompt[0].content.includes('HOMEWORK ANSWER-LEAK REVIEW'))!;
  const assignments = JSON.parse(firstReview[1].content).assignments;
  assert.deepEqual(assignments.map((entry: { homeworkId: string }) => entry.homeworkId).sort(), ['maths', 'science']);
  assert.equal(JSON.parse(firstReview[1].content).knownAssignedHomework, null);

  for (const question of ['Describe root functions', 'Add two thirds and one third']) {
    const start = f.prompts.length;
    await f.chat.handleQuickMessage(f.studentId, `${question} in Telugu`);
    assert.match(f.prompts[start][0].content, /Do NOT solve this specific problem/);
  }
});

test('submitting the newest assignment does not re-lock older unsubmitted homework', async () => {
  const f = fixture();
  f.tables.homework = [
    { id: 'older', subject: 'Science', title: 'Older worksheet', note: 'Describe the function of a leaf', created_at: new Date(Date.now() - 3 * 3_600_000).toISOString() },
    { id: 'newest', subject: 'Science', title: 'Newest worksheet', note: 'Describe root functions', created_at: new Date(Date.now() - 2 * 3_600_000).toISOString(), status: 'submitted', submitted_at: new Date(Date.now() - 3_600_000).toISOString() },
  ];
  await f.chat.handleQuickMessage(f.studentId, 'Describe the function of a leaf in Telugu');
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0][0].content, /Older worksheet.*ANSWER ALLOWED — older or history-only homework/);
});

test('history-only status unlocks the latest unsubmitted assignment at four days overdue, not before', async (t) => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const fourDays = 4 * 86_400_000;
  for (const age of [fourDays - 1, fourDays]) {
    const f = fixture();
    f.tables.homework = [{
      id: 'latest', subject: 'Science', title: 'Latest worksheet', note: 'Describe the function of a leaf',
      created_at: new Date(now - 5 * 86_400_000).toISOString(), due_at: new Date(now - age).toISOString(),
    }];
    await f.chat.handleQuickMessage(f.studentId, 'Describe the function of a leaf in Telugu');
    assert.equal(f.prompts[0][0].content.includes('Do NOT solve this specific problem'), age < fourDays);
    assert.equal(f.prompts.length, age < fourDays ? 2 : 1);
  }
});

test('a scheduled future assignment does not unlock the current unsubmitted homework', async () => {
  const f = fixture();
  f.tables.homework = [
    { id: 'future', subject: 'Science', title: 'Future worksheet', note: 'Explain root functions', start_at: new Date(Date.now() + 86_400_000).toISOString() },
    { id: 'current', subject: 'Science', title: 'Current worksheet', note: 'Describe the function of a leaf', created_at: new Date().toISOString() },
  ];
  await f.chat.handleQuickMessage(f.studentId, 'Describe the function of a leaf in Telugu');
  assert.match(f.prompts[0][0].content, /Do NOT solve this specific problem/);
  assert.doesNotMatch(f.prompts[0][0].content, /Future worksheet/);
});

test('linked homework help waits one hour for submissions and still explains older unsubmitted work', async () => {
  for (const state of ['submitted', 'recent-submission', 'historical', 'current']) {
    const f = fixture();
    const now = Date.now();
    f.tables.homework = [{
      id: 'linked', student_id: f.studentId, subject: 'Science', title: 'Linked worksheet', note: 'Explain leaf functions',
      created_at: new Date(now - 8 * 86_400_000).toISOString(),
      status: state === 'submitted' || state === 'recent-submission' ? 'submitted' : 'pending',
      submitted_at: state === 'submitted' ? new Date(now - 7 * 86_400_000).toISOString()
        : state === 'recent-submission' ? new Date(now - 60_000).toISOString() : undefined,
      due_at: new Date(now + 86_400_000).toISOString(),
    }];
    if (state === 'historical') f.tables.homework.push({
      id: 'newer', student_id: f.studentId, subject: 'Science', title: 'Newer worksheet', note: 'Describe root functions',
      created_at: new Date(now).toISOString(),
    });
    const result = await f.chat.handleQuickMessage(f.studentId, 'Explain leaf functions in Telugu', { homeworkId: 'linked' });
    assert.match(result.reply, /Leaves use sunlight/);
    const locked = state === 'current' || state === 'recent-submission';
    assert.equal(f.prompts[0][0].content.includes('STRICT HOMEWORK RULE on EVERY turn'), locked);
    if (!locked) assert.match(f.prompts[0][0].content, /ANSWER ALLOWED: This homework/);
  }
});

test('submitted homework stays protected before one hour and unlocks at exactly one hour in Home and Unit Sam', async (t) => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const hour = 3_600_000;
  for (const unitMode of [false, true]) {
    for (const age of [hour - 1, hour, 7 * 86_400_000]) {
      const f = fixture({ unsafeReply: true });
      f.tables.homework = [{
        id: 'submitted', subject: 'Science', title: 'Submitted worksheet',
        note: 'What is the sum of all angles in a triangle?', status: 'submitted',
        created_at: new Date(now - 8 * 86_400_000).toISOString(),
        due_at: new Date(now - 7 * 86_400_000).toISOString(),
        submitted_at: new Date(now - age).toISOString(),
      }];
      const question = 'What is the sum of all angles in a triangle in Telugu?';
      const result = unitMode
        ? await f.chat.handleMessage(f.studentId, question, { conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science' })
        : await f.chat.handleQuickMessage(f.studentId, question);
      if (unitMode) await f.backgroundDone.promise;
      assert.equal(f.prompts[0][0].content.includes('Do NOT solve this specific problem'), age < hour);
      assert.equal(/180/.test(result.reply), age >= hour);
    }
  }
});

test('the latest resubmission time wins over an older database submission in both attempt and local records', async () => {
  const now = Date.now();
  for (const source of ['attempt', 'local']) {
    const f = fixture();
    f.tables.homework = [{
      id: 'resubmitted', subject: 'Science', title: 'Worksheet', note: 'Describe the function of a leaf',
      status: 'submitted', submitted_at: new Date(now - 7 * 86_400_000).toISOString(),
    }];
    if (source === 'attempt') f.tables.homework_attempts = [
      { homework_id: 'resubmitted', created_at: new Date(now - 7 * 86_400_000).toISOString() },
      { homework_id: 'resubmitted', created_at: new Date(now - 60_000).toISOString() },
    ];
    else f.feed.listHomeworkForStudent = () => [{
      ...f.tables.homework[0], status: 'resubmitted', submitted_at: new Date(now - 60_000).toISOString(),
    }];
    await f.chat.handleQuickMessage(f.studentId, 'Describe the function of a leaf in Telugu');
    assert.match(f.prompts[0][0].content, /Do NOT solve this specific problem/);
  }
});

test('a submitted flag without a verifiable submission time produces an explicit error, not an indefinite homework refusal', async () => {
  const f = fixture();
  f.tables.homework = [{
    id: 'missing-time', subject: 'Science', title: 'Worksheet', note: 'Describe the function of a leaf',
    status: 'submitted', created_at: new Date(Date.now() - 7 * 86_400_000).toISOString(),
  }];
  await assert.rejects(f.chat.handleQuickMessage(f.studentId, 'Explain leaves in Telugu'), /could not verify when this homework was submitted/);
  assert.equal(f.prompts.length, 0);
});

test('Rational Numbers uses the same written question for Telugu, Malayalam and every supported speech language', async () => {
  const explanation = 'Rational numbers can be written as p/q, where p and q are integers and q is not zero.';
  const f = fixture({ reply: explanation });
  f.tables.lessons = [{ id: 'lesson', title: 'Rational Numbers', subject: 'Mathematics' }];
  f.tables.lesson_chunks = [{ id: 'rational', lesson_id: 'lesson', chunk_text: explanation, embedding: [1, 0] }];
  f.tables.homework = [];
  f.auth.listClassTeachers = async () => [{ id: 'maths-teacher', name: 'Maths teacher', subject: 'Mathematics' }];
  const recentMessages = [
    { role: 'user', content: 'explain me rational numbers in Telugu' },
    { role: 'assistant', content: explanation },
  ];
  let writtenReply: string | undefined;
  for (const [code, name] of SAM_LANGUAGES) {
    const start = f.prompts.length;
    const result = await f.chat.handleQuickMessage(f.studentId, `explain me rational numbers in ${name}`, { recentMessages });
    const modelMessages = f.prompts[start];
    assert.equal(modelMessages[modelMessages.length - 1].content, 'explain me rational numbers');
    assert.equal(modelMessages[1].content, 'explain me rational numbers');
    if (writtenReply === undefined) writtenReply = result.reply;
    assert.equal(result.reply, writtenReply);
    assert.match(result.reply, /Rational numbers can be written as p\/q/);
    assert('speechLanguage' in result);
    assert.equal(result.speechLanguage, code === 'en' ? 'en-US' : `${code}-IN`);
    assert.deepEqual(result.subjects, ['Mathematics'], 'The speech language does not need to be an enrolled subject');
  }
});

test('language-subject requests retain the requested writing language in Home and Unit Sam', async () => {
  for (const unitMode of [false, true]) {
    const f = fixture({ reply: 'ഈ കവിതയിലെ ആശയം മനസ്സിലാക്കാം.' });
    f.tables.lessons = [{ id: 'lesson', title: 'Poetry', subject: 'Malayalam' }];
    f.tables.lesson_chunks = [{ id: 'poem', lesson_id: 'lesson', chunk_text: 'ഈ കവിതയിലെ ആശയം മനസ്സിലാക്കാം.', embedding: [1, 0] }];
    f.tables.homework = [];
    f.auth.listClassTeachers = async () => [{ id: 'language-teacher', name: 'Language teacher', subject: 'Malayalam' }];
    const message = 'Explain this poem in Malayalam';
    const result = unitMode
      ? await f.chat.handleMessage(f.studentId, message, { conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Malayalam' })
      : await f.chat.handleQuickMessage(f.studentId, message);
    if (unitMode) await f.backgroundDone.promise;
    const modelMessages = f.prompts[0];
    assert.equal(modelMessages[modelMessages.length - 1].content, message);
    assert('speechLanguage' in result && 'speechSubject' in result);
    assert.equal(result.speechLanguage, 'ml-IN');
    assert.equal(result.speechSubject, 'Malayalam');
  }
});

test('a named Mathematics Unit is not crowded out by stronger English excerpts when requesting regional speech', async () => {
  const explanation = 'Rational numbers can be written as p/q, where p and q are integers and q is not zero.';
  const f = fixture({ reply: explanation });
  f.tables.lessons = [
    { id: 'lesson', title: 'Rational Numbers', subject: 'Mathematics' },
    { id: 'english', title: 'A Christmas Gift', subject: 'English' },
  ];
  f.tables.lesson_class_visibility = [
    { lesson_id: 'lesson', class_name: 'Class 8', is_visible: true },
    { lesson_id: 'english', class_name: 'Class 8', is_visible: true },
  ];
  f.tables.lesson_chunks = [
    { id: 'rational', lesson_id: 'lesson', chunk_text: explanation, embedding: [0, 1] },
    ...Array.from({ length: 15 }, (_, index) => ({
      id: `english-${index}`, lesson_id: 'english', chunk_text: 'The gift is a surprise for the family.', embedding: [1, 0],
    })),
  ];
  f.tables.homework = [];
  f.auth.listClassTeachers = async () => [
    { id: 'maths-teacher', name: 'Maths teacher', subject: 'Mathematics' },
    { id: 'english-teacher', name: 'English teacher', subject: 'English' },
  ];
  for (const message of ['explain me rational numbers in telugu ?', 'explain me rational numbers in malayalam']) {
    const start = f.prompts.length;
    const result = await f.chat.handleQuickMessage(f.studentId, message);
    assert.match(f.prompts[start][0].content, /Rational numbers can be written as p\/q/);
    assert('speechSubject' in result && 'speechLanguage' in result);
    assert.equal(result.speechSubject, 'Mathematics');
    assert.equal(result.speechLanguage, message.includes('malayalam') ? 'ml-IN' : 'te-IN');
    assert.match(result.reply, /Rational numbers can be written as p\/q/);
  }
});

function samRecordFixture(f: ReturnType<typeof fixture>, opts: { coachState?: unknown; verdict?: { correct: boolean; concept: string } | null } = {}) {
  const unit = { key: 'id:lesson', lessonId: 'lesson', title: 'Plants', subject: 'Science', percent: 40, homeworkId: 'hw-plants',
    homeworkTitle: 'Plant worksheet', gradedAt: 1, feedback: 'Missed the steps of photosynthesis.' };
  const next = { ...unit, key: 'id:fractions', lessonId: 'fractions', title: 'Fractions', subject: 'Mathematics', percent: 50, homeworkId: 'hw-fractions' };
  const record = {
    text: '- Science: Plant worksheet (Unit: Plants) — 40%; teacher feedback: "Missed the steps of photosynthesis."\nClass leaderboard (Quarterly): rank 7 of 30 with 61%.',
    units: [unit, next], weakUnits: [unit, next], weakSubjects: ['Science'], strongSubjects: [], coach: [],
  };
  const remembered: unknown[] = [];
  const insights = {
    studentRecordWithin: async () => record,
    coachStateFor: () => opts.coachState ?? null,
    evaluateCheckAnswer: async () => opts.verdict ?? null,
    rememberCoachState: (_id: string, state: unknown) => { remembered.push(state); },
  };
  Object.defineProperty(f.chat, 'insights', { value: insights });
  return { record, remembered };
}

test('Home Sam analyses strengths and weaknesses from the student record instead of a template or refusal', async () => {
  const f = fixture({ reply: 'Your weakest Unit is Plants (40%). Leaves use sunlight to make food. What do leaves need?' });
  f.tables.homework = [];
  samRecordFixture(f);
  const result = await f.chat.handleQuickMessage(f.studentId, 'How am I doing? What are my weaknesses?');
  assert.match(result.reply, /weakest Unit is Plants/);
  assert.match(f.prompts[0][0].content, /STUDENT RECORD RULE/);
  assert.match(f.prompts[0][0].content, /rank 7 of 30/);
  assert.deepEqual(result.followups[0], 'Train me on Plants');

  const training = fixture();
  training.tables.homework = [];
  samRecordFixture(training);
  await training.chat.handleQuickMessage(training.studentId, 'Train me on my weak areas');
  assert.match(training.embeddingTexts[0], /Science Plants/);
});

test('Home Sam answers own-record questions even when the material check refuses them', async () => {
  const f = fixture();
  f.tables.homework = [];
  samRecordFixture(f);
  f.llm.query = async (input) => {
    f.prompts.push(input as Array<{ role: string; content: string }>);
    return String((input[0] as { content?: string })?.content ?? input).includes('CLASS MATERIALS') ? 'OUT_OF_SCOPE' : 'You are rank 7 of 30 with 61%.';
  };
  const result = await f.chat.handleQuickMessage(f.studentId, 'What is my position in class?');
  assert.equal(result.reply.startsWith('You are rank 7 of 30'), true);
  const offTopic = await f.chat.handleQuickMessage(f.studentId, 'Who won the football world cup?');
  assert.match(offTopic.reply, /isn't covered in your class lessons/);
});

test('Unit Sam coaches a weak homework Unit and records verified check answers', async () => {
  const f = fixture();
  f.tables.homework = [];
  const { remembered } = samRecordFixture(f, { verdict: { correct: true, concept: 'photosynthesis' } });
  await f.chat.handleMessage(f.studentId, 'Roots absorb water', {
    conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  });
  await f.backgroundDone.promise;
  const prompt = f.prompts[0][0].content;
  assert.match(prompt, /STUDENT PERFORMANCE FOR THIS UNIT/);
  assert.match(prompt, /"Plant worksheet" scored 40%; teacher feedback: "Missed the steps of photosynthesis\."/);
  assert.match(prompt, /WEAK UNIT/);
  assert.match(prompt, /Mathematics → Fractions/);
  const aiRow = f.writes.filter((write) => write.table === 'messages').flatMap((write) => write.rows).find((row) => row.role === 'ai');
  const coach = (aiRow?.message_metadata as { samCoach?: { correct: number; homeworkId: string } })?.samCoach;
  assert.equal(coach?.correct, 1);
  assert.equal(coach?.homeworkId, 'hw-plants');
  assert.equal(remembered.length, 1);
});

test('Unit Sam moves a mastered student to the next weak Unit and keeps locked homework protected', async () => {
  const f = fixture();
  f.tables.homework = [];
  samRecordFixture(f, { coachState: { lessonId: 'lesson', lessonTitle: 'Plants', subject: 'Science', homeworkId: 'hw-plants', correct: 4,
    attempts: 5, recent: [true, true, true, false, true], mastered: true, masteredAt: '2025-03-01T00:00:00.000Z', updatedAt: '2025-03-01T00:00:00.000Z' } });
  await f.chat.handleMessage(f.studentId, 'Hi Sam', { conversationId: f.conversationId, lessonId: 'lesson', lessonSubject: 'Science' });
  await f.backgroundDone.promise;
  assert.match(f.prompts[0][0].content, /MASTERED with Sam on 2025-03-01/);
  assert.match(f.prompts[0][0].content, /recommend training the next weak Unit — Mathematics → Fractions/);

  const locked = fixture();
  samRecordFixture(locked);
  await locked.chat.handleMessage(locked.studentId, 'Describe the function of a leaf', {
    conversationId: locked.conversationId, lessonId: 'lesson', lessonSubject: 'Science',
  });
  await locked.backgroundDone.promise;
  assert.match(locked.prompts[0][0].content, /Do NOT solve this specific problem/);
  assert.doesNotMatch(locked.prompts[0][0].content, /STUDENT PERFORMANCE FOR THIS UNIT/);
});
