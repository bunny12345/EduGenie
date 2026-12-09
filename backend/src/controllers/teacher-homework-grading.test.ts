import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { TeacherController } from './teacher.controller';
import { checkHomeworkCalculation } from './homework-arithmetic';

const request = { user: { role: 'teacher', sub: 'teacher-1' } };

function controllerFixture(
  homework?: Record<string, any>,
  attempt?: Record<string, any>,
  curriculum: {
    lessons?: Record<string, any>[];
    chunks?: Record<string, any>[];
    documents?: Record<string, any>[];
  } = {},
) {
  let insertedRows: Record<string, any>[] = [];
  let gradingMessages: Array<{ role: string; content: string }> = [];
  const gradingCalls: Array<{ messages: Array<{ role: string; content: string }>; options: unknown }> = [];
  let gradingReplies: Array<string | Error> = [];
  const embeddingQueries: string[] = [];
  const db = {
    client: {
      from(table: string) {
        let rangeStart = 0;
        let rangeEnd = Number.MAX_SAFE_INTEGER;
        const query = {
          select: () => query,
          eq: () => query,
          in: () => query,
          order: () => query,
          range(start: number, end: number) {
            rangeStart = start;
            rangeEnd = end;
            return query;
          },
          insert(rows: Record<string, any>[]) {
            insertedRows = rows;
            return {
              select: async () => ({
                data: rows.map((row, index) => ({ ...row, id: `homework-${index}` })),
                error: null,
              }),
            };
          },
          limit: () => query,
          then(resolve: (value: any) => unknown, reject: (error: unknown) => unknown) {
            const rows = table === 'homework'
              ? (homework ? [homework] : [])
              : table === 'homework_attempts'
                ? (attempt ? [attempt] : [])
                : table === 'lessons'
                  ? curriculum.lessons || []
                  : table === 'lesson_chunks'
                    ? curriculum.chunks || []
                    : table === 'lesson_documents'
                      ? curriculum.documents || []
                      : [];
            return Promise.resolve({
              data: rows.slice(rangeStart, rangeEnd + 1),
              error: null,
            }).then(resolve, reject);
          },
        };
        return query;
      },
    },
  };
  const studentAuth = {
    resolveTeacherGrades: async () => ['Class 8'],
    listStudentsByScope: async () => ({ students: [{ id: 'student-1' }] }),
  };
  const localFeed = {
    addHomework: () => undefined,
    getHomeworkById: () => null,
  };
  const llm = {
    query: async (messages: Array<{ role: string; content: string }>, options: unknown) => {
      gradingMessages = messages;
      gradingCalls.push({ messages, options });
      const reply = gradingReplies.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? '{"score":85,"feedback":"Good work.","calculations":[]}';
    },
  };
  const embeddings = {
    embed: async (text: string) => {
      embeddingQueries.push(text);
      return [1, 0];
    },
    cosine: (left: number[], right: number[]) =>
      left.length === right.length ? left.reduce((sum, value, index) => sum + value * right[index], 0) : 0,
  };
  const controller = Object.create(TeacherController.prototype) as any;
  Object.assign(controller, {
    db,
    studentAuth,
    localFeed,
    llm,
    embeddings,
    assignmentContextCache: new Map(),
  });
  return {
    controller: controller as TeacherController,
    insertedRows: () => insertedRows,
    gradingMessages: () => gradingMessages,
    gradingCalls,
    setGradingReplies: (replies: Array<string | Error>) => { gradingReplies = replies; },
    embeddingQueries: () => embeddingQueries,
  };
}

test('teacher homework assignments persist private AI marking guidance in existing metadata', async () => {
  const fixture = controllerFixture();
  const guidance = 'Use the Unit 5 textbook. Full credit requires stating that roots absorb water.';

  const result = await fixture.controller.assignHomework(request, {
    title: 'Plant worksheet',
    subject: 'Science',
    className: 'Class 8',
    gradingGuidance: guidance,
  });

  assert.equal(result.success, true);
  assert.equal(fixture.insertedRows()[0].tasks.meta.gradingGuidance, guidance);
  assert.equal(result.assignments[0].gradingGuidance, guidance);
});

test('exact arithmetic validates distributivity and identifies genuinely incorrect fraction steps', () => {
  for (const [left, right, result] of [
    ['3/5 * (35/24 + 10/1)', '55/8', '55/8'],
    ['3/5 * 35/24', '7/8', '7/8'],
    ['3/5 * 10', '6', '6'],
    ['7/8 + 6', '(7*1 + 6*8)/8', '55/8'],
    ['(7+48)/8', '55/8', '55/8'],
    ['-0.1 + 0.3', '1/5', '1/5'],
    ['3/5 × (35/24 + 10/1)', '55/8', '55/8'],
  ]) {
    const checked = checkHomeworkCalculation({ step: '(i)', left, right });
    assert.equal(checked.status, 'equal');
    assert.equal(checked.leftValue, result);
    assert.equal(checked.rightValue, result);
  }
  const incorrect = checkHomeworkCalculation({ step: '(i)', left: '3/5 * 35/24', right: '7/6' });
  assert.equal(incorrect.status, 'not_equal');
  assert.equal(incorrect.leftValue, '7/8');
  assert.equal(incorrect.rightValue, '7/6');
});

test('unsupported or unsafe numerical notation is explicitly unverified, never marked incorrect', () => {
  for (const left of ['1/0', '2x + 1', '2(3+4)', 'Math.random()', '1; process.exit()', '(1+2', '1+'.repeat(300)]) {
    const checked = checkHomeworkCalculation({ step: '(i)', left, right: '3' });
    assert.equal(checked.status, 'unverified');
    assert.ok(checked.reason);
    assert.equal(checked.leftValue, undefined);
  }
});

test('independent review receives exact fraction evidence and replaces incorrect distributivity feedback', async () => {
  const fixture = controllerFixture(
    {
      id: 'fractions',
      subject: 'Mathematics',
      note: 'Use distributivity to simplify 3/5 * (35/24 + 10/1).',
    },
    { answers: { text: '3/5 * 35/24 + 3/5 * 10 = 7/8 + 6 = (7+48)/8 = 55/8' } },
  );
  fixture.setGradingReplies([
    JSON.stringify({
      score: 50,
      feedback: 'The calculations are incorrect. Add inside the parentheses before multiplying.',
      calculations: [
        { step: '(i), first product', left: '3/5 * 35/24', right: '7/8' },
        { step: '(i), second product', left: '3/5 * 10', right: '6' },
        { step: '(i), sum', left: '7/8 + 6', right: '55/8' },
      ],
    }),
    JSON.stringify({
      score: 100,
      feedback: 'You correctly distributed the multiplication and simplified both products. Your common-denominator addition gives 55/8. Keep using this method on similar rational-number questions.',
    }),
  ]);
  const result = await fixture.controller.aiGradeHomework(request, 'fractions');
  assert.equal(result.success, true);
  assert.equal(result.score, 100);
  assert.doesNotMatch(result.feedback, /incorrect|before multiplying/);
  assert.equal(fixture.gradingCalls.length, 2);
  const review = fixture.gradingCalls[1];
  assert.match(review.messages[0].content, /independent verification reviewer/);
  assert.match(review.messages[0].content, /do not demand adding inside the parentheses first/);
  assert.match(review.messages[0].content, /never invent an error/);
  assert.match(review.messages[1].content, /"status":"equal","leftValue":"55\/8","rightValue":"55\/8"/);
  assert.match(review.messages[1].content, /STUDENT'S WRITTEN ANSWER/);
  assert.deepEqual(review.options, {
    imageBase64List: [], requireModelResponse: true, responseFormat: 'json', reasoningEffort: 'medium', maxOutputTokens: 4096,
  });
});

test('failed or unreadable verification never returns the unverified draft as a successful grade', async () => {
  for (const review of [
    new Error('Verification model unavailable'),
    '{"error":"The denominator is unreadable. Please review manually."}',
    '{"score":100}',
    '{"score":101,"feedback":"Correct."}',
    'Not JSON',
  ]) {
    const fixture = controllerFixture({ id: 'hw', note: 'Explain photosynthesis.', subject: 'Science' }, { answers: { text: 'Plants use light to make food.' } });
    fixture.setGradingReplies(['{"score":100,"feedback":"Correct.","calculations":[]}', review]);
    const result = await fixture.controller.aiGradeHomework(request, 'hw');
    assert.equal(result.success, false);
    assert.ok(result.error);
    assert.equal(result.score, undefined);
    assert.equal(fixture.gradingCalls.length, 2);
  }
});

test('invalid calculation evidence cannot bypass the verification stage', async () => {
  for (const calculations of [undefined, [{ step: '(i)', left: 1, right: '2' }], Array(33).fill({ step: '(i)', left: '1', right: '1' })]) {
    const fixture = controllerFixture({ id: 'hw', note: 'Calculate 1 + 1.', subject: 'Math' }, { answers: { text: '1 + 1 = 2' } });
    fixture.setGradingReplies([JSON.stringify({ score: 100, feedback: 'Correct.', calculations })]);
    const result = await fixture.controller.aiGradeHomework(request, 'hw');
    assert.equal(result.success, false);
    assert.match(result.error, /calculation evidence/);
    assert.equal(fixture.gradingCalls.length, 1);
  }
});

test('undated teacher homework starts when assigned and is due exactly 24 hours later', async () => {
  const fixture = controllerFixture();
  const before = Date.now();
  const result = await fixture.controller.assignHomework(request, {
    title: 'Worksheet',
    className: 'Class 8',
    startAt: null,
    dueAt: null,
  });
  const after = Date.now();
  const row = fixture.insertedRows()[0];

  assert.equal(result.success, true);
  assert.ok(Date.parse(row.start_at) >= before && Date.parse(row.start_at) <= after);
  assert.equal(Date.parse(row.due_at) - Date.parse(row.start_at), 24 * 60 * 60 * 1000);
  assert.equal(row.tasks.meta.startAt, row.start_at);
  assert.equal(row.tasks.meta.dueAt, row.due_at);
  assert.equal(result.assignments[0].startAt, row.start_at);
  assert.equal(result.assignments[0].dueAt, row.due_at);
});

test('teacher homework preserves explicitly supplied dates and partially empty schedules', async () => {
  const startAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
  const dueAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
  for (const dates of [
    { startAt, dueAt },
    { startAt, dueAt: null },
    { startAt: null, dueAt },
  ]) {
    const fixture = controllerFixture();
    const result = await fixture.controller.assignHomework(request, {
      title: 'Worksheet',
      className: 'Class 8',
      ...dates,
    });
    assert.equal(result.success, true);
    assert.equal(fixture.insertedRows()[0].start_at, dates.startAt);
    assert.equal(fixture.insertedRows()[0].due_at, dates.dueAt);
    assert.equal(result.assignments[0].startAt, dates.startAt);
    assert.equal(result.assignments[0].dueAt, dates.dueAt);
  }
});

test('AI correction reads linked textbook chunks and applies the default and teacher rubrics', async () => {
  const fixture = controllerFixture(
    {
      id: 'homework-1',
      title: 'Plant worksheet',
      subject: 'Science',
      tasks: {
        meta: {
          assignmentGroupId: 'assignment-1',
          gradingGuidance: 'Use Unit 5. Full credit requires roots absorb water; accept equivalent wording.',
          lessonIds: ['lesson-1'],
          lessonTitles: ['Unit 5: Plant systems'],
        },
      },
    },
    {
      homework_id: 'homework-1',
      answers: { text: 'Roots take in water from the soil.' },
    },
    {
      lessons: [{
        id: 'lesson-1',
        title: 'Unit 5: Plant systems',
        subject: 'Science',
        teacher_id: 'teacher-1',
      }],
      chunks: [{
        lesson_id: 'lesson-1',
        document_id: 'document-1',
        teacher_id: 'teacher-1',
        chunk_index: 0,
        page_number: 3,
        chunk_text: 'Roots absorb water from the soil through root hairs.',
        embedding: [1, 0],
      }],
      documents: [{
        id: 'document-1',
        teacher_id: 'teacher-1',
        file_name: 'Science textbook.pdf',
      }],
    },
  );

  const result = await fixture.controller.aiGradeHomework(request, 'homework-1');
  const systemPrompt = fixture.gradingMessages()[0]?.content || '';
  const userPrompt = fixture.gradingMessages()[1]?.content || '';

  assert.equal(result.success, true);
  assert.match(systemPrompt, /Unit 5: Plant systems/);
  assert.match(systemPrompt, /Use Unit 5\. Full credit requires roots absorb water/);
  assert.match(systemPrompt, /accept accurate paraphrases/i);
  assert.match(systemPrompt, /For mathematics, check the method, each shown step/);
  assert.match(systemPrompt, /science and social studies/);
  assert.match(userPrompt, /Science textbook\.pdf, page 3/);
  assert.match(userPrompt, /Roots absorb water from the soil through root hairs/);
  assert.match(fixture.embeddingQueries()[0], /Plant worksheet/);
});

test('AI correction auto-detects a relevant unit from the teacher subject curriculum when none is linked', async () => {
  const fixture = controllerFixture(
    {
      id: 'homework-2',
      title: 'Equivalent fractions',
      subject: 'Math',
      note: 'Show each step while finding the equivalent fraction.',
      tasks: { meta: { assignmentGroupId: 'assignment-2' } },
    },
    {
      homework_id: 'homework-2',
      answers: { text: '1/2 = 2/4 because both are equal.' },
    },
    {
      lessons: [
        { id: 'math-lesson', title: 'Fractions', subject: 'Mathematics', teacher_id: 'teacher-1' },
        { id: 'english-lesson', title: 'Reading stories', subject: 'English', teacher_id: 'teacher-1' },
      ],
      chunks: [
        {
          lesson_id: 'math-lesson',
          document_id: 'math-document',
          teacher_id: 'teacher-1',
          chunk_index: 0,
          page_number: 8,
          chunk_text: 'Equivalent fractions represent the same value. Multiply the numerator and denominator by the same non-zero number.',
          embedding: [1, 0],
        },
        {
          lesson_id: 'english-lesson',
          document_id: 'english-document',
          teacher_id: 'teacher-1',
          chunk_index: 0,
          chunk_text: 'A story has characters, a setting, and a sequence of events.',
          embedding: [1, 0],
        },
      ],
      documents: [{
        id: 'math-document',
        teacher_id: 'teacher-1',
        file_name: 'Mathematics textbook.pdf',
      }],
    },
  );

  const result = await fixture.controller.aiGradeHomework(request, 'homework-2');
  const systemPrompt = fixture.gradingMessages()[0]?.content || '';
  const userPrompt = fixture.gradingMessages()[1]?.content || '';

  assert.equal(result.success, true);
  assert.match(systemPrompt, /Fractions/);
  assert.match(userPrompt, /Equivalent fractions represent the same value/);
  assert.doesNotMatch(userPrompt, /A story has characters/);
  assert.match(fixture.embeddingQueries()[0], /Show each step/);
});
