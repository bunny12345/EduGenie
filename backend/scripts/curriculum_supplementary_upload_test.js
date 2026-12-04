// Run with: TS_NODE_TRANSPILE_ONLY=1 node --test -r ts-node/register scripts/curriculum_supplementary_upload_test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'node-fetch') return { __esModule: true, default: async () => { throw new Error('Live networking is forbidden in supplementary upload tests'); } };
  return originalLoad.call(this, request, parent, isMain);
};
const { FlashcardsService } = require('../src/games/flashcards.service');
const { QuizRushService } = require('../src/games/quiz-rush.service');
const { CurriculumService } = require('../src/curriculum/curriculum.service');
Module._load = originalLoad;

const configs = [
  { name: 'flashcards', Service: FlashcardsService, table: 'flashcards', decks: 'flashcard_decks', count: 'card_count', text: 'front' },
  { name: 'Quiz Rush', Service: QuizRushService, table: 'quiz_questions', decks: 'quiz_decks', count: 'question_count', text: 'question' },
];

function fixture(config) {
  const { table, decks, count, text, Service } = config;
  const lesson = { id: 'lesson-1', teacher_id: 'teacher-1', subject: 'Mathematics', class_name: 'Class 8', title: 'Rational Numbers', order_index: 1 };
  const deck = {
    id: 'deck-1', lesson_id: lesson.id, subject_key: 'mathematics', class_name: 'Class 8',
    chapter_title: 'Rational Numbers', deck_key: 'original-key', [count]: 1,
  };
  const oldItem = { id: 'old-item', deck_id: deck.id, [text]: 'What is a rational number?', order_index: 7 };
  const tables = {
    lessons: [lesson], [decks]: [deck], [table]: [oldItem],
    lesson_chunks: [
      { id: 'textbook-chunk', lesson_id: lesson.id, document_id: 'textbook', chunk_text: 'ORIGINAL_TEXTBOOK_ONLY', chunk_index: 0 },
      { id: 'new-chunk', lesson_id: lesson.id, document_id: 'question-bank', chunk_text: 'NEW_QUESTION_BANK_ONLY', chunk_index: 0 },
      { id: 'another-chunk', lesson_id: lesson.id, document_id: 'second-bank', chunk_text: 'SECOND_QUESTION_BANK_ONLY', chunk_index: 0 },
      { id: 'foreign-chunk', lesson_id: 'other-lesson', document_id: 'question-bank', chunk_text: 'OTHER_UNIT_MUST_NOT_LEAK', chunk_index: 0 },
    ],
    flashcard_progress: [{ id: 'review', flashcard_id: 'old-item', student_id: 'student', box: 4, review_count: 12, due_at: '2027-01-01' }],
    flashcard_chapter_completions: [{ id: 'completion', deck_id: deck.id, student_id: 'student' }],
    chapter_growth: [{ id: 'mastery', stage_index: 7, milestones: { month_retention: true } }],
    orchard_reviews: [{ id: 'retention', passed: true }],
    game_sessions: [{ id: 'session', score: 9 }],
  };
  const writes = [];
  const prompts = [];
  let failure;
  let response = (question) => ({
    front: question, back: 'An answer', question, options: ['A', 'B', 'C', 'D'], correctIndex: 0,
  });
  let generated = [response('  WHAT is a rational number ?  '), response('Add 1/2 and 1/3?'), response('add 1/2 and 1/3!')];
  const db = { client: { from(tableName) {
    const filters = [];
    let operation = 'select';
    let payload;
    let start = 0;
    let end = Infinity;
    const query = {
      select() { return query; },
      eq(key, value) { filters.push((row) => row[key] === value); return query; },
      order() { return query; },
      range(from, to) { start = from; end = to; return query; },
      limit(count) { end = start + count - 1; return query; },
      insert(rows) { operation = 'insert'; payload = Array.isArray(rows) ? rows : [rows]; return query; },
      update(row) { operation = 'update'; payload = row; return query; },
      delete() { operation = 'delete'; return query; },
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          if (failure?.table === tableName && failure.operation === operation) return { data: null, error: { message: 'Simulated database failure' } };
          const rows = tables[tableName] || (tables[tableName] = []);
          const matches = (row) => filters.every((filter) => filter(row));
          let data = rows.filter(matches);
          if (operation === 'insert') {
            data = payload.map((row) => ({ id: randomUUID(), ...row }));
            rows.push(...data);
          }
          if (operation === 'update') data.forEach((row) => Object.assign(row, payload));
          if (operation === 'delete') {
            tables[tableName] = rows.filter((row) => !matches(row));
            if (tableName === 'flashcards') tables.flashcard_progress = tables.flashcard_progress.filter((p) => !data.some((card) => card.id === p.flashcard_id));
          }
          if (operation !== 'select') writes.push({ table: tableName, operation });
          return { data: data.slice(start, end + 1), error: null };
        }).then(resolve, reject);
      },
    };
    return query;
  } } };
  const llm = { query: async (messages) => {
    prompts.push(messages[1].content);
    await new Promise((resolve) => setImmediate(resolve));
    return typeof generated === 'string' ? generated : JSON.stringify(generated);
  } };
  const orchard = new Proxy({}, { get() { throw new Error('Upload generation must not modify orchard state'); } });
  const service = new Service(db, llm, orchard, {});
  return {
    service, db, tables, writes, prompts, deck, lesson, oldItem, response,
    setGenerated(value) { generated = value; },
    fail(table, operation) { failure = { table, operation }; },
    clearFailure() { failure = undefined; },
  };
}

for (const config of configs) {
  test(`${config.name}: supplementary PDF appends unique items and keeps existing IDs and progress after a unit rename`, async () => {
    const f = fixture(config);
    f.lesson.title = 'Rational Numbers (extra practice)';
    const original = structuredClone(f.oldItem);
    const protectedTables = ['flashcard_progress', 'flashcard_chapter_completions', 'chapter_growth', 'orchard_reviews', 'game_sessions'];
    const before = protectedTables.map((table) => structuredClone(f.tables[table]));
    const result = await f.service.generateForLesson('lesson-1', { documentId: 'question-bank', force: true });
    assert.equal(result.success, true);
    assert.equal(result.deckId, 'deck-1');
    assert.equal(f.tables[config.table].length, 2);
    assert.deepEqual(f.tables[config.table][0], original);
    assert.equal(f.tables[config.table][1].order_index, 8);
    assert.equal(f.deck[config.count], 2);
    assert.equal(f.tables[config.decks].length, 1);
    assert.deepEqual(protectedTables.map((table) => f.tables[table]), before);
    assert.ok(f.prompts[0].includes('NEW_QUESTION_BANK_ONLY'));
    assert.ok(!f.prompts[0].includes('ORIGINAL_TEXTBOOK_ONLY'));
    assert.ok(!f.prompts[0].includes('OTHER_UNIT_MUST_NOT_LEAK'));
    assert.ok(f.writes.every((write) => write.operation !== 'delete'));
    const repeated = await f.service.generateForLesson('lesson-1', { documentId: 'question-bank' });
    assert.equal(repeated.skipped, true);
    assert.equal(f.tables[config.table].length, 2);
  });

  test(`${config.name}: simultaneous uploads deduplicate against the latest saved deck`, async () => {
    const f = fixture(config);
    await Promise.all([
      f.service.generateForLesson('lesson-1', { documentId: 'question-bank' }),
      f.service.generateForLesson('lesson-1', { documentId: 'second-bank' }),
    ]);
    assert.equal(f.tables[config.table].length, 2);
    assert.equal(f.deck[config.count], 2);
    assert.equal(f.prompts.length, 2);
    assert.ok(f.prompts[1].includes('SECOND_QUESTION_BANK_ONLY'));
    assert.equal(f.tables[config.table][0].id, 'old-item');
  });

  test(`${config.name}: empty, failed, or unreadable additions cannot erase studied items`, async () => {
    const f = fixture(config);
    assert.equal((await f.service.generateForLesson('lesson-1', { documentId: 'missing-document' })).reason, 'no-content');
    f.setGenerated('not valid generated content');
    assert.equal((await f.service.generateForLesson('lesson-1', { documentId: 'question-bank' })).reason, 'generation-empty');
    f.setGenerated([f.response('New question?')]);
    f.fail(config.table, 'select');
    await assert.rejects(f.service.generateForLesson('lesson-1', { documentId: 'question-bank' }), /Simulated database failure/);
    f.fail(config.table, 'insert');
    await assert.rejects(f.service.generateForLesson('lesson-1', { documentId: 'question-bank' }), /Simulated database failure/);
    assert.equal(f.tables[config.table].length, 1);
    assert.equal(f.tables.flashcard_progress.length, 1);
    assert.equal(f.deck[config.count], 1);
    f.clearFailure();
    assert.equal((await f.service.generateForLesson('lesson-1', { documentId: 'question-bank' })).success, true);
    assert.equal(f.tables[config.table].length, 2);
  });

  test(`${config.name}: new units still create decks and ordinary reads do not regenerate existing content`, async () => {
    const f = fixture(config);
    f.tables[config.decks] = [];
    f.tables[config.table] = [];
    assert.equal((await f.service.generateForLesson('lesson-1', { documentId: 'question-bank' })).success, true);
    assert.equal(f.tables[config.decks].length, 1);
    assert.equal(f.tables[config.decks][0][config.count], 2);
    assert.equal(f.tables[config.table].length, 2);
    const calls = f.prompts.length;
    assert.equal((await f.service.generateForLesson('lesson-1')).reason, 'already-generated');
    assert.equal(f.prompts.length, calls);
    f.setGenerated([f.response('Explicitly rebuilt question?')]);
    assert.equal((await f.service.generateForLesson('lesson-1', { force: true })).success, true);
    assert.equal(f.tables[config.table].length, 1);
    assert.equal(f.tables[config.table][0][config.text], 'Explicitly rebuilt question?');
    assert.equal(f.tables[config.decks][0][config.count], 1);
  });

  test(`${config.name}: duplicate checks cover every page without collapsing different mathematical signs`, async () => {
    const f = fixture(config);
    f.tables[config.table] = Array.from({ length: 510 }, (_, i) => ({
      id: `item-${i}`, deck_id: 'deck-1', [config.text]: i === 509 ? 'Add 1/2 and 1/3?' : `Question ${i}?`, order_index: i + 1,
    }));
    f.deck[config.count] = 510;
    f.setGenerated([f.response('ADD 1/2 AND 1/3!'), f.response('Add -1/2 and 1/3?')]);
    await f.service.generateForLesson('lesson-1', { documentId: 'question-bank' });
    assert.equal(f.tables[config.table].length, 511);
    assert.equal(f.tables[config.table][510][config.text], 'Add -1/2 and 1/3?');
    assert.equal(f.deck[config.count], 511);
  });
}

test('successful upload wires both generators to the new document without forcing replacement', async (t) => {
  const f = fixture(configs[0]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'academix-supplement-'));
  const file = path.join(dir, 'questions.txt');
  fs.writeFileSync(file, 'Extra rational number practice questions.');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  const calls = [];
  const generator = { generateForLesson: async (lessonId, options) => {
    calls.push({ lessonId, options });
    return { success: true };
  } };
  const curriculum = new CurriculumService(f.db, { embed: async () => [] }, generator, generator, {});
  curriculum.savePdfUpload = () => ({ fullPath: file, fileName: 'questions.txt', relativeUrl: '/uploads/curriculum/questions.txt' });
  const result = await curriculum.uploadLessonDocument({
    teacherId: 'teacher-1', lessonId: 'lesson-1', schoolId: 'school-1',
    fileName: 'questions.txt', mimeType: 'text/plain', data: 'unused-fixture-data',
  });
  assert.equal(result.document.extraction_status, 'completed');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls, Array.from({ length: 2 }, () => ({
    lessonId: 'lesson-1', options: { documentId: result.document.id },
  })));
  assert.equal(f.tables.flashcard_progress.length, 1);
  assert.equal(f.tables.chapter_growth[0].stage_index, 7);
});
