import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseService } from '../supabase.service';
import type { LlmService } from '../llm/llm.service';
import {
  extractQuestionBank, listQuestionBanks, loadBankItems, mergeQuestionBank, questionBankTextPages, questionBankWindows, readQuestionWindow, scopedQuestionBanks,
} from './question-bank';

type Row = Record<string, unknown>;

function memoryDb(tables: Record<string, Row[]>, missing: string[] = []) {
  return { client: { from(table: string) {
    let rows = tables[table] ?? [];
    const query = {
      select: () => query,
      order: () => query,
      eq(key: string, value: unknown) { rows = rows.filter((row) => row[key] === value); return query; },
      in(key: string, values: unknown[]) { rows = rows.filter((row) => values.includes(row[key])); return query; },
      range(from: number, to: number) { rows = rows.slice(from, to + 1); return query; },
      limit(size: number) { rows = rows.slice(0, size); return query; },
      then: (resolve: (result: object) => void) => resolve(missing.includes(table)
        ? { data: null, error: { code: '42P01', message: 'relation does not exist' } } : { data: rows, error: null }),
    };
    return query;
  } } } as unknown as SupabaseService;
}

const page = (pageNumber: number, text: string) => ({ pageNumber, text });
const question = (overrides: Row = {}) => ({ number: '1', question: 'State Ohm’s law with its condition.', answer: '', marks: 0, page: 1, ...overrides });

test('pages are grouped into readable windows and the last page repeats so split questions are read whole', () => {
  const pages = [page(1, 'a'.repeat(40)), page(2, '   '), page(3, 'b'.repeat(40)), page(4, 'c'.repeat(40)), page(5, 'd'.repeat(120))];
  const windows = questionBankWindows(pages, 100);
  assert.deepEqual(windows.map((window) => window.map((entry) => entry.pageNumber)), [[1, 3], [3, 4], [4, 5]]);
  assert.deepEqual(questionBankWindows([page(1, ' ')], 100), []);
});

test('pasted question-bank text is split into numbered readable pages without losing content', () => {
  const text = `${'a'.repeat(12)}\n${'b'.repeat(12)}\n${'c'.repeat(12)}`;
  const pages = questionBankTextPages(text, 16);
  assert.deepEqual(pages.map((entry) => entry.pageNumber), [1, 2, 3]);
  assert.equal(pages.map((entry) => entry.text).join('\n'), text);
});

test('window reads keep real questions only, validate marks and pages, and reject an incomplete reply', () => {
  const pages = [page(4, 'x'), page(5, 'y')];
  const read = readQuestionWindow({
    questions: [
      question({ page: 5, marks: 3, answer: ' V = IR ' }),
      question({ number: '2', question: 'Short?' }),
      question({ number: '3', question: 'Define resistance and give its unit.', marks: -2, page: 99 }),
      null, 'not a row',
    ],
    answerKey: [{ number: '1', answer: 'b' }, { number: '', answer: 'c' }, { number: '2', answer: '' }],
  }, pages);
  assert.equal(read.questions.length, 2);
  assert.deepEqual([read.questions[0].page, read.questions[0].marks, read.questions[0].answer], [5, 3, 'V = IR']);
  assert.deepEqual([read.questions[1].page, read.questions[1].marks], [4, undefined]);
  assert.deepEqual(read.answerKey, [{ number: '1', answer: 'b' }]);
  assert.throws(() => readQuestionWindow({ answerKey: [] }, pages), /incomplete question list/);
});

test('merging removes repeats and uses an answer key only when the question number is unambiguous', () => {
  const pages = [page(1, 'x')];
  const merged = mergeQuestionBank([
    readQuestionWindow({ questions: [question({ number: '1' }), question({ number: '2', question: 'Define resistance and give its unit.' }),
      question({ number: '3', question: 'What is the SI unit of current?' }), question({ number: '3', question: 'Name the instrument that measures current.' })],
    answerKey: [{ number: '1', answer: 'Proportional' }, { number: '3', answer: 'Ampere' }] }, pages),
    readQuestionWindow({ questions: [question({ number: '1', question: 'State  Ohm’s law, with its condition!', marks: 2, answer: 'Printed answer' })],
      answerKey: [{ number: '2', answer: 'Opposition' }, { number: '2', answer: 'Conflicting' }] }, pages),
  ]);
  assert.equal(merged.length, 4);
  const byText = (text: string) => merged.find((entry) => entry.question.includes(text))!;
  assert.deepEqual([byText('Ohm').answer, byText('Ohm').marks], ['Printed answer', 2]);
  assert.equal(byText('resistance').answer, undefined, 'two different key entries for one number are not trusted');
  assert.equal(byText('SI unit').answer, undefined, 'a number shared by two questions is not trusted');
});

function llmReturning(replies: Array<string | Error>) {
  const prompts: string[] = [];
  const llm = { async query(messages: Array<{ content: string }>) {
    prompts.push(messages[0].content);
    const next = replies.shift() ?? replies.at(-1);
    if (next instanceof Error) throw next;
    return next ?? '';
  } } as unknown as LlmService;
  return { llm, prompts };
}

test('extraction reads every window, retries a broken reply once with a correction and merges the result', async () => {
  const pages = [page(1, 'a'.repeat(6000)), page(2, 'b'.repeat(6000))];
  const { llm, prompts } = llmReturning(['not json', JSON.stringify({ questions: [question()], answerKey: [] }),
    JSON.stringify({ questions: [question({ number: '2', question: 'Define resistance and give its unit.', page: 2 })], answerKey: [] })]);
  const questions = await extractQuestionBank(llm, pages, 'Physics');
  assert.equal(questions.length, 2);
  assert(prompts.some((prompt) => prompt.includes('FORMAT CORRECTION')));
});

test('scan-derived windows request omission of illegible and image-dependent questions', async () => {
  const { llm, prompts } = llmReturning([JSON.stringify({ questions: [question()], answerKey: [] })]);
  await extractQuestionBank(llm, [{ pageNumber: 1, text: 'Example scanned material', scanned: true }], 'Mathematics');
  assert.match(prompts[0], /essential information is only in a diagram/);
  const ordinary = llmReturning([JSON.stringify({ questions: [question()], answerKey: [] })]);
  await extractQuestionBank(ordinary.llm, [page(1, 'Ordinary text')], 'Mathematics');
  assert.doesNotMatch(ordinary.prompts[0], /Some pages are transcribed from scans/);
});

test('extraction fails with a clear message when a slice stays unreadable or nothing is a question', async () => {
  await assert.rejects(extractQuestionBank(llmReturning(['nope']).llm, [page(1, 'text')], 'Physics'), /could not read pages 1-1/);
  await assert.rejects(extractQuestionBank(llmReturning([JSON.stringify({ questions: [], answerKey: [] })]).llm, [page(1, 'text')], 'Physics'), /No questions could be found/);
  await assert.rejects(extractQuestionBank(llmReturning(['{}']).llm, [page(1, '  ')], 'Physics'), /No readable text/);
});

const bank = (overrides: Row = {}) => ({
  id: 'b', curriculum_syllabus: null, curriculum_school_id: null, class_name: 'Class 10', subject: 'Physics', file_name: 'bank.pdf',
  status: 'completed', question_count: 5, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...overrides,
});

test('a school sees its own completed banks and its syllabus library banks for that class and subject only', async () => {
  const db = memoryDb({
    schools: [{ id: 'school-a', syllabus: ' CBSE ' }],
    curriculum_question_banks: [
      bank({ id: 'own', curriculum_school_id: 'school-a', subject: 'physics', created_at: '2026-02-01T00:00:00Z' }),
      bank({ id: 'shared', curriculum_syllabus: 'cbse' }),
      bank({ id: 'other-syllabus', curriculum_syllabus: 'icse' }),
      bank({ id: 'other-school', curriculum_school_id: 'school-b' }),
      bank({ id: 'processing', curriculum_syllabus: 'cbse', status: 'processing' }),
      bank({ id: 'failed', curriculum_syllabus: 'cbse', status: 'failed' }),
      bank({ id: 'other-class', curriculum_syllabus: 'cbse', class_name: 'Class 9' }),
      bank({ id: 'other-subject', curriculum_syllabus: 'cbse', subject: 'Chemistry' }),
    ],
  });
  const found = await scopedQuestionBanks(db, { schoolId: 'school-a', className: 'class 10', subject: 'Physics' });
  assert.deepEqual(found.map((entry) => entry.id), ['shared', 'own']);
  assert.deepEqual(await scopedQuestionBanks(db, { className: 'Class 10', subject: 'Physics' }), []);
});

test('a Unit-scoped bank is returned only for its linked Unit; subject-wide banks still apply everywhere', async () => {
  const db = memoryDb({
    schools: [{ id: 'school-a', syllabus: 'CBSE' }],
    curriculum_question_banks: [
      bank({ id: 'wide', curriculum_syllabus: 'cbse' }),
      bank({ id: 'unit-a', curriculum_syllabus: 'cbse' }),
    ],
    curriculum_question_bank_units: [{ bank_id: 'unit-a', lesson_id: 'unit-1' }],
  });
  assert.deepEqual((await scopedQuestionBanks(db, { schoolId: 'school-a', className: 'Class 10', subject: 'Physics', lessonId: 'unit-1' })).map((entry) => entry.id), ['unit-a', 'wide']);
  assert.deepEqual((await scopedQuestionBanks(db, { schoolId: 'school-a', className: 'Class 10', subject: 'Physics', lessonId: 'unit-2' })).map((entry) => entry.id), ['wide']);
});

test('a database without the question-bank tables simply means there is no bank', async () => {
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    const db = memoryDb({ schools: [{ id: 'school-a', syllabus: 'CBSE' }] }, ['curriculum_question_banks']);
    assert.deepEqual(await scopedQuestionBanks(db, { schoolId: 'school-a', className: 'Class 10', subject: 'Physics' }), []);
    assert.deepEqual(await listQuestionBanks(db, { column: 'curriculum_syllabus', value: 'cbse' }), []);
  } finally {
    console.warn = warn;
  }
});

test('a database without Unit scopes still serves legacy whole-subject banks', async () => {
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    const db = memoryDb({
      schools: [{ id: 'school-a', syllabus: 'CBSE' }],
      curriculum_question_banks: [bank({ id: 'wide', curriculum_syllabus: 'cbse' })],
    }, ['curriculum_question_bank_units']);
    assert.deepEqual((await scopedQuestionBanks(db, {
      schoolId: 'school-a', className: 'Class 10', subject: 'Physics', lessonId: 'unit-1',
    })).map((entry) => entry.id), ['wide']);
  } finally {
    console.warn = warn;
  }
});

test('the owner list reports stale processing banks as failed and keeps upload order', async () => {
  const now = Date.parse('2026-01-01T10:00:00Z');
  const db = memoryDb({ curriculum_question_banks: [
    bank({ id: 'late', curriculum_syllabus: 'cbse', created_at: '2026-01-01T09:00:00Z' }),
    bank({ id: 'stuck', curriculum_syllabus: 'cbse', status: 'processing', created_at: '2026-01-01T08:00:00Z', updated_at: '2026-01-01T08:00:00Z' }),
    bank({ id: 'busy', curriculum_syllabus: 'cbse', status: 'processing', created_at: '2026-01-01T09:50:00Z', updated_at: '2026-01-01T09:50:00Z' }),
  ] });
  const listed = await listQuestionBanks(db, { column: 'curriculum_syllabus', value: 'cbse' }, now);
  assert.deepEqual(listed.map((entry) => [entry.id, entry.status]), [['stuck', 'failed'], ['late', 'completed'], ['busy', 'processing']]);
  assert.match(listed[0].errorMessage, /interrupted/);
});

test('the owner list identifies which Unit a bank is attached to', async () => {
  const db = memoryDb({
    curriculum_question_banks: [bank({ id: 'unit-a', curriculum_syllabus: 'cbse' })],
    curriculum_question_bank_units: [{ bank_id: 'unit-a', lesson_id: 'unit-1' }],
  });
  const listed = await listQuestionBanks(db, { column: 'curriculum_syllabus', value: 'cbse' });
  assert.equal(listed[0].unitId, 'unit-1');
});

test('bank items are read in pages until the last short page', async () => {
  const items = Array.from({ length: 1203 }, (_, index) => ({ id: `i${index}`, bank_id: 'b', item_index: index, question: `Question ${index}?` }));
  const db = memoryDb({ curriculum_question_bank_items: [...items, { id: 'x', bank_id: 'other', item_index: 0, question: 'Other?' }] });
  assert.equal((await loadBankItems(db, 'b')).length, 1203);
});

test('a school list includes its usable syllabus banks, and owners can open only PDFs that school or library can use', async () => {
  const { CurriculumService } = await import('./curriculum.service');
  const fs = await import('fs/promises');
  const os = await import('os');
  const path = await import('path');
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const ids = { own: '22222222-2222-4222-8222-222222222222', shared: '33333333-3333-4333-8333-333333333333', other: '44444444-4444-4444-8444-444444444444' };
  const db = memoryDb({
    schools: [{ id: schoolId, syllabus: ' Kerala  State ' }],
    curriculum_question_banks: [
      bank({ id: ids.own, curriculum_school_id: schoolId, file_url: null, created_at: '2026-01-02' }),
      bank({ id: ids.shared, curriculum_syllabus: 'kerala state', file_name: 'Trigonometry - question bank.pdf', file_url: '/owner-curriculum/trig.pdf', created_at: '2026-01-01' }),
      bank({ id: 'failed', curriculum_syllabus: 'kerala state', status: 'failed', created_at: '2026-01-03' }),
      bank({ id: ids.other, curriculum_syllabus: 'cbse', file_url: '/owner-curriculum/other.pdf' }),
    ],
    curriculum_question_bank_units: [],
  });
  const service = Object.assign(Object.create(CurriculumService.prototype), { db });
  const school = { column: 'curriculum_school_id', value: schoolId } as const;
  const listed = await service.listQuestionBanks(school);
  assert.deepEqual(listed.map((row: Row) => [row.id, row.source, row.hasFile]), [[ids.shared, 'shared', true], [ids.own, 'school', false]]);

  const cwd = process.cwd();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'academix-bank-file-'));
  try {
    await fs.mkdir(path.join(directory, 'local-data', 'owner-curriculum'), { recursive: true });
    for (const name of ['trig.pdf', 'other.pdf']) await fs.writeFile(path.join(directory, 'local-data', 'owner-curriculum', name), '%PDF');
    process.chdir(directory);
    const opened = await service.ownerQuestionBankFile(school, ids.shared);
    assert.equal(opened.fileName, 'Trigonometry - question bank.pdf');
    assert.equal(path.basename(opened.filePath), 'trig.pdf');
    assert.equal((await service.ownerQuestionBankFile({ column: 'curriculum_syllabus', value: 'kerala state' }, ids.shared)).fileName, opened.fileName);
    await assert.rejects(service.ownerQuestionBankFile(school, ids.other), /not found/);
    await assert.rejects(service.ownerQuestionBankFile(school, ids.own), /not found/);
    await assert.rejects(service.ownerQuestionBankFile({ column: 'curriculum_syllabus', value: 'kerala state' }, ids.other), /not found/);
  } finally {
    process.chdir(cwd);
    await fs.rm(directory, { recursive: true, force: true });
  }
});
