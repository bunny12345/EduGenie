export function normalizeSchoolSyllabus(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const syllabus = value.trim();
  return syllabus && syllabus.length <= 160 ? syllabus : null;
}
