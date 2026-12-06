import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { CurriculumMaterial, CurriculumMaterialCache } from './curriculum-material-cache';

const material = (text: string): CurriculumMaterial => ({
  chunks: [{ chunk_text: text }], documents: [{ id: 'doc', file_name: 'Unit.pdf' }],
});

test('material loads coalesce within an account, not across accounts or units', async () => {
  const cache = new CurriculumMaterialCache();
  let calls = 0;
  const load = async () => { calls++; return material('Original'); };
  const [first, second] = await Promise.all([
    cache.get('student-a', 'unit', load), cache.get('student-a', 'unit', load),
  ]);
  assert.equal(first, second);
  await cache.get('student-a', 'unit', load);
  assert.equal(calls, 1);
  await cache.get('student-b', 'unit', load);
  await cache.get('teacher-a', 'unit', load);
  await cache.get('student-a', 'other-unit', load);
  assert.equal(calls, 4);
});

test('invalidation refreshes every account without evicting unrelated unit content', async () => {
  const cache = new CurriculumMaterialCache();
  let text = 'Original';
  const load = async () => material(text);
  await cache.get('student-a', 'unit', load);
  await cache.get('student-b', 'unit', load);
  await cache.get('student-a', 'other-unit', load);
  text = 'Updated';
  cache.invalidate('unit');
  assert.equal((await cache.get('student-a', 'unit', load)).chunks[0].chunk_text, 'Updated');
  assert.equal((await cache.get('student-b', 'unit', load)).chunks[0].chunk_text, 'Updated');
  assert.equal((await cache.get('student-a', 'other-unit', load)).chunks[0].chunk_text, 'Original');
});

test('a failed or empty load is not cached and the next question retries', async () => {
  const cache = new CurriculumMaterialCache();
  const error = new Error('Database unavailable');
  await assert.rejects(cache.get('student', 'unit', async () => { throw error; }), (failure) => failure === error);
  await cache.get('student', 'unit', async () => ({ chunks: [], documents: [] }));
  assert.equal((await cache.get('student', 'unit', async () => material('Recovered'))).chunks[0].chunk_text, 'Recovered');
});

test('an old in-flight load cannot replace or return material invalidated by an edit', async () => {
  for (const changedUnit of ['unit', 'unrelated-unit', 'school']) {
    const cache = new CurriculumMaterialCache();
    let finish!: (value: CurriculumMaterial) => void;
    let calls = 0;
    const load = () => ++calls === 1
      ? new Promise<CurriculumMaterial>((resolve) => { finish = resolve; })
      : Promise.resolve(material('Updated'));
    const oldRequest = cache.get('student', 'unit', load);
    await Promise.resolve();
    if (changedUnit === 'school') cache.clear();
    else cache.invalidate(changedUnit);
    const newRequest = changedUnit !== 'unrelated-unit' ? cache.get('student', 'unit', load) : null;
    finish(material('Old snapshot'));
    assert.equal((await oldRequest).chunks[0].chunk_text, 'Updated');
    if (newRequest) assert.equal((await newRequest).chunks[0].chunk_text, 'Updated');
    assert.equal((await cache.get('student', 'unit', load)).chunks[0].chunk_text, 'Updated');
    assert.equal(calls, 2);
  }
});

test('expiry and least-recently-used eviction bound retained material', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const cache = new CurriculumMaterialCache();
  const load = async () => material('Original');
  await cache.get('student', 'unit', load);
  now += 60_000;
  assert.equal((await cache.get('student', 'unit', async () => material('Refreshed'))).chunks[0].chunk_text, 'Refreshed');
  for (let i = 0; i < 31; i++) await cache.get('student', `unit-${i}`, load);
  await cache.get('student', 'unit', load);
  await cache.get('student', 'new-unit', load);
  assert.equal((await cache.get('student', 'unit', load)).chunks[0].chunk_text, 'Refreshed');
  assert.equal((await cache.get('student', 'unit-0', async () => material('Reloaded'))).chunks[0].chunk_text, 'Reloaded');
});

test('oversized materials are returned without exceeding the serialized-data budget', async () => {
  const cache = new CurriculumMaterialCache();
  const large = material('x'.repeat(16 * 1024 * 1024));
  let calls = 0;
  const load = async () => { calls++; return large; };
  await cache.get('student', 'large-unit', load);
  await cache.get('student', 'large-unit', load);
  assert.equal(calls, 2);
});

test('combined materials evict the least-recently-used unit at the byte budget', async () => {
  const cache = new CurriculumMaterialCache();
  const large = material('x'.repeat(6 * 1024 * 1024));
  const load = async () => large;
  await cache.get('student', 'first', load);
  await cache.get('student', 'second', load);
  await cache.get('student', 'first', load);
  await cache.get('student', 'third', load);
  assert.equal(await cache.get('student', 'first', async () => material('Unexpected reload')), large);
  assert.equal((await cache.get('student', 'second', async () => material('Reloaded'))).chunks[0].chunk_text, 'Reloaded');
});
