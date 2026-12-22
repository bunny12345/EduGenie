import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseService } from '../supabase.service';
import { assertManagedUnitAccess, managedSchoolUnits, visibleManagedDecks } from './curriculum-scope';

function fixture() {
  const schools = [{ id: 'a', syllabus: ' CBSE ' }, { id: 'b', syllabus: 'CBSE' }, { id: 'c', syllabus: 'ICSE' }];
  const base = { subject: 'Mathematics', title: 'Fractions', class_name: 'Class 6', is_active: true, order_index: 1 };
  const shared = { ...base, id: 'shared', curriculum_syllabus: 'cbse' };
  const extra = { ...base, id: 'extra', curriculum_school_id: 'a', subject: 'Computing' };
  const hidden: { school_id: string; lesson_id: string }[] = [];
  const templates: object[] = [];
  const tables: Record<string, object[]> = {
    schools, lessons: [shared, extra], school_curriculum_hidden_units: hidden,
    lesson_chunks: [shared, extra].map(({ id }) => ({
      id, lesson_id: id, document_id: id, page_number: 1, chunk_text: 'A fraction represents part of a whole.',
    })),
    lesson_documents: [shared, extra].map(({ id }) => ({ id, lesson_id: id, file_name: `${id}.pdf` })),
    unit_mastery_templates: templates,
  };
  for (let page = 2; page <= 25; page++) {
    tables.lesson_chunks.push({
      id: `shared-${page}`, lesson_id: 'shared', document_id: 'shared', page_number: page,
      chunk_text: `Fraction practice on page ${page}.`,
    });
  }
  const db = { client: { from(table: string) {
    let rows = tables[table];
    const query = {
      select: () => query,
      order: () => query,
      range(from: number, to: number) { rows = rows.slice(from, to + 1); return query; },
      insert: (entries: object[]) => {
        tables[table].push(...entries);
        rows = entries;
        return query;
      },
      eq(key: string, value: unknown) {
        rows = rows.filter((row) => Reflect.get(row, key) === value);
        return query;
      },
      limit: (size: number) => ({ data: rows.slice(0, size) }),
      then: (resolve: (result: { data: object[] }) => void) => resolve({ data: rows }),
    };
    return query;
  } } } as unknown as SupabaseService;
  return { db, schools, shared, extra, hidden, templates };
}

test('school curriculum inherits by syllabus without any teacher and applies school exceptions immediately', async () => {
  const { db, schools, hidden } = fixture();
  const ids = async (schoolId: string) => (await managedSchoolUnits(db, schoolId)).map((unit) => unit.id);
  assert.deepEqual(await ids('a'), ['extra', 'shared']);
  assert.deepEqual(await ids('b'), ['shared']);
  assert.deepEqual(await ids('c'), []);
  hidden.push({ school_id: 'a', lesson_id: 'shared' });
  assert.deepEqual(await ids('a'), ['extra']);
  assert.deepEqual(await ids('b'), ['shared']);
  assert.equal((await managedSchoolUnits(db, 'a', true)).find((unit) => unit.id === 'shared')?.hidden, true);
  hidden.pop();
  assert.deepEqual(await ids('a'), ['extra', 'shared']);
  schools[0].syllabus = 'ICSE';
  assert.deepEqual(await ids('a'), ['extra']);
});

test('direct unit access and game decks enforce school, class, subject and hidden state', async () => {
  const { db, extra, shared, hidden } = fixture();
  await assertManagedUnitAccess(db, shared, { schoolId: 'b', classNames: ['Class 6'] });
  await assert.rejects(assertManagedUnitAccess(db, shared, { schoolId: 'b', classNames: ['Class 7'] }));
  await assert.rejects(assertManagedUnitAccess(db, shared, { schoolId: 'b', subject: 'Science' }));
  await assert.rejects(assertManagedUnitAccess(db, extra, { schoolId: 'b', classNames: ['Class 6'] }));
  hidden.push({ school_id: 'b', lesson_id: 'shared' });
  await assert.rejects(assertManagedUnitAccess(db, shared, { schoolId: 'b', classNames: ['Class 6'] }));
  const decks = [{ deck_key: 'legacy' }, { deck_key: 'managed:shared', lesson_id: 'shared' }, { deck_key: 'managed:extra', lesson_id: 'extra' }];
  assert.deepEqual(await visibleManagedDecks(db, decks, { schoolId: 'b', className: 'Class 6' }), [decks[0]]);
  assert.deepEqual(await visibleManagedDecks(db, decks, { schoolId: 'a', className: 'Class 6' }), decks);
});

test('school provisioning prepares games and reuses shared Mastery Path material', async () => {
  const { db, hidden, templates } = fixture();
  const { CurriculumService } = await import('./curriculum.service');
  const calls: string[] = [];
  const generator = (kind: string) => ({ generateForLesson: async (id: string, opts?: object) => {
    assert.equal(opts, undefined);
    calls.push(`${kind}:${id}`);
    return { success: true };
  } });
  const check = (id: string, kind: string) => ({
    title: id, question: `Solve ${id}.`, type: 'number', answer: 2, tolerance: 0,
    hint: 'Use equal parts.', explain: 'Two parts are selected.', kind, sourceIndex: 1,
  });
  const titles = ['Equal parts', 'Comparing fractions', 'Equivalent fractions', 'Fraction sums'];
  const mappedExcerpts: number[] = [];
  let correctedOutline = false;
  let rebuiltWithAvoid = false;
  let generated = 0;
  const llm = { query: async (messages: { content: string }[], options: { responseFormat?: string }) => {
    generated++;
    const instructions = messages[0].content;
    assert.equal(options.responseFormat, 'json');
    assert.match(instructions, /\bJSON\b/i, 'OpenAI JSON mode rejects requests without an explicit JSON instruction');
    const input = JSON.parse(messages[1].content);
    const selected = input.subject === 'Computing' ? titles.slice(0, 1) : titles;
    if (instructions.includes('MAP UNIT CONCEPTS')) {
      const source = input.excerpts[0].id;
      if (input.subject !== 'Computing') mappedExcerpts.push(...input.excerpts.map(({ id }: { id: number }) => id));
      const section = input.subject === 'Computing' ? selected : source === 1 ? titles.slice(0, 3) : titles.slice(3);
      return JSON.stringify({ topics: section.map((title) => ({ title, objective: `Understand ${title}.`, sources: [source] })) });
    }
    if (instructions.includes('ORGANIZE UNIT CONCEPTS')) {
      correctedOutline = instructions.includes('Every mapped concept ID must be covered');
      return JSON.stringify({ topics: (correctedOutline ? selected : selected.slice(0, 3))
        .map((title, i) => ({ title, objective: `Understand ${title}.`, covers: [i + 1] })) });
    }
    if (instructions.includes('BUILD MASTERY SESSIONS')) {
      assert.equal(input.topics.length, 1, 'each session is generated separately');
      // Session 2 first repeats session 1's application question, so it must be rebuilt with questions to avoid.
      const repeat = input.subject !== 'Computing' && input.topics[0].id === 2 && !input.avoidQuestions;
      if (input.avoidQuestions) rebuiltWithAvoid = input.avoidQuestions.length > 0;
      return JSON.stringify({ sessions: input.topics.map(({ id, excerpts }: { id: number; excerpts: { id: number }[] }) => ({
        id,
        basic: { ...check(`basics ${id}`, 'textbook'), teach: 'A fraction represents part of a whole.',
          points: ['Count equal parts.', 'Count the selected parts.'], example: 'One slice out of two is one half.', sourceIndex: excerpts[0].id },
        application: { ...check(`application ${repeat ? 1 : id}`, 'scenario'), sourceIndex: excerpts[0].id },
        reasoning: { ...check(`reasoning ${id}`, 'textbook'), sourceIndex: excerpts[0].id },
        recovery: { title: 'Pick one', question: `Which is half ${id}?`, type: 'multiple_choice', options: ['1/2', '1/3', '2/3'], correct: 'A',
          hint: 'Two equal parts.', explain: 'One of two equal parts.', kind: 'textbook', sourceIndex: excerpts[0].id },
      })) });
    }
    assert.match(instructions, /BUILD MASTERY ASSESSMENTS/);
    assert.equal(input.earlierQuestions.length, selected.length * 4);
    return JSON.stringify({ final: [check('final one', 'textbook'), check('final two', 'scenario')],
      review: [check('review one', 'textbook'), check('review two', 'scenario'), check('review three', 'textbook')] });
  } };
  const service = new CurriculumService(db, {} as never, generator('cards') as never, generator('quiz') as never, llm as never);
  hidden.push({ school_id: 'a', lesson_id: 'shared' });
  assert.deepEqual(await service.provisionSchoolCurriculum('a'), { units: 1 });
  assert.deepEqual(await service.provisionSchoolCurriculum('b'), { units: 1 });
  assert.deepEqual(calls.sort(), ['cards:extra', 'cards:shared', 'quiz:extra', 'quiz:shared']);
  assert.equal(templates.length, 2);
  assert.deepEqual(mappedExcerpts, Array.from({ length: 25 }, (_, i) => i + 1), 'the concept map sees every indexed excerpt');
  assert.equal(correctedOutline, true, 'an outline that skips a mapped objective is rejected and corrected');
  assert.equal(rebuiltWithAvoid, true, 'a session repeating an earlier question is rebuilt with questions to avoid');
  const plans = templates as { plan: { concepts: unknown[]; practice: { recovery: { type: string; options: string[]; correct: number } }[]; final: unknown[]; review: unknown[] } }[];
  for (const { recovery } of plans.flatMap(({ plan }) => plan.practice)) {
    assert.equal(recovery.type, 'choice', 'common check-type synonyms are normalised');
    assert.equal(recovery.options[recovery.correct], '1/2', 'a lettered answer key maps to the right option after shuffling');
  }
  assert.deepEqual(plans.map(({ plan }) => plan.concepts.length).sort(), [1, 4], 'the mapped objectives determine the length');
  for (const { plan } of plans) {
    assert.equal(plan.practice.length, plan.concepts.length);
    assert.equal(plan.final.length, 2);
    assert.equal(plan.review.length, 3);
  }
  const requests = generated;
  await service.provisionSchoolCurriculum('b');
  assert.equal(generated, requests, 'provisioning reuses the saved Unit revision');
});
