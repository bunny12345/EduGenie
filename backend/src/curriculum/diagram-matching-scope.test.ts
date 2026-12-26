import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CurriculumService } from './curriculum.service';
const mastery: typeof import('../chat/mastery-path') = require('../chat/mastery-path');
const questionBank: typeof import('../chat/mastery-question-bank') = require('../chat/mastery-question-bank');

test('automatic links use only the source Unit or uniquely placed, same-scope bank questions', async (t) => {
  const cachedDescriptor = Object.getOwnPropertyDescriptor(mastery, 'cachedMasteryTemplate')!;
  const overlayDescriptor = Object.getOwnPropertyDescriptor(questionBank, 'readQuestionBankOverlay')!;
  t.after(() => {
    Object.defineProperty(mastery, 'cachedMasteryTemplate', cachedDescriptor);
    Object.defineProperty(questionBank, 'readQuestionBankOverlay', overlayDescriptor);
  });
  let ready = true;
  let duplicate = false;
  Object.defineProperty(mastery, 'cachedMasteryTemplate', { configurable: true, value: async () => ready
    ? { concepts: [{ title: 'Angles', teach: 'Angles in circles' }] } : undefined });
  Object.defineProperty(questionBank, 'readQuestionBankOverlay', { configurable: true, value: async (_db: unknown, unitId: string) => ({
    concepts: [unitId === 'unit-1' || duplicate ? [{ id: 'question-1' }] : []],
  }) });
  const unit = { id: 'unit-1', title: 'Circles', is_active: true, subject: 'Mathematics', class_name: 'Class 10', curriculum_syllabus: 'test' };
  const other = { ...unit, id: 'unit-2' };
  const foreign = { ...unit, id: 'foreign', curriculum_syllabus: 'other' };
  const bank = {
    id: 'bank-1', curriculum_syllabus: 'test', class_name: 'Class 10', subject: 'Mathematics',
    file_url: '/owner-curriculum/bank.pdf', status: 'completed',
  };
  const tables: Record<string, Array<Record<string, unknown>>> = {
    lesson_documents: [{ id: 'document-1', lesson_id: 'unit-1', file_url: '/owner-curriculum/unit.pdf' }],
    curriculum_question_banks: [bank], curriculum_question_bank_units: [],
    curriculum_question_bank_items: [
      { id: 'question-1', bank_id: 'bank-1', item_index: 1, page_number: 4, question: 'Find the angle shown in the circle.' },
      { id: 'question-2', bank_id: 'bank-1', item_index: 2, page_number: 4, question: 'Find the area.' },
    ],
  };
  const db = { client: { from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const query = {
      select() { return query; }, order() { return query; }, limit() { return query; }, range() { return query; },
      eq(key: string, value: unknown) { filters.push([key, value]); return query; },
      then(resolve: (result: { data: Array<Record<string, unknown>>; error: null }) => void) {
        resolve({ data: (tables[table] || []).filter((row) => filters.every(([key, value]) => row[key] === value)), error: null });
      },
    };
    return query;
  } } };
  const service: CurriculumService = Object.create(CurriculumService.prototype);
  Object.defineProperties(service, {
    db: { value: db },
    findLessonById: { value: async (id: string) => id === 'unit-1' ? unit : foreign },
    ownerUnits: { value: async () => [unit, other] },
  });
  const target = { column: 'curriculum_syllabus' as const, value: 'test' };
  const unitSource = {
    source_kind: 'unit_document', source_id: 'document-1', lesson_id: 'unit-1',
    file_url: '/owner-curriculum/unit.pdf', class_name: 'Class 10', subject: 'Mathematics',
  };
  const unitOptions = await service['diagramMatchOptions'](target, unitSource);
  assert.equal(unitOptions?.options.get(0)?.[0].label, 'Angles');
  assert.equal(await service['diagramMatchOptions'](target, { ...unitSource, lesson_id: 'foreign' }), undefined);
  const source = { ...unitSource, source_kind: 'question_bank', source_id: 'bank-1', file_url: bank.file_url };
  const options = await service['diagramMatchOptions'](target, source);
  assert.deepEqual(options?.options.get(4)?.map((item) => item.id), ['question-1']);
  assert.equal(options?.links.get('question-1')?.lesson_id, 'unit-1');
  duplicate = true;
  assert.equal((await service['diagramMatchOptions'](target, source))?.options.get(4), undefined);
  ready = false;
  assert.equal(await service['diagramMatchOptions'](target, source), undefined);
  ready = true;
  assert.equal(await service['diagramMatchOptions'](target, { ...source, subject: 'Science' }), undefined);
  assert.equal(await service['diagramMatchOptions']({ column: 'curriculum_syllabus', value: 'other' }, source), undefined);
});
