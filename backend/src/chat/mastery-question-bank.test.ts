import assert from 'node:assert/strict';
import test from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import type { SupabaseService } from '../supabase.service';
import type { LlmService } from '../llm/llm.service';
import type { QuestionBankItem } from '../curriculum/question-bank';
import {
  questionBankEntry, questionBankIdle, questionBankKey, questionBankPreparing, questionBankStory, questionBankView, questionStems,
  readQuestionBankOverlay, shortlistQuestions, warmQuestionBanks,
} from './mastery-question-bank';

type Row = Record<string, unknown>;

function memoryDb(tables: Record<string, Row[]>, options: { missing?: string[]; unique?: Record<string, string[]> } = {}) {
  const { missing = [], unique = {} } = options;
  const inserts: Record<string, number> = {};
  const db = { client: { from(table: string) {
    let rows = tables[table] ?? [];
    let failure: { code: string; message: string } | null = missing.includes(table) ? { code: '42P01', message: 'relation does not exist' } : null;
    const query = {
      select: () => query,
      order: () => query,
      eq(key: string, value: unknown) { rows = rows.filter((row) => row[key] === value); return query; },
      range(from: number, to: number) { rows = rows.slice(from, to + 1); return query; },
      limit(size: number) { rows = rows.slice(0, size); return query; },
      insert(entries: Row[]) {
        inserts[table] = (inserts[table] ?? 0) + 1;
        const columns = unique[table];
        if (!failure && columns && entries.some((entry) => (tables[table] ?? []).some((row) => columns.every((column) => row[column] === entry[column])))) {
          failure = { code: '23505', message: 'duplicate key' };
        }
        if (!failure) {
          tables[table] ??= [];
          tables[table].push(...entries);
          rows = entries;
        }
        return query;
      },
      then: (resolve: (result: object) => void) => resolve({ data: failure ? null : rows, error: failure }),
    };
    return query;
  } } } as unknown as SupabaseService;
  return { db, inserts, tables };
}

const concepts = [{ title: 'Ohm’s law', teach: 'Voltage equals current times resistance.' }, { title: 'Series circuits', teach: 'Current is the same everywhere.' },
  { title: 'Power', teach: 'Power is voltage times current.' }];
const unit = (id: string, subject = 'Physics') => ({ id, title: 'Circuits', subject, class_name: 'Class 10' });
const item = (id: string, question: string, extra: Row = {}) => ({ id, bank_id: 'b1', item_index: Number(id.replace(/\D/g, '')) || 0, page_number: 1, question, answer: null, marks: 2, ...extra });

function world(unitId: string, bankItems: Row[], options: Parameters<typeof memoryDb>[1] = {}) {
  return memoryDb({
    lesson_chunks: [{ id: 'c1', lesson_id: unitId, document_id: 'd', page_number: 1, chunk_index: 0, chunk_text: 'Ohm’s law links voltage, current and resistance in circuits.' }],
    curriculum_question_bank_items: bankItems,
    unit_question_bank_plans: [], unit_question_bank_stories: [],
  }, { unique: { unit_question_bank_plans: ['lesson_id', 'bank_id', 'concept_key'], unit_question_bank_stories: ['lesson_id', 'item_id', 'source_hash'] }, ...options });
}

// The placement call puts "Ohm" questions under concept 1, "series" under concept 2 and everything else outside the Unit (0).
function fakeLlm(overrides: { coaching?: (input: { questions: Array<{ id: number; text: string }> }) => object; fail?: boolean; story?: () => object } = {}) {
  const calls = { placement: 0, coaching: 0, story: 0 };
  const llm = { async query(messages: Array<{ content: string }>) {
    const system = messages[0].content;
    const input = JSON.parse(messages[1].content);
    if (overrides.fail) throw new Error('model unavailable');
    if (system.includes('QUESTION BANK PLACEMENT')) {
      calls.placement++;
      return JSON.stringify({ assignments: input.questions.map(({ id, text }: { id: number; text: string }) =>
        ({ id, concept: /ohm/i.test(text) ? 1 : /series/i.test(text) ? 2 : 0 })) });
    }
    if (system.includes('QUESTION BANK COACHING')) {
      calls.coaching++;
      return JSON.stringify(overrides.coaching ? overrides.coaching(input) : { items: input.questions.map(({ id, text }: { id: number; text: string }) => /mystery/i.test(text)
        ? { id, answerable: false, answer: '', steps: [], remember: '', keywords: [] }
        : { id, answerable: true, answer: `Answer to ${text}`, steps: ['Name the quantities.', 'Write the relation.'], remember: 'V I R triangle.', keywords: ['voltage'] }) });
    }
    if (system.includes('QUESTION STORY')) {
      calls.story++;
      return JSON.stringify(overrides.story ? overrides.story() : { title: 'The busy road', paragraphs: ['Cars are current.', 'Narrow roads resist.', 'So less flows.'], takeaway: 'More resistance, less current.' });
    }
    throw new Error('unexpected prompt');
  } } as unknown as LlmService;
  return { llm, calls };
}

const silently = async <T>(run: () => Promise<T>) => {
  const warn = console.warn;
  console.warn = () => undefined;
  try { return await run(); } finally { console.warn = warn; }
};

test('question stems ignore filler words and treat plurals and inflections alike', () => {
  assert.deepEqual([...questionStems('Explain the resistances of resistors')].sort(), ['resist']);
  assert.equal(questionStems('What is the').size, 0);
  assert(questionStems('Voltage, currents').has('curren'));
});

test('a small bank goes to the model whole while a large bank is narrowed to the Unit vocabulary', () => {
  const small = [item('q1', 'Anything at all?')] as unknown as QuestionBankItem[];
  assert.equal(shortlistQuestions(small, 'unrelated', concepts), small);
  const large = Array.from({ length: 200 }, (_, index) => item(`q${index}`, index % 50 === 0 ? `State Ohm’s law, variant ${index}.` : `Describe the plant cell organelle number ${index}.`)) as unknown as QuestionBankItem[];
  const shortlisted = shortlistQuestions(large, 'Ohm’s law links voltage and current.', concepts);
  assert.equal(shortlisted.length, 4);
  assert(shortlisted.every((entry) => /Ohm/.test(entry.question)));
  assert.equal(shortlistQuestions(large, 'nothing shared', [{ title: 'zzz' }]).length, 0);
});

test('the overlay key changes only when the student-facing concept titles change', () => {
  assert.equal(questionBankKey(concepts), questionBankKey(concepts.map((concept) => ({ ...concept, teach: 'changed' }))));
  assert.notEqual(questionBankKey(concepts), questionBankKey([...concepts].reverse()));
});

test('questions are placed under the concept they need, prepared in the background, saved once and then served from the cache', async () => {
  const { db, inserts, tables } = world('u-ready', [
    item('q1', 'State Ohm’s law.'), item('q2', 'Why does current stay the same in a series circuit?'),
    item('q3', 'Name the capital of France.'), item('q4', 'Mystery question about Ohm’s law resistance?'),
  ]);
  const { llm, calls } = fakeLlm();
  const first = await questionBankView(db, llm, unit('u-ready'), concepts, 0, [{ id: 'b1' }]);
  assert.deepEqual([first?.status, first?.message, first?.items], ['preparing', questionBankPreparing, []]);
  assert.equal((await questionBankView(db, llm, unit('u-ready'), concepts, 0, [{ id: 'b1' }]))?.status, 'preparing', 'concurrent readers wait for the same job');
  await questionBankIdle();

  const ohm = await questionBankView(db, llm, unit('u-ready'), concepts, 0, [{ id: 'b1' }]);
  assert.equal(ohm?.status, 'ready');
  assert.deepEqual(ohm?.items.map((entry) => entry.id), ['q1'], 'the unanswerable question is not shown');
  assert.deepEqual(ohm?.items[0], {
    id: 'q1', question: 'State Ohm’s law.', marks: 2, answer: 'Answer to State Ohm’s law.',
    steps: ['Name the quantities.', 'Write the relation.'], remember: 'V I R triangle.', keywords: ['voltage'],
  });
  const series = await questionBankView(db, llm, unit('u-ready'), concepts, 1, [{ id: 'b1' }]);
  assert.deepEqual(series?.items.map((entry) => entry.id), ['q2']);
  assert.equal(await questionBankView(db, llm, unit('u-ready'), concepts, 2, [{ id: 'b1' }]), undefined, 'a concept without questions shows nothing');
  assert.equal(JSON.stringify(tables.unit_question_bank_plans).includes('France'), false, 'questions outside the Unit are dropped');
  assert.equal(inserts.unit_question_bank_plans, 1);
  const before = { ...calls };
  await questionBankView(db, llm, unit('u-ready'), concepts, 0, [{ id: 'b1' }]);
  assert.deepEqual(calls, before, 'cached overlays never call the model again');
});

test('a bank linked to this Unit keeps every question, placing off-concept ones under the closest concept', async () => {
  const { db, tables } = world('u-linked', [item('q1', 'State Ohm’s law.'), item('q3', 'Construct a square of area 7cm².')]);
  tables.curriculum_question_bank_units = [{ bank_id: 'b1', lesson_id: 'u-linked' }];
  const systems: string[] = [];
  const llm = { async query(messages: Array<{ content: string }>) {
    const system = messages[0].content;
    const input = JSON.parse(messages[1].content);
    systems.push(system);
    if (system.includes('QUESTION BANK PLACEMENT')) {
      // Only a corrected retry moves the off-concept question out of 0.
      const retry = system.includes('FORMAT CORRECTION');
      return JSON.stringify({ assignments: input.questions.map(({ id, text }: { id: number; text: string }) => ({ id, concept: /ohm/i.test(text) ? 1 : retry ? 3 : 0 })) });
    }
    return JSON.stringify({ items: input.questions.map(({ id }: { id: number }) =>
      ({ id, answerable: true, answer: 'Method answer.', steps: ['Use the result.', 'Apply it.'], remember: 'Hook.', keywords: ['area'] })) });
  } } as unknown as LlmService;
  await warmQuestionBanks(db, llm, unit('u-linked'), concepts, [{ id: 'b1' }]);
  await questionBankIdle();
  assert.match(systems[0], /Never use concept 0/);
  assert.match(systems.find((system) => system.includes('QUESTION BANK COACHING')) ?? '', /read from the figure/);
  assert.deepEqual((await questionBankView(db, llm, unit('u-linked'), concepts, 2, [{ id: 'b1' }]))?.items.map((entry) => entry.id), ['q3']);
});

test('banks that repeat a question show it once and a bank that is still preparing keeps the concept in the preparing state', async () => {
  const { db, tables } = world('u-merge', [item('q1', 'State Ohm’s law.'), item('q9', 'State  Ohm’s law!', { bank_id: 'b2' })]);
  const { llm } = fakeLlm();
  await silently(async () => {
    await warmQuestionBanks(db, llm, unit('u-merge'), concepts, [{ id: 'b1' }, { id: 'b2' }]);
    await questionBankIdle();
  });
  const merged = await questionBankView(db, llm, unit('u-merge'), concepts, 0, [{ id: 'b1' }, { id: 'b2' }]);
  assert.deepEqual(merged?.items.map((entry) => entry.id), ['q1']);
  assert.equal(tables.unit_question_bank_plans.length, 2);
  tables.unit_question_bank_plans.length = 0;
  assert.equal((await questionBankView(db, llm, unit('u-merge'), concepts, 0, [{ id: 'b1' }]))?.status, 'preparing');
  await questionBankIdle();
});

test('a failing model never blocks the Mastery Path: the concept shows no questions and the failure is not retried immediately', async () => {
  const { db } = world('u-fail', [item('q1', 'State Ohm’s law.')]);
  const { llm, calls } = fakeLlm({ fail: true });
  await silently(async () => {
    assert.equal((await questionBankView(db, llm, unit('u-fail'), concepts, 0, [{ id: 'b1' }]))?.status, 'preparing');
    await questionBankIdle();
    assert.equal(await questionBankView(db, llm, unit('u-fail'), concepts, 0, [{ id: 'b1' }]), undefined);
    assert.equal(await questionBankView(db, llm, unit('u-fail'), concepts, 0, [{ id: 'b1' }]), undefined);
  });
  assert.equal(calls.placement, 0);
});

test('a Unit without readable material, or whose language does not match the subject, ends with no questions rather than wrong ones', async () => {
  const empty = memoryDb({ lesson_chunks: [], curriculum_question_bank_items: [item('q1', 'State Ohm’s law.')], unit_question_bank_plans: [] });
  const { llm } = fakeLlm();
  await silently(async () => {
    await questionBankView(empty.db, llm, unit('u-empty'), concepts, 0, [{ id: 'b1' }]);
    await questionBankIdle();
    assert.equal(await questionBankView(empty.db, llm, unit('u-empty'), concepts, 0, [{ id: 'b1' }]), undefined);
  });
  const hindi = world('u-hindi', [item('q1', 'State Ohm’s law.')]);
  const english = fakeLlm();
  await silently(async () => {
    await questionBankView(hindi.db, english.llm, unit('u-hindi', 'Hindi'), concepts, 0, [{ id: 'b1' }]);
    await questionBankIdle();
    assert.equal(await questionBankView(hindi.db, english.llm, unit('u-hindi', 'Hindi'), concepts, 0, [{ id: 'b1' }]), undefined);
  });
  assert.equal(hindi.tables.unit_question_bank_plans.length, 0);
});

test('a database without the overlay tables is tolerated by warm-up and reported as unavailable to readers', async () => {
  const { db } = world('u-missing', [item('q1', 'State Ohm’s law.')], { missing: ['unit_question_bank_plans'] });
  const { llm, calls } = fakeLlm();
  await silently(() => warmQuestionBanks(db, llm, unit('u-missing'), concepts, [{ id: 'b1' }]));
  await assert.rejects(readQuestionBankOverlay(db, 'u-missing', 'b1', concepts), ServiceUnavailableException);
  assert.equal(calls.placement, 0);
});

test('stored overlays are sanitised when read back', async () => {
  const { db, tables } = world('u-clean', []);
  tables.unit_question_bank_plans.push({ lesson_id: 'u-clean', bank_id: 'b1', concept_key: questionBankKey(concepts), plan: { concepts: [
    [{ id: 'ok', question: 'Q?', answer: 'A', steps: ['one', 5, ''], marks: 'x', keywords: ['k', 3] }, { id: 'no-steps', question: 'Q2?', answer: 'A', steps: [] }, { question: 'No id', answer: 'A', steps: ['s'] }],
  ] } });
  const overlay = await readQuestionBankOverlay(db, 'u-clean', 'b1', concepts);
  assert.equal(overlay?.concepts.length, 3);
  assert.deepEqual(overlay?.concepts[0], [{ id: 'ok', question: 'Q?', marks: null, steps: ['one'], answer: 'A', remember: '', keywords: ['k'] }]);
  assert.equal(await readQuestionBankOverlay(db, 'other-unit', 'b1', concepts), undefined);
});

test('a story can only be requested for a question the student has already reached', async () => {
  const { db } = world('u-entry', [item('q1', 'State Ohm’s law.'), item('q2', 'Why does current stay the same in a series circuit?')]);
  const { llm } = fakeLlm();
  await questionBankView(db, llm, unit('u-entry'), concepts, 0, [{ id: 'b1' }]);
  await questionBankIdle();
  const banks = [{ id: 'b1' }];
  assert.equal((await questionBankEntry(db, unit('u-entry'), concepts, 0, banks, 'q1'))?.concept, 'Ohm’s law');
  assert.equal(await questionBankEntry(db, unit('u-entry'), concepts, 0, banks, 'q2'), undefined, 'a later concept is not reachable yet');
  assert.equal((await questionBankEntry(db, unit('u-entry'), concepts, 1, banks, 'q2'))?.concept, 'Series circuits');
  assert.equal(await questionBankEntry(db, unit('u-entry'), concepts, 2, banks, 'not-a-question'), undefined);
  assert.equal(await questionBankEntry(db, unit('other-unit'), concepts, 2, banks, 'q1'), undefined, 'another Unit has no such overlay');
  assert.equal(await questionBankEntry(db, unit('u-entry'), concepts, 2, [], 'q1'), undefined);
});

const entry = { id: 'q1', question: 'State Ohm’s law.', marks: 2, steps: ['Name them.', 'Relate them.'], answer: 'V is proportional to I.', remember: 'Triangle.', keywords: [] };

test('stories are generated once per question, shared by concurrent readers and then served from the cache', async () => {
  const { db, inserts } = world('u-story', []);
  const { llm, calls } = fakeLlm();
  const [one, two] = await Promise.all([questionBankStory(db, llm, unit('u-story'), 'Ohm’s law', entry), questionBankStory(db, llm, unit('u-story'), 'Ohm’s law', entry)]);
  assert.deepEqual(one, two);
  assert.deepEqual([one.itemId, one.title, one.paragraphs.length, one.takeaway], ['q1', 'The busy road', 3, 'More resistance, less current.']);
  assert.equal(calls.story, 1);
  await questionBankStory(db, llm, unit('u-story'), 'Ohm’s law', entry);
  assert.equal(calls.story, 1);
  assert.equal(inserts.unit_question_bank_stories, 1);
  await questionBankStory(db, llm, unit('u-story'), 'Ohm’s law', { ...entry, answer: 'A new answer.' });
  assert.equal(calls.story, 2, 'a changed answer is a new story');
});

test('a story that is too short is corrected, and a story in the wrong language is refused', async () => {
  const { db } = world('u-short', []);
  let attempts = 0;
  const { llm } = fakeLlm({ story: () => ++attempts === 1 ? { title: 'Tiny', paragraphs: ['Only one.'], takeaway: 'Short.' }
    : { title: 'Road', paragraphs: ['One.', 'Two.', 'Three.'], takeaway: 'Done.' } });
  assert.equal((await questionBankStory(db, llm, unit('u-short'), 'Ohm’s law', entry)).paragraphs.length, 3);
  assert.equal(attempts, 2);
  const hindi = world('u-wrong', []);
  await assert.rejects(questionBankStory(hindi.db, fakeLlm().llm, unit('u-wrong', 'Hindi'), 'Ohm’s law', entry), /Wrong language/);
  assert.equal(hindi.tables.unit_question_bank_stories.length, 0);
});
