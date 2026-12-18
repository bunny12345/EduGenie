export const SUBJECT_SUGGESTIONS = [
  'Accountancy', 'Art', 'Biology', 'Business Studies', 'Chemistry',
  'Computer', 'Economics', 'English', 'Environmental Studies', 'Geography',
  'Hindi', 'History', 'Kannada', 'Malayalam', 'Mathematics', 'Music',
  'Physical Education', 'Physics', 'Political Science', 'Sanskrit', 'Science',
  'Social Studies', 'Tamil', 'Telugu'
];

const CLASS_SUBJECTS = [
  [5, ['English', 'Mathematics', 'Environmental Studies', 'Hindi', 'Computer', 'Art', 'Music', 'Physical Education']],
  [8, ['English', 'Mathematics', 'Science', 'Social Studies', 'Hindi', 'Sanskrit', 'Computer', 'Art', 'Physical Education']],
  [10, ['English', 'Mathematics', 'Science', 'Physics', 'Chemistry', 'Biology', 'Social Studies', 'History', 'Geography', 'Hindi', 'Computer', 'Physical Education']],
  [12, ['English', 'Mathematics', 'Physics', 'Chemistry', 'Biology', 'Computer', 'Accountancy', 'Business Studies', 'Economics', 'History', 'Geography', 'Political Science', 'Physical Education']],
];

// Common subjects for a class level ("Class 7"); syllabi vary, so this only seeds the empty-subject checklist.
export function classSubjectSuggestions(className) {
  const level = Number(String(className || '').match(/\d+/)?.[0]);
  if (!level) return [];
  return [...(CLASS_SUBJECTS.find(([upTo]) => level <= upTo)?.[1] || [])];
}

// Standard suggestions plus any extra subjects already in use, de-duplicated case-insensitively.
export function subjectSuggestions(extra = []) {
  const byKey = new Map();
  [...SUBJECT_SUGGESTIONS, ...extra].forEach((raw) => {
    const subject = String(raw || '').trim();
    if (subject && !byKey.has(subject.toLowerCase())) byKey.set(subject.toLowerCase(), subject);
  });
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}
