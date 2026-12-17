import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { SupabaseService } from '../supabase.service';

export type ManagedUnit = {
  id: string;
  subject: string;
  title: string;
  class_name: string;
  order_index: number;
  is_active: boolean;
  curriculum_school_id?: string | null;
  curriculum_syllabus?: string | null;
};

export const isManagedUnit = (unit?: Partial<ManagedUnit>) =>
  Boolean(unit?.curriculum_school_id || unit?.curriculum_syllabus);
export const syllabusKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
export const curriculumKey = (value: string) => value.trim().toLowerCase();

export function curriculumRows<T>(result: { data?: T[]; error?: unknown }): T[] {
  if (result.error || !Array.isArray(result.data)) throw new ServiceUnavailableException('Curriculum records could not be read. Please retry.');
  return result.data;
}

// Student/teacher read paths fall back to legacy-only curriculum when the
// shared library cannot be read, so existing features never break; owner
// management (includeHidden) stays strict so failures remain visible.
export async function managedSchoolUnits(db: SupabaseService, schoolId: string, includeHidden = false) {
  if (includeHidden) return readManagedSchoolUnits(db, schoolId, true);
  try {
    return await readManagedSchoolUnits(db, schoolId, false);
  } catch (error) {
    console.warn('Shared curriculum could not be read; using school uploads only', (error as Error)?.message);
    return [];
  }
}

async function readManagedSchoolUnits(db: SupabaseService, schoolId: string, includeHidden: boolean) {
  if (!schoolId) return [];
  const school = curriculumRows<{ syllabus?: string }>(
    await db.client.from('schools').select('syllabus').eq('id', schoolId).limit(1))[0];
  if (!school) return [];
  const [extras, shared, hidden] = await Promise.all([
    db.client.from('lessons').select('*').eq('curriculum_school_id', schoolId).eq('is_active', true),
    school.syllabus ? db.client.from('lessons').select('*').eq('curriculum_syllabus', syllabusKey(school.syllabus)).eq('is_active', true) : { data: [] },
    school.syllabus ? db.client.from('school_curriculum_hidden_units').select('lesson_id').eq('school_id', schoolId) : { data: [] },
  ]);
  const hiddenIds = new Set(curriculumRows<{ lesson_id: string }>(hidden).map((row) => row.lesson_id));
  return [
    ...curriculumRows<ManagedUnit>(extras).map((unit) => ({ ...unit, hidden: false })),
    ...curriculumRows<ManagedUnit>(shared).flatMap((unit) =>
      includeHidden || !hiddenIds.has(unit.id) ? [{ ...unit, hidden: hiddenIds.has(unit.id) }] : []),
  ];
}

export async function assertManagedUnitAccess(
  db: SupabaseService, unit: ManagedUnit, scope: { schoolId?: string; classNames?: string[]; subject?: string },
) {
  if (!scope.schoolId || !unit.is_active ||
      (scope.classNames && !scope.classNames.some((name) => curriculumKey(name) === curriculumKey(unit.class_name))) ||
      (scope.subject && curriculumKey(scope.subject) !== curriculumKey(unit.subject))) {
    throw new ForbiddenException('This unit is not available to your account.');
  }

  if (unit.curriculum_school_id === scope.schoolId) return;
  if (unit.curriculum_syllabus) {
    const [school, hidden] = await Promise.all([
      db.client.from('schools').select('syllabus').eq('id', scope.schoolId).limit(1),
      db.client.from('school_curriculum_hidden_units').select('lesson_id').eq('school_id', scope.schoolId).eq('lesson_id', unit.id).limit(1),
    ]);
    const syllabus = curriculumRows<{ syllabus?: string }>(school)[0]?.syllabus;
    if (syllabus && syllabusKey(syllabus) === unit.curriculum_syllabus && !curriculumRows(hidden).length) return;
  }
  throw new ForbiddenException('This unit is not available to your account.');
}

export async function visibleManagedDecks<T extends { deck_key?: string; lesson_id?: string }>(
  db: SupabaseService, decks: T[], scope: { schoolId: string; className: string },
): Promise<T[]> {
  if (!decks.some((deck) => deck.deck_key?.startsWith('managed:'))) return decks;
  const allowed = new Set((await managedSchoolUnits(db, scope.schoolId))
    .filter((unit) => curriculumKey(unit.class_name) === curriculumKey(scope.className)).map((unit) => unit.id));
  return decks.filter((deck) => !deck.deck_key?.startsWith('managed:') || allowed.has(deck.lesson_id || ''));
}
