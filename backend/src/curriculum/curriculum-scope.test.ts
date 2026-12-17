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
  const tables: Record<string, object[]> = { schools, lessons: [shared, extra], school_curriculum_hidden_units: hidden };
  const db = { client: { from(table: string) {
    let rows = tables[table];
    const query = {
      select: () => query,
      eq(key: string, value: unknown) {
        rows = rows.filter((row) => Reflect.get(row, key) === value);
        return query;
      },
      limit: (size: number) => ({ data: rows.slice(0, size) }),
      then: (resolve: (result: { data: object[] }) => void) => resolve({ data: rows }),
    };
    return query;
  } } } as unknown as SupabaseService;
  return { db, schools, shared, extra, hidden };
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

test('school provisioning prepares games for every inherited unit without a teacher', async () => {
  const { db, hidden } = fixture();
  const { CurriculumService } = await import('./curriculum.service');
  const calls: string[] = [];
  const generator = (kind: string) => ({ generateForLesson: async (id: string, opts?: object) => {
    assert.equal(opts, undefined);
    calls.push(`${kind}:${id}`);
    return { success: true };
  } });
  const service = new CurriculumService(db, {} as never, generator('cards') as never, generator('quiz') as never, {} as never);
  hidden.push({ school_id: 'a', lesson_id: 'shared' });
  assert.deepEqual(await service.provisionSchoolCurriculum('a'), { units: 1 });
  assert.deepEqual(await service.provisionSchoolCurriculum('b'), { units: 1 });
  assert.deepEqual(calls.sort(), ['cards:extra', 'cards:shared', 'quiz:extra', 'quiz:shared']);
});
