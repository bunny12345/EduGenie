import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import TeacherDashboard from './TeacherDashboard';
import TeacherReportCards from './TeacherReportCards';
import * as api from '../api';

jest.mock('../api');
jest.mock('./SupportBubble', () => () => null);
jest.mock('./StudentProgress', () => () => null);
jest.mock('./MathMarkdown', () => ({ text, className }) => <span data-testid="formatted-message" className={className}>{text}</span>);

const originalScrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  jest.resetAllMocks();
  Element.prototype.scrollIntoView = jest.fn();
  window.location.hash = '';
  window.localStorage.clear();
  api.getTeacherDashboard.mockResolvedValue({ summary: {} });
  api.getTeacherStudents.mockResolvedValue({ students: [] });
  api.getTeacherAnnouncements.mockResolvedValue({ announcements: [] });
  api.getTests.mockResolvedValue({ tests: [] });
  api.getTeacherAssignedHomework.mockResolvedValue({ assignments: [] });
  api.listCurriculumLessons.mockResolvedValue({ lessons: [] });
  api.getReportCardExams.mockResolvedValue({ exams: [] });
});

afterEach(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

function openDashboard() {
  const result = render(<TeacherDashboard session={{ userId: 'teacher', subject: 'Science' }} onLogout={() => {}} />);
  return { ...result, select: result.container.querySelector('.td-class-banner-select') };
}

test('teacher startup requests the initial roster only once', async () => {
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Science', grades: ['Class 8', 'Class 9'] } });
  openDashboard();
  await waitFor(() => expect(api.getTeacherProfile).toHaveBeenCalledTimes(1));
  await act(async () => {});
  expect(api.getTeacherStudents).toHaveBeenCalledTimes(1);
});

test('a sole registered class is selected even without students', async () => {
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Science', grades: ['Class 9'] } });
  const { select } = openDashboard();
  await waitFor(() => expect(select.value).toBe('Class 9'));
  expect([...select.options].map((option) => option.value)).toContain('Class 9');
  await waitFor(() => expect(api.getTeacherStudents).toHaveBeenCalledWith(expect.objectContaining({ className: 'Class 9' })));
  await waitFor(() => expect(api.listCurriculumLessons).toHaveBeenCalledWith(expect.objectContaining({ className: 'Class 9' })));
});

test('undated homework confirmation shows the schedule returned by the server', async () => {
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Science', grades: ['Class 8'] } });
  const startAt = new Date().toISOString();
  const dueAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  api.assignTeacherHomework.mockResolvedValue({
    success: true,
    created: 1,
    assignments: [{ id: 'hw-1', assignmentGroupId: 'group-1', startAt, dueAt }],
  });
  const { container, select, getByPlaceholderText, getByRole, findByText } = openDashboard();
  await waitFor(() => expect(select.value).toBe('Class 8'));
  expect(await findByText('Leave both dates blank to start when assigned and set the due time 24 hours later.')).toBeInTheDocument();
  fireEvent.change(getByPlaceholderText('Homework title (e.g. Unit 5 – Photosynthesis)'), {
    target: { value: 'Worksheet' },
  });
  fireEvent.click(getByRole('button', { name: '✅ Assign to Class 8' }));
  await waitFor(() => expect(api.assignTeacherHomework).toHaveBeenCalledWith(expect.objectContaining({
    startAt: null,
    dueAt: null,
  })));
  await waitFor(() => expect(container.querySelector('.td-note')).toHaveTextContent(`Due: ${new Date(dueAt).toLocaleString()}`));
});

test.each([
  ['default duration', {}, 30],
  ['saved custom duration', { duration_minutes: 45 }, 45],
])('mock-test assignment uses only a start time and %s', async (_, savedDuration, duration) => {
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Science', grades: ['Class 8'] } });
  api.getTests.mockResolvedValue({ tests: [{
    id: 'test-1', title: 'Fractions quiz', subject: 'Science', className: 'Class 8', status: 'draft', ...savedDuration,
  }] });
  api.assignTest.mockResolvedValue({ success: true, test: { title: 'Fractions quiz' } });
  const { select, getByRole, findByRole, findByText, getByLabelText, queryByLabelText } = openDashboard();
  await waitFor(() => expect(select.value).toBe('Class 8'));
  fireEvent.click(await findByRole('button', { name: /Assigned Tests/ }));
  const assign = await findByRole('button', { name: 'Assign', exact: true });
  fireEvent.click(assign);
  expect(await findByText('Set a start time before assigning this test.')).toBeInTheDocument();
  expect(api.assignTest).not.toHaveBeenCalled();
  expect(queryByLabelText('Closes At')).not.toBeInTheDocument();
  const startValue = '2026-12-10T23:45';
  const start = new Date(startValue);
  const end = new Date(start.getTime() + duration * 60000);
  fireEvent.change(getByLabelText('Starts At'), { target: { value: startValue } });
  expect(getByLabelText('End time for Fractions quiz')).toHaveTextContent(end.toLocaleString());
  fireEvent.click(getByRole('checkbox', { name: /Strict exam/ }));
  fireEvent.click(assign);
  await waitFor(() => expect(api.assignTest).toHaveBeenCalledWith('test-1', {
    startAt: start.toISOString(), endAt: end.toISOString(), strictMode: true,
  }));
});

test('editing a draft duration refreshes its calculated end without changing existing assignments', async () => {
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Science', grades: ['Class 8'] } });
  let draft = { id: 'draft', title: 'Quiz', subject: 'Science', className: 'Class 8', status: 'draft', durationMinutes: 30 };
  const assigned = {
    id: 'assigned', title: 'Older quiz', subject: 'Science', className: 'Class 8', status: 'assigned',
    durationMinutes: 30, startAt: '2026-12-10T09:00:00Z', endAt: '2026-12-10T12:00:00Z',
  };
  api.getTests.mockImplementation(async () => ({ tests: [draft, assigned] }));
  api.listTestQuestions.mockResolvedValue({ questions: [] });
  api.updateTest.mockImplementation(async (_, payload) => {
    draft = { ...draft, ...payload };
    return { test: draft };
  });
  api.assignTest.mockResolvedValue({ success: true, test: { title: 'Quiz' } });
  const { select, findByRole, getByLabelText, getByRole, getAllByRole, getAllByPlaceholderText, getByText } = openDashboard();
  await waitFor(() => expect(select.value).toBe('Class 8'));
  fireEvent.click(await findByRole('button', { name: /Assigned Tests/ }));
  await findByRole('button', { name: 'Assign', exact: true });
  const start = new Date('2026-12-10T09:00');
  fireEvent.change(getByLabelText('Starts At'), { target: { value: '2026-12-10T09:00' } });
  fireEvent.click(getAllByRole('button', { name: 'Edit', exact: true })[0]);
  await findByRole('button', { name: 'Save Changes' });
  fireEvent.change(getAllByPlaceholderText('Duration (minutes)')[1], { target: { value: '60' } });
  fireEvent.click(getByRole('button', { name: 'Save Changes' }));
  const end = new Date(start.getTime() + 60 * 60000);
  await waitFor(() => expect(getByLabelText('End time for Quiz')).toHaveTextContent(end.toLocaleString()));
  expect(getByText(`Attempt window: ${new Date(assigned.startAt).toLocaleString()} → ${new Date(assigned.endAt).toLocaleString()}`)).toBeInTheDocument();
  fireEvent.click(getByRole('button', { name: 'Assign', exact: true }));
  await waitFor(() => expect(api.assignTest).toHaveBeenCalledWith('draft', {
    startAt: start.toISOString(), endAt: end.toISOString(), strictMode: false,
  }));
});

test('multiple registered classes are offered even if the roster contains one', async () => {
  api.getTeacherStudents.mockResolvedValue({ students: [{ id: 's1', name: 'Alex', className: 'Class 8' }] });
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Science', grades: ['Class 8', 'Class 9'] } });
  for (const name of ['getTeacherStudentSubjectProgress', 'getTeacherStudentDeliveryStatus', 'getTeacherStudentHomework', 'getTeacherStudentTestAttempts']) {
    api[name].mockResolvedValue({});
  }
  const { select } = openDashboard();
  await waitFor(() => expect([...select.options].map((option) => option.value)).toContain('Class 9'));
  expect(select.value).toBe('all');
  await act(async () => fireEvent.change(select, { target: { value: 'Class 9' } }));
  expect(select.value).toBe('Class 9');
});

test('a renewed session does not reload teacher data or reset the selected class', async () => {
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Science', grades: ['Class 8', 'Class 9'] } });
  const { container, rerender } = render(
    <TeacherDashboard session={{ userId: 'teacher', subject: 'Science', token: 'old' }} onLogout={() => {}} />
  );
  const select = container.querySelector('.td-class-banner-select');
  await waitFor(() => expect([...select.options].map((option) => option.value)).toContain('Class 9'));
  await act(async () => fireEvent.change(select, { target: { value: 'Class 9' } }));
  await waitFor(() => expect(api.listCurriculumLessons).toHaveBeenCalledWith(expect.objectContaining({ className: 'Class 9' })));
  const requests = api.getTeacherProfile.mock.calls.length;
  const lessons = api.listCurriculumLessons.mock.calls.length;
  await act(async () => rerender(
    <TeacherDashboard session={{ userId: 'teacher', subject: 'Science', token: 'new' }} onLogout={() => {}} />
  ));
  expect(select.value).toBe('Class 9');
  expect(api.getTeacherProfile).toHaveBeenCalledTimes(requests);
  expect(api.listCurriculumLessons).toHaveBeenCalledTimes(lessons);
});

test('a manual class choice is preserved when a delayed profile arrives', async () => {
  let resolveProfile;
  api.getTeacherProfile.mockReturnValue(new Promise((resolve) => { resolveProfile = resolve; }));
  api.getTeacherStudents.mockResolvedValue({ students: [{ name: 'Alex', className: 'Class 8' }] });
  const { select } = openDashboard();
  await waitFor(() => expect([...select.options].map((option) => option.value)).toContain('Class 8'));
  await act(async () => fireEvent.change(select, { target: { value: 'Class 8' } }));
  await act(async () => fireEvent.change(select, { target: { value: 'all' } }));
  await act(async () => resolveProfile({ profile: { subject: 'Science', grades: ['Class 8'] } }));
  expect(select.value).toBe('all');
});

test('report cards select the sole assigned class but ask multi-class teachers to choose', async () => {
  const { getByRole, rerender } = render(
    <TeacherReportCards classOptions={['Class 9']} autoSelectSingle />
  );
  await waitFor(() => expect(api.getReportCardExams).toHaveBeenCalledWith('Class 9'));
  expect(getByRole('combobox').value).toBe('Class 9');
  rerender(<TeacherReportCards classOptions={['Class 8', 'Class 9']} />);
  expect(getByRole('combobox').value).toBe('Class 9');
});

test('report cards do not choose a class when multiple are assigned', async () => {
  const { getByRole } = render(<TeacherReportCards classOptions={['Class 8', 'Class 9']} />);
  const select = getByRole('combobox');
  expect(select.value).toBe('');
  expect(api.getReportCardExams).not.toHaveBeenCalled();
  await act(async () => fireEvent.change(select, { target: { value: 'Class 8' } }));
  expect(api.getReportCardExams).toHaveBeenCalledWith('Class 8');
});

test('teacher assistant formats AI replies but preserves teacher messages and voice controls', async () => {
  const formula = String.raw`**Half** is \(\frac{1}{2}\).`;
  const teacherText = String.raw`Explain \(1/2\)`;
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Mathematics', grades: ['Class 8'] } });
  api.listCurriculumLessons.mockResolvedValue({ lessons: [{ id: 'unit', title: 'Fractions', subject: 'Mathematics' }] });
  api.getChatHistory.mockResolvedValue({ messages: [
    { id: 'user', role: 'user', text: teacherText },
    { id: 'ai', role: 'ai', text: formula }
  ] });
  const { getByRole, findByRole, findByText, getByTestId } = openDashboard();
  fireEvent.click(getByRole('button', { name: /AI Assistant/i }));
  const lesson = await findByRole('option', { name: 'Fractions' });
  fireEvent.change(lesson.parentElement, { target: { value: 'unit' } });
  await findByText(formula);
  expect(getByTestId('formatted-message')).toHaveTextContent(formula);
  expect(getByTestId('formatted-message')).toHaveClass('eg-ai-msg-markdown');
  expect(getByRole('button', { name: 'Play Voice' })).toBeInTheDocument();
  expect(getByTextWithoutFormatting(teacherText)).toBeInTheDocument();
});

test('teacher assistant sends the teacher-scoped unit conversation and displays its reply', async () => {
  const suggestion = 'What should I cover next in Fractions?';
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Mathematics', grades: ['Class 8'] } });
  api.listCurriculumLessons.mockResolvedValue({ lessons: [{ id: 'unit', title: 'Fractions', subject: 'Mathematics' }] });
  api.getChatHistory.mockResolvedValue({ success: true, messages: [] });
  api.sendChat.mockResolvedValue({ success: true, reply: 'Use fraction strips for this lesson.', followups: [suggestion] });
  const { getByRole, findByRole, findByText, getByPlaceholderText, queryByRole, container } = openDashboard();
  fireEvent.click(getByRole('button', { name: /AI Assistant/i }));
  const lesson = await findByRole('option', { name: 'Fractions' });
  fireEvent.change(lesson.parentElement, { target: { value: 'unit' } });
  await waitFor(() => expect(api.getChatHistory).toHaveBeenCalledWith(
    'teacher-teacher', 'conv-teacher-teacher:subject-mathematics:lesson-unit'
  ));
  fireEvent.change(getByPlaceholderText('Ask about Fractions... (Enter to send)'), { target: { value: 'Explain fractions' } });
  fireEvent.click(getByRole('button', { name: 'Send', exact: true }));
  await findByText('Use fraction strips for this lesson.');
  expect(queryByRole('button', { name: suggestion })).not.toBeInTheDocument();
  expect(container.querySelector('.eg-ai-followups')).toBeNull();
  const args = api.sendChat.mock.calls[0];
  expect(args[0]).toBe('teacher-teacher');
  expect(args[1]).toBe('Explain fractions');
  expect(args[3]).toBe('conv-teacher-teacher:subject-mathematics:lesson-unit');
  expect(args.slice(8, 11)).toEqual(['unit', 'Fractions', 'Mathematics']);
  expect(getByPlaceholderText('Ask about Fractions... (Enter to send)')).toBeEnabled();
});

function getByTextWithoutFormatting(text) {
  const node = document.querySelector('.ai-msg.user');
  expect(node).toHaveTextContent(text);
  expect(node.querySelector('[data-testid="formatted-message"]')).toBeNull();
  return node;
}

test('autocorrection feedback has an editable source and formatted preview', async () => {
  const formula = String.raw`Check \(\frac{4}{5}\).`;
  api.getTeacherProfile.mockResolvedValue({ profile: { subject: 'Mathematics', grades: ['Class 8'] } });
  api.getTeacherStudents.mockResolvedValue({ students: [{ id: 's1', name: 'Alex', className: 'Class 8' }] });
  api.getTeacherStudentHomework.mockResolvedValue({ homework: [
    { id: 'hw', title: 'Fractions', subject: 'Mathematics', status: 'submitted', className: 'Class 8', latestAnswerText: 'My answer' }
  ] });
  api.getTeacherHomeworkAttempts.mockResolvedValue({ attempts: [] });
  api.getTeacherStudentSubjectProgress.mockResolvedValue({});
  api.getTeacherStudentDeliveryStatus.mockResolvedValue({});
  api.getTeacherStudentTestAttempts.mockResolvedValue({});
  api.aiGradeTeacherHomework.mockResolvedValue({ success: true, score: 80, feedback: formula });
  api.gradeTeacherHomework.mockResolvedValue({ success: true });
  const { getByRole, findByRole, getByPlaceholderText, getByTestId } = openDashboard();
  fireEvent.click(getByRole('button', { name: /Students/i }));
  fireEvent.click(await findByRole('button', { name: /Autocorrect/i }));
  await waitFor(() => expect(getByPlaceholderText('Feedback for student')).toHaveValue(formula));
  expect(getByTestId('formatted-message')).toHaveTextContent(formula);
  const revised = String.raw`Recheck \(\frac{3}{4}\).`;
  fireEvent.change(getByPlaceholderText('Feedback for student'), { target: { value: revised } });
  expect(getByTestId('formatted-message')).toHaveTextContent(revised);
  fireEvent.click(getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(api.gradeTeacherHomework).toHaveBeenCalledWith('hw', expect.objectContaining({ feedback: revised })));
});
