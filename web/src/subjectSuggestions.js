export const SUBJECT_SUGGESTIONS = [
  'Accountancy', 'Art', 'Biology', 'Business Studies', 'Chemistry',
  'Computer', 'Economics', 'English', 'Environmental Studies', 'Geography',
  'Hindi', 'History', 'Kannada', 'Malayalam', 'Mathematics', 'Music',
  'Physical Education', 'Physics', 'Political Science', 'Sanskrit', 'Science',
  'Social Studies', 'Tamil', 'Telugu'
];

// Standard suggestions plus any extra subjects already in use, de-duplicated case-insensitively.
export function subjectSuggestions(extra = []) {
  const byKey = new Map();
  [...SUBJECT_SUGGESTIONS, ...extra].forEach((raw) => {
    const subject = String(raw || '').trim();
    if (subject && !byKey.has(subject.toLowerCase())) byKey.set(subject.toLowerCase(), subject);
  });
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}
