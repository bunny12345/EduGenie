import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  advanceCoachState, gradedUnitsFromHomework, homeworkGradePercent, readCoachState, StudentInsightsService,
} from './student-insights.service';
import { samAnalysisRequest, samTrainingRequest, personalRecordRequest } from './chat.service';

type Row = Record<string, any>;

function fakeDb(tables: Record<string, Row[]>) {
  return {
    client: {
      from(table: string) {
        const equals: Array<[string, unknown]> = [];
        const query: any = {
          select: () => query, order: () => query, range: () => query, limit: () => query,
          eq: (key: string, value: unknown) => { equals.push([key, value]); return query; },
          then: (resolve: (value: { data: Row[]; error: null }) => void) =>
            resolve({ data: (tables[table] || []).filter((row) => equals.every(([k, v]) => row[k] === v)), error: null }),
        };
        return query;
      },
    },
  };
}

const base = { lessonId: 'rational', lessonTitle: 'Rational Numbers', subject: 'Mathematics', homeworkId: 'hw-1' };

test('homework grades map to the latest result per Unit', () => {
  assert.equal(homeworkGradePercent(55), 55);
  assert.equal(homeworkGradePercent('17/20'), 85);
  assert.equal(homeworkGradePercent('72%'), 72);
  assert.equal(homeworkGradePercent(null), null);
  const units = gradedUnitsFromHomework([
    { id: 'old', subject: 'Mathematics', grade: 90, updated_at: '2025-01-01', tasks: { meta: { lessonIds: ['rational'], lessonTitles: ['Rational Numbers'] } } },
    { id: 'new', subject: 'Mathematics', grade: 40, updated_at: '2025-02-01', feedback: 'Find a common denominator first.',
      tasks: { meta: { lessonIds: ['rational'], lessonTitles: ['Rational Numbers'] } } },
    { id: 'ungraded', subject: 'Science', grade: null, tasks: { meta: { lessonIds: ['light'] } } },
  ]);
  assert.equal(units.length, 1);
  assert.equal(units[0].homeworkId, 'new');
  assert.equal(units[0].percent, 40);
  assert.equal(units[0].feedback, 'Find a common denominator first.');
});

test('mastery needs four verified correct answers including four of the last five, and resets for new weak homework', () => {
  let state = null as ReturnType<typeof advanceCoachState> | null;
  for (const correct of [true, false, true, true]) state = advanceCoachState(state, base, correct);
  assert.equal(state!.mastered, false);
  state = advanceCoachState(state, base, true);
  assert.equal(state.correct, 4);
  assert.equal(state.mastered, true);
  assert.ok(state.masteredAt);
  assert.equal(advanceCoachState(state, base, false).mastered, true, 'mastery is kept for the same homework');
  const regraded = advanceCoachState(state, { ...base, homeworkId: 'hw-2' }, true);
  assert.equal(regraded.mastered, false);
  assert.equal(regraded.attempts, 1);
  assert.deepEqual(readCoachState({ samCoach: state })?.mastered, true);
  assert.equal(readCoachState({ speechLanguage: 'en-US' }), null);
});

test('analysis and training requests do not catch subject vocabulary', () => {
  for (const text of ['What are my strengths and weaknesses?', 'Where am I lacking?', 'How am I doing?', 'Make me a study plan', 'What is my rank in the leaderboard?']) {
    assert.ok(samAnalysisRequest(text), text);
  }
  for (const text of ['What is a weak acid?', 'Explain strong electrolytes', 'Explain photosynthesis']) {
    assert.equal(samAnalysisRequest(text), false, text);
  }
  assert.ok(samTrainingRequest('Train me on my weak areas'));
  assert.equal(samTrainingRequest('What are my strengths?'), false);
  assert.ok(personalRecordRequest('What is my attendance?'));
  assert.equal(personalRecordRequest('What is the capital of France?'), false);
});

test('the student record uses only the student own data and hides peers and grading guidance', async () => {
  const studentId = 'student-1';
  const db = fakeDb({
    homework: [
      { id: 'hw-1', student_id: studentId, subject: 'Mathematics', title: 'Rational worksheet', grade: 45, updated_at: '2025-02-01',
        feedback: 'Steps missing in addition.', tasks: { meta: { lessonIds: ['rational'], lessonTitles: ['Rational Numbers'], gradingGuidance: 'SECRET RUBRIC' } } },
      { id: 'hw-2', student_id: studentId, subject: 'Science', title: 'Light worksheet', grade: 92, updated_at: '2025-02-02',
        tasks: { meta: { lessonIds: ['light'], lessonTitles: ['Light'] } } },
    ],
    homework_attempts: [], test_attempts: [], messages: [],
  });
  const auth = { resolveStudentProfile: async () => ({ name: 'Asha', className: 'Class 8', schoolId: 'school' }) };
  const feed = { listHomeworkForStudent: () => [], listAttemptsForStudent: () => [] };
  const learning = { listAssignedTests: async () => [], getLearningScore: async () => ({ hasData: false }) };
  const orchard = { getOrchard: async () => { throw new Error('offline'); } };
  const reportCards = {
    cardsForStudent: async () => ({
      reportCards: [{ examName: 'Quarterly', percentage: 61, grade: 'C', maxMarks: 100, subjects: [{ subject: 'Mathematics', marks: 48, maxMarks: 100, percentage: 48 }] }],
      leaderboard: { examName: 'Quarterly', ownRank: 3, ownPercentage: 61, classSize: 5,
        entries: [{ name: 'Peer Topper', rank: 1 }, { name: 'Asha', rank: 3, isSelf: true }] },
    }),
  };
  const moduleRef = { get: (type: { name: string }) => {
    if (type.name === 'ReportCardsController') return reportCards;
    throw new Error('not registered');
  } };
  const service = new StudentInsightsService(db as any, auth as any, feed as any, learning as any, orchard as any, {} as any, moduleRef as any);
  const record = await service.studentRecord(studentId);
  assert.match(record.text, /Rational worksheet \(Unit: Rational Numbers\) — 45%; teacher feedback: "Steps missing in addition\."/);
  assert.match(record.text, /rank 3 of 5 with 61%/);
  assert.match(record.text, /Unavailable right now .*Orchard/);
  assert.doesNotMatch(record.text, /Peer Topper|SECRET RUBRIC/);
  assert.deepEqual(record.weakUnits.map((unit) => unit.lessonId), ['rational']);
  assert.ok(record.strongSubjects.includes('Science'));

  service.rememberCoachState(studentId, { ...advanceCoachState(null, { ...base, homeworkId: 'hw-1' }, true), mastered: true, masteredAt: '2025-03-01' });
  const afterMastery = await service.studentRecord(studentId);
  assert.deepEqual(afterMastery.weakUnits, [], 'a mastered Unit is no longer coached as weak');
  assert.match(afterMastery.text, /Mathematics → Rational Numbers: mastered with Sam on 2025-03-01/);
});
