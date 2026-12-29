import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFormula, parseFormula, readMasteryVisual } from './mastery-formula';
import { ADAPTIVE_MASTERY_SCHEMA, gradeQuickCheck, masteryView, MasteryRow, MasteryStep, parseStudentNumber, readMasteryPlan, textbookOnlyMastery } from './mastery-path';

const run = (expression: string, values: Record<string, number> = {}) =>
  evaluateFormula(parseFormula(expression, Object.keys(values)), values);

test('the formula engine follows the shared grammar the clients implement', () => {
  assert.equal(run('a1 + (n - 1) * d', { a1: 6, n: 6, d: -4 }), -14);
  assert.equal(run('V / R', { V: 12, R: 4 }), 3);
  assert.equal(run('sqrt(x^2 + y^2)', { x: 3, y: 4 }), 5);
  assert.equal(run('-b + 2', { b: 3 }), -1);
  assert.equal(run('-2^2'), -4);
  assert.equal(run('2^3^2'), 512);
  assert.equal(run('max(1, 2, 3) + min(4, 5)'), 7);
  assert.equal(Math.round(run('sin(rad(30))') * 1e9) / 1e9, 0.5);
  assert.equal(run('m * 9.8', { m: 0.5 }), 4.9);
  assert.equal(run('pi * r^2', { r: 1 }), Math.PI);
});

test('the formula engine rejects anything that is not plain arithmetic', () => {
  for (const bad of ['2n', 'a(b)', 'x + y', 'constructor', 'process.exit()', '1 +', '(1', 'sqrt()', 'sqrt(1, 2)', 'min(1)',
    'a; b', '"a"', '((((((((((((1))))))))))))', '1'.repeat(121)]) {
    assert.throws(() => parseFormula(bad, ['a', 'b']), undefined, bad);
  }
});

const formula = (overrides: Record<string, unknown> = {}) => ({
  type: 'formula', title: 'Try it', display: 'V = I × R', result: 'V', unit: 'V', expression: 'I * R', view: 'graph', xVar: 'I',
  variables: [{ name: 'I', label: 'Current', min: 0, max: 10, step: 1, value: 2, unit: 'A' },
    { name: 'R', label: 'Resistance', min: 1, max: 20, step: 1, value: 5, unit: 'Ω' }],
  ...overrides,
});

test('formula visuals are kept only when they evaluate safely over their whole slider range', () => {
  assert.equal(readMasteryVisual(formula())?.type, 'formula');
  assert.equal(readMasteryVisual(formula({ expression: 'I / (R - 1)' })), undefined, 'division by zero at a slider extreme');
  assert.equal(readMasteryVisual(formula({ expression: 'I * Q' })), undefined);
  assert.equal(readMasteryVisual(formula({ variables: [{ name: 'sqrt', label: 'x', min: 0, max: 1, step: 0.1, value: 0 }] })), undefined);
  assert.equal(readMasteryVisual(formula({ variables: [{ name: 'I', label: 'Current', min: 0, max: 10, step: 1, value: 11 }] })), undefined);
  assert.equal(readMasteryVisual(formula({ variables: [{ name: 'I', label: 'Current', min: 0, max: 1e6, step: 1, value: 1 }] })), undefined);
  assert.equal(readMasteryVisual(formula({ xVar: 'nope' }))?.type === 'formula' && (readMasteryVisual(formula({ xVar: 'nope' })) as { xVar: string }).xVar, 'I');
  const line = readMasteryVisual(formula({ view: 'line' })) as { scaleMin: number; scaleMax: number };
  assert(line.scaleMin <= 0 && line.scaleMax >= 200, 'a number line always covers the result range');
  assert.equal((readMasteryVisual(formula()) as { scaleMin?: number }).scaleMin, undefined);
});

test('explore visuals need two to six distinct, short items', () => {
  const explore = (items: unknown) => readMasteryVisual({ type: 'explore', title: 'Tap each stage', layout: 'flow', items });
  assert(explore([{ label: 'Sun', detail: 'Light arrives.' }, { label: 'Leaf', detail: 'Light is absorbed.', tag: '1' }]));
  assert.equal(explore([{ label: 'Sun', detail: 'Light arrives.' }]), undefined);
  assert.equal(explore([{ label: 'Sun', detail: 'a' }, { label: 'sun', detail: 'b' }]), undefined);
  assert.equal(readMasteryVisual({ type: 'script', src: 'alert(1)' }), undefined);
  assert.equal(readMasteryVisual('formula'), undefined);
});

const lesson = (overrides: Record<string, unknown> = {}) => ({
  title: 'Idea', teach: 'One sentence.', points: ['First.', 'Second.'], example: 'Tiny example.', question: 'Which is right?',
  type: 'choice', options: ['Right', 'Wrong one', 'Wrong two'], correct: 0, hint: 'Think again.', explain: 'Because.',
  kind: 'textbook', sourceIndex: 1, ...overrides,
});
const finals = [
  { title: 'Final', type: 'number', answer: 3, question: 'Compute.', hint: 'Add.', explain: 'Sum.', kind: 'textbook', sourceIndex: 1 },
  { title: 'Final 2', type: 'written', written: true, question: 'Explain.', rubric: 'Reasoning.', kind: 'scenario', sourceIndex: 1 },
];
const planJson = (concepts: unknown[], final: unknown[] = finals) => JSON.stringify({ concepts, final });

test('plans are bite-size, typed and shuffled without losing the correct answer', () => {
  const concepts = [lesson(), lesson({ question: 'Which is right 2?', kind: 'scenario' }), lesson({ question: 'Number?', type: 'number', answer: 4, unit: 'm' })];
  const seen = new Set<number>();
  for (let attempt = 0; attempt < 40; attempt++) {
    const plan = readMasteryPlan(planJson(concepts), ['Book, page 1']);
    assert.equal(plan.schema, 2);
    const choice = plan.concepts[0];
    assert.equal(choice.options![choice.correct!], 'Right');
    seen.add(choice.correct!);
  }
  assert(seen.size > 1, 'the correct option is not always in the same slot');
  const plan = readMasteryPlan(planJson(concepts), ['Book, page 1']);
  assert.equal(plan.concepts[2].tolerance, 0.04);
  assert.equal(plan.concepts[2].rubric, 'Because.');
});

test('plans reject long-form or unmarkable content', () => {
  const refs = ['Book, page 1'];
  const base = [lesson(), lesson({ question: 'Two?', kind: 'scenario' }), lesson({ question: 'Three?' })];
  assert.throws(() => readMasteryPlan(planJson([...base.slice(0, 2), lesson({ question: 'Three?', type: 'quiz' })]), refs));
  assert.throws(() => readMasteryPlan(planJson([...base.slice(0, 2), lesson({ question: 'Three?', correct: 3 })]), refs));
  assert.throws(() => readMasteryPlan(planJson([...base.slice(0, 2), lesson({ question: 'Three?', options: ['A', 'a', 'B'] })]), refs));
  assert.throws(() => readMasteryPlan(planJson([...base.slice(0, 2), lesson({ question: 'Three?', points: ['Only one.'] })]), refs));
  assert.throws(() => readMasteryPlan(planJson([...base.slice(0, 2), lesson({ question: 'Three?', teach: 'x'.repeat(301) })]), refs));
  assert.throws(() => readMasteryPlan(planJson([...base.slice(0, 2), lesson({ question: 'Three?', hint: undefined })]), refs));
  assert.throws(() => readMasteryPlan(planJson(base, [{ ...finals[0], type: 'choice', options: ['a', 'b', 'c'], correct: 0 }, finals[1]]), refs));
  assert.doesNotThrow(() => readMasteryPlan(planJson(base), refs));
  const dropped = readMasteryPlan(planJson([...base.slice(0, 2), lesson({ question: 'Three?', visual: { type: 'formula', expression: 'zz' } })]), refs);
  assert.equal(dropped.concepts[2].visual, undefined, 'a broken visual never blocks the Unit');
});

test('numeric answers accept natural forms and quick checks are marked without a model', () => {
  assert.equal(parseStudentNumber('12'), 12);
  assert.equal(parseStudentNumber(' −3.5 '), -3.5);
  assert.equal(parseStudentNumber('1,200'), 1200);
  assert.equal(parseStudentNumber('3/4'), 0.75);
  assert.equal(parseStudentNumber('x = 20'), 20);
  assert.equal(parseStudentNumber('20 m/s'), 20);
  assert.equal(parseStudentNumber('.5'), 0.5);
  for (const bad of ['', 'twelve', '5 6', '1/0', '12.3.4', 'a b = 3']) assert.equal(parseStudentNumber(bad), null, bad);
  const number: MasteryStep = { title: 't', teach: '', question: 'q', rubric: 'r', written: false, type: 'number', answer: 10, tolerance: 0.5, hint: 'Nudge', explain: 'Why' };
  assert.deepEqual(gradeQuickCheck(number, { answer: '10.4' }), { outcome: 'pass', feedback: 'Why', answered: '10.4' });
  assert.equal(gradeQuickCheck(number, { answer: '11' }).outcome, 'retry');
  assert.throws(() => gradeQuickCheck(number, { answer: '' }), /Type a number/);
  const choice: MasteryStep = { ...number, type: 'choice', options: ['a', 'b', 'c'], correct: 1 };
  assert.equal(gradeQuickCheck(choice, { choice: 1 }).outcome, 'pass');
  assert.deepEqual(gradeQuickCheck(choice, { choice: 2 }), { outcome: 'retry', feedback: 'Nudge', answered: 'c' });
  for (const bad of [-1, 3, 1.5, '1', undefined]) assert.throws(() => gradeQuickCheck(choice, { choice: bad }), /Pick one/);
});

test('numeric final challenges require real answers and report the exact missing field', () => {
  const concepts = [lesson(), lesson({ question: 'Two?', kind: 'scenario' }), lesson({ question: 'Three?' })];
  for (const answer of [undefined, null, '', '12', '3/4', Infinity, NaN]) {
    assert.throws(() => readMasteryPlan(planJson(concepts, [{ ...finals[0], answer }, finals[1]])),
      /final\[0\]\.answer must be a finite JSON number/);
  }
  for (const tolerance of [null, '0.1', -1, Infinity]) {
    assert.throws(() => readMasteryPlan(planJson(concepts, [{ ...finals[0], tolerance }, finals[1]])),
      /final\[0\]\.tolerance must be a nonnegative finite JSON number or omitted/);
  }
  for (const answer of [0, -4, 0.75]) {
    const plan = readMasteryPlan(planJson(concepts, [{ ...finals[0], answer, tolerance: 0 }, finals[1]]));
    assert.equal(plan.final[0].answer, answer);
    assert.equal(plan.final[0].tolerance, 0);
  }
});

test('generation corrections distinguish concept balance from final challenge ordering', () => {
  const concepts = [lesson(), lesson({ question: 'Two?' }), lesson({ question: 'Three?' })];
  assert.throws(() => readMasteryPlan(planJson(concepts), ['Book']),
    /concepts must include at least one of each kind, independently of final challenges/);
  concepts[1] = lesson({ question: 'Two?', kind: 'scenario' });
  assert.throws(() => readMasteryPlan(planJson(concepts, [{ ...finals[0], kind: 'scenario' }, finals[1]]), ['Book']),
    /final\[0\]\.kind must be "textbook" and final\[1\]\.kind must be "scenario"/);
});

test('theory subjects accept textbook-only plans and reject scenario checks', () => {
  const concepts = [lesson(), lesson({ question: 'Two?' }), lesson({ question: 'Three?' })];
  const textbookFinals = [finals[0], { ...finals[1], kind: 'textbook' }];
  assert.doesNotThrow(() => readMasteryPlan(planJson(concepts, textbookFinals), ['Book'], true));
  assert.throws(() => readMasteryPlan(planJson(concepts, finals), ['Book'], true), /final\[1\]\.kind must be "textbook"/);
  assert.deepEqual(['English', 'हिन्दी', 'Social Science', 'History', 'Geography', 'Civics', 'Economics', 'Mathematics', 'Physics', 'Biology']
    .map(textbookOnlyMastery), [true, true, true, true, true, true, true, false, false, false]);
});

test('the student view never exposes answers, hints or marking guidance', () => {
  const plan = readMasteryPlan(planJson([lesson(), lesson({ question: 'Two?', kind: 'scenario' }), lesson({ question: 'Three?' })]), ['Book, page 1']);
  const row: MasteryRow = { student_id: 's', lesson_id: 'l', version: 0, position: 0, plan, turns: [], completed_at: null, orchard_at: null };
  const view = JSON.stringify(masteryView(row));
  assert.doesNotMatch(view, /correct|Think again|Because|rubric|hint|explain/);
  assert.equal(masteryView(row)!.step!.type, 'choice');
});

test('concept review exposes only lessons reached and prompts already passed, with no marking guidance', () => {
  const plan = readMasteryPlan(planJson([lesson({ title: 'First idea' }), lesson({ title: 'Second idea', question: 'Two?', kind: 'scenario' }),
    lesson({ title: 'Third idea', question: 'Three?' })]), ['Book, page 1']);
  const row: MasteryRow = { student_id: 's', lesson_id: 'l', version: 0, position: 1, plan, turns: [], completed_at: null, orchard_at: null };
  const [first] = plan.concepts;
  const firstCheck = { question: first.question, source: first.source, position: 0 };
  const expected = [{ title: first.title, teach: first.teach, points: first.points, example: first.example, visual: first.visual,
    completedChecks: [firstCheck] }];
  assert.deepEqual(masteryView(row)?.completedLessons, expected);
  const practice = plan.concepts.map((concept) => ({
    application: { ...concept, question: 'Apply it.' },
    reasoning: { ...concept, question: 'Explain it.' },
    recovery: { ...concept, question: 'Simpler check.' },
  }));
  const adaptive = { ...row, plan: { ...plan, schema: ADAPTIVE_MASTERY_SCHEMA, practice, review: plan.final, progress: { recovery: 'active' as const } } };
  const view = masteryView(adaptive);
  assert.deepEqual(view?.completedLessons, []);
  assert.equal(view?.step?.question, 'Simpler check.');
  assert.deepEqual(view?.currentConceptReview, expected[0]);
  const nextHouse = masteryView({ ...adaptive, position: 3, plan: { ...adaptive.plan, progress: undefined } });
  assert.equal(nextHouse?.currentConceptReview, undefined);
  assert.deepEqual(nextHouse?.completedLessons[0].completedChecks, [firstCheck,
    { question: 'Apply it.', source: first.source, position: 1 }, { question: 'Explain it.', source: first.source, position: 2 }]);
});

test('circle pilot is offered only for the same-arc theorem on a mathematics teaching step', () => {
  const plan = readMasteryPlan(planJson([lesson({
    title: 'Circle angles',
    teach: 'The central angle is twice the angle at the circumference on the same arc.',
  }), lesson({ question: 'Two?', kind: 'scenario' }), lesson({ question: 'Three?' })]), ['Book']);
  const row: MasteryRow = { student_id: 's', lesson_id: 'l', version: 5, position: 0, plan, turns: [], completed_at: null, orchard_at: null };
  const before = JSON.stringify(row);
  assert.deepEqual(masteryView(row, 'Mathematics')?.step?.circleAngle, { centralAngle: 100 });
  assert.equal(masteryView(row, 'Physics')?.step?.circleAngle, undefined);
  assert.equal(JSON.stringify(row), before, 'offering the example does not mutate progress or the saved plan');
  row.plan.concepts[0].teach = 'The central angle is twice the angle at the circumference.';
  assert.equal(masteryView(row, 'Mathematics')?.step?.circleAngle, undefined, 'an unspecified arc is not enough');
  row.plan.concepts[0].teach = 'The central angle is not twice the angle at the circumference on the same arc.';
  assert.equal(masteryView(row, 'Mathematics')?.step?.circleAngle, undefined);
  row.plan.concepts[0].teach = 'The central angle is half the angle at the circumference on the same arc.';
  assert.equal(masteryView(row, 'Mathematics')?.step?.circleAngle, undefined, 'a reversed relationship must not trigger the example');
  row.plan.concepts[0].teach = 'The angle at the circumference is half the central angle on the same arc.';
  assert.deepEqual(masteryView(row, 'Mathematics')?.step?.circleAngle, { centralAngle: 100 });
  row.position = row.plan.concepts.length;
  assert.equal(masteryView(row, 'Mathematics')?.step?.circleAngle, undefined);
});
