import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { matchDiagram } from './diagram-matching';

const input = {
  kind: 'unit_document' as const, pageNumber: 3, pageText: 'A circle and its angles', pageImage: 'page', cropImage: 'crop',
  description: 'Circle', options: [{ id: 'angles', label: 'Angles', context: 'Angles in circles' }, { id: 'area', label: 'Area', context: 'Area of a circle' }],
};
const placement = (option: number, extra: Record<string, unknown> = {}) => JSON.stringify({
  option, educational_diagram: true, complete: true, unambiguous: true, contains_answer: false, ...extra,
});

test('a diagram is placed only when both visual reviews agree', async () => {
  let calls = 0;
  const result = await matchDiagram({ query: async (_messages, options) => {
    calls++;
    assert.deepEqual(options?.imageBase64List, ['page', 'crop']);
    return placement(1);
  } }, input);
  assert.equal(result?.id, 'angles');
  assert.equal(calls, 2);
  calls = 0;
  assert.equal(await matchDiagram({ query: async () => placement(++calls) }, input), undefined);
});

test('unsafe, uncertain and invalid results never select a concept or question', async () => {
  for (const response of [
    placement(0), placement(1, { educational_diagram: false }), placement(1, { complete: false }),
    placement(1, { unambiguous: false }), placement(1, { contains_answer: true }),
  ]) assert.equal(await matchDiagram({ query: async () => response }, { ...input, kind: 'question_bank' }), undefined);
  await assert.rejects(matchDiagram({ query: async () => placement(3) }, input), /invalid response/);
  await assert.rejects(matchDiagram({ query: async () => '{"option":1}' }, input), /invalid response/);
});
