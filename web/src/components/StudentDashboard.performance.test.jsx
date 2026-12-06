import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StudentDashboard from './StudentDashboard';
import QuickSamBubble from './QuickSamBubble';
import * as api from '../api';

jest.mock('../api');
jest.mock('./StudentOrchard', () => () => null);
jest.mock('./StudentGames', () => () => null);
jest.mock('./StudentProgress', () => () => null);
jest.mock('./StudentReportCard', () => () => null);
jest.mock('./SamAvatar', () => () => null);
jest.mock('./QuickSamBubble', () => jest.fn(() => null));
jest.mock('./MathMarkdown', () => ({ text, className }) => <span data-testid="formatted-message" className={className}>{text}</span>);

beforeEach(() => {
  QuickSamBubble.mockClear();
  window.location.hash = '';
  Object.values(api).forEach((fn) => {
    if (jest.isMockFunction(fn)) fn.mockReset().mockResolvedValue({});
  });

  api.getDashboard.mockResolvedValue({
    greetingName: 'Student', className: 'Class 8',
    classTeachers: [{ id: 'teacher', name: 'Teacher', subject: 'Science' }],
    announcements: [], streak: { days: 0 },
  });
  api.getStudent.mockResolvedValue({ student: { className: 'Class 8' } });
  api.getHomework.mockResolvedValue({ homework: [] });
  api.getProgress.mockResolvedValue({ subjectScores: [] });
  api.getTests.mockResolvedValue({ tests: [] });
  api.getExamAccess.mockResolvedValue({ exams: [] });
  api.getLibrary.mockResolvedValue({ resources: [] });
  api.getCalendar.mockResolvedValue({ events: [] });
  api.getSettings.mockResolvedValue({ prefs: {} });
  api.checkInReward.mockResolvedValue({ alreadyCheckedIn: true });
});

test('Stop discards a late reply without interrupting the next tutor request', async () => {
  const scroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = jest.fn();
  const today = new Date().toISOString().slice(0, 10);
  localStorage.setItem('sam-autogreeted:conv-student:subject-science:lesson-unit', today);
  api.listCurriculumLessons.mockResolvedValue({ lessons: [{ id: 'unit', title: 'Plants', subject: 'Science' }] });
  api.getChatHistory.mockResolvedValue({ messages: [] });
  let finishFirst;
  let finishSecond;
  api.sendChat
    .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
    .mockImplementationOnce(() => new Promise((resolve) => { finishSecond = resolve; }));
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'AI Tutor', exact: true }));
    const option = await screen.findByRole('option', { name: 'Plants' });
    fireEvent.change(option.parentElement, { target: { value: 'unit' } });
    const input = await screen.findByPlaceholderText(/Ask about Plants/);
    fireEvent.change(input, { target: { value: 'First question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send', exact: true }));
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument();
    const signal = api.sendChat.mock.calls[0][11];
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(signal.aborted).toBe(true);

    fireEvent.change(input, { target: { value: 'Second question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send', exact: true }));
    await act(async () => finishFirst({ reply: 'Old reply' }));
    expect(screen.queryByText('Old reply')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    await act(async () => finishSecond({ reply: 'New reply' }));
    expect(screen.getByText('New reply')).toBeInTheDocument();
  } finally {
    unmount();
    localStorage.removeItem('sam-autogreeted:conv-student:subject-science:lesson-unit');
    Element.prototype.scrollIntoView = scroll;
  }
});

test('Sam records only on request, lets the student edit, and stops a pending reply', async () => {
  const scroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = jest.fn();
  const mediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const oldRecorder = window.MediaRecorder;
  const track = { stop: jest.fn() };
  const getUserMedia = jest.fn().mockResolvedValue({ getTracks: () => [track] });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  class Recorder {
    static isTypeSupported() { return true; }
    constructor() { this.state = 'inactive'; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['voice'], { type: 'audio/webm' }) });
      this.onstop?.();
    }
  }
  window.MediaRecorder = Recorder;
  const today = new Date().toISOString().slice(0, 10);
  localStorage.setItem('sam-autogreeted:conv-student:subject-science:lesson-unit', today);
  api.listCurriculumLessons.mockResolvedValue({ lessons: [{ id: 'unit', title: 'Plants', subject: 'Science' }] });
  api.getChatHistory.mockResolvedValue({ messages: [] });
  api.transcribeTutorAudio.mockResolvedValue({ text: 'Explain plants' });
  let finishReply;
  api.sendChat.mockImplementation(() => new Promise((resolve) => { finishReply = resolve; }));
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'AI Tutor', exact: true }));
    const option = await screen.findByRole('option', { name: 'Plants' });
    fireEvent.change(option.parentElement, { target: { value: 'unit' } });
    await screen.findByPlaceholderText(/Ask about Plants/);
    fireEvent.click(screen.getByRole('button', { name: 'Talk to Sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Talk to Sam' });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 850)));
    expect(getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Record' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Finish' }));
    const transcript = await within(dialog).findByLabelText('Review your question');
    await waitFor(() => expect(transcript).toHaveValue('Explain plants'));
    expect(api.sendChat).not.toHaveBeenCalled();
    fireEvent.change(transcript, { target: { value: 'Explain plant roots' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    expect(api.sendChat.mock.calls[0][1]).toBe('Explain plant roots');
    const signal = api.sendChat.mock.calls[0][11];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));
    expect(signal.aborted).toBe(true);
    await act(async () => finishReply({ reply: 'Late answer' }));
    expect(screen.queryByText('Late answer')).not.toBeInTheDocument();
    expect(track.stop).toHaveBeenCalled();

    let finishTranscription;
    api.transcribeTutorAudio.mockImplementationOnce(() => new Promise((resolve) => { finishTranscription = resolve; }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(api.transcribeTutorAudio).toHaveBeenCalledTimes(2));
    fireEvent.click(within(dialog).getByRole('button', { name: 'End chat with Sam' }));
    fireEvent.click(screen.getByRole('button', { name: 'Talk to Sam' }));
    await act(async () => finishTranscription({ text: 'Old recording' }));
    expect(screen.getByLabelText('Review your question')).toHaveValue('');
  } finally {
    unmount();
    if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
    else delete navigator.mediaDevices;
    window.MediaRecorder = oldRecorder;
    Element.prototype.scrollIntoView = scroll;
    localStorage.removeItem('sam-autogreeted:conv-student:subject-science:lesson-unit');
  }
});

test('unsubmitted homework offers help and opens the existing Home Sam without changing the sidebar', async () => {
  window.location.hash = 'Home/Science';
  api.getHomework.mockResolvedValue({ homework: [
    { id: 'pending', title: 'Plant worksheet', subject: 'Science', status: 'pending', note: 'Explain how leaves work.' },
    { id: 'done', title: 'Completed worksheet', subject: 'Science', status: 'submitted' },
  ] });
  render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  const help = await screen.findByRole('button', { name: 'Ask Sam for help with Plant worksheet' });
  await waitFor(() => expect(help).toBeEnabled());
  expect(screen.queryByRole('button', { name: 'Ask Sam for help with Completed worksheet' })).not.toBeInTheDocument();
  fireEvent.click(help);
  await waitFor(() => expect(QuickSamBubble).toHaveBeenCalled());
  expect(QuickSamBubble.mock.calls.at(-1)[0].homeworkHelpRequest).toEqual({ homeworkId: 'pending' });
  expect(window.location.hash).toBe('#Home');
  expect(screen.getByRole('complementary')).toHaveClass('eg-sidebar');
});

test('submitted teacher feedback uses the math renderer', async () => {
  window.location.hash = 'Home/Science';
  const feedback = String.raw`Check \(\frac{4}{5}\).`;
  api.getHomework.mockResolvedValue({ homework: [
    { id: 'done', title: 'Fractions', subject: 'Science', status: 'submitted', grade: 85, feedback },
  ] });
  render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  expect(await screen.findByTestId('formatted-message')).toHaveTextContent(feedback);
  expect(screen.getByTestId('formatted-message')).toHaveClass('eg-feedback-markdown');
  fireEvent.click(screen.getByRole('button', { name: 'Hide feedback' }));
  expect(screen.queryByTestId('formatted-message')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show feedback' }));
  expect(screen.getByTestId('formatted-message')).toHaveTextContent(feedback);
});

test('scheduled exam access disables homework help before a test is started', async () => {
  window.location.hash = 'Home/Science';
  api.getHomework.mockResolvedValue({ homework: [{ id: 'pending', title: 'Plant worksheet', subject: 'Science', status: 'pending' }] });
  api.getExamAccess.mockResolvedValue({ exams: [{ testId: 'strict', title: 'Strict science exam' }] });
  render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  const help = await screen.findByRole('button', { name: 'Ask Sam for help with Plant worksheet' });
  await waitFor(() => expect(help).toBeDisabled());
  fireEvent.click(help);
  expect(QuickSamBubble).not.toHaveBeenCalled();
  expect(window.location.hash).toBe('#Science');
});

test('Home preserves summary data but does not fetch unopened library, calendar or tutor panels', async () => {
  render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  await waitFor(() => expect(api.getDashboard).toHaveBeenCalledTimes(1));
  expect(await screen.findByText('Good day, Student! 👋')).toBeInTheDocument();
  expect(api.getHomework).toHaveBeenCalledTimes(1);
  expect(api.getProgress).toHaveBeenCalledTimes(1);
  expect(api.getTests).toHaveBeenCalledTimes(1);
  expect(api.getLibrary).not.toHaveBeenCalled();
  expect(api.getCalendar).not.toHaveBeenCalled();
  expect(api.getLearningTimeline).not.toHaveBeenCalled();
  expect(api.getChatHistory).not.toHaveBeenCalled();
  expect(api.listCurriculumLessons).not.toHaveBeenCalled();
  expect(screen.getByRole('complementary')).toHaveClass('eg-sidebar');

  fireEvent.click(screen.getAllByRole('button', { name: 'Library', exact: true })[0]);
  await waitFor(() => expect(api.getLibrary).toHaveBeenCalledTimes(1));
  expect(api.getCalendar).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole('button', { name: 'Home', exact: true })[0]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Library', exact: true })[0]);
  await waitFor(() => expect(api.getLibrary).toHaveBeenCalledTimes(1));
});

test('a parent rerender during session renewal does not reload student data', async () => {
  const { rerender } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  await waitFor(() => expect(api.getDashboard).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(api.getHomework).toHaveBeenCalledTimes(1));
  await act(async () => rerender(<StudentDashboard studentId="student" onLogout={() => {}} />));
  expect(api.getDashboard).toHaveBeenCalledTimes(1);
  expect(api.getHomework).toHaveBeenCalledTimes(1);
  expect(api.getProgress).toHaveBeenCalledTimes(1);
  expect(api.getTests).toHaveBeenCalledTimes(1);
});

test('restored Calendar hash fetches calendar without fetching unrelated homework or tutor data', async () => {
  window.location.hash = 'Calendar';
  render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  await waitFor(() => expect(api.getCalendar).toHaveBeenCalledTimes(1));
  expect(api.getHomework).not.toHaveBeenCalled();
  expect(api.getProgress).not.toHaveBeenCalled();
  expect(api.getTests).not.toHaveBeenCalled();
  expect(api.getChatHistory).not.toHaveBeenCalled();
});

test('subject average card labels the backend mock-test marks and preserves a real zero', async () => {
  window.location.hash = 'Home/Science';
  api.getProgress.mockResolvedValue({
    subjectScores: [{ subject: 'Science', score: 0, assigned: 1, completed: 1, testScore: 0 }],
  });

  render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  expect(await screen.findByText('Average Mock Test Score')).toBeInTheDocument();
  const card = screen.getAllByRole('article').find((article) => within(article).queryByText('Average Mock Test Score'));
  expect(within(card).getByText('0%')).toBeInTheDocument();
  expect(api.getProgress).toHaveBeenCalledTimes(1);
});

test('subject badge counts assigned mock tests before they open, but not completed or expired tests', async () => {
  window.location.hash = 'Home/Science';
  api.getTests.mockResolvedValue({ tests: [
    { id: 'future', title: 'Plant science mock test', subject: ' science ', windowStatus: 'scheduled', startAt: '2099-11-20T08:00:00Z' },
    { id: 'done', title: 'Finished test', subject: 'Science', attempted: true },
    { id: 'past', title: 'Expired test', subject: 'Science', windowStatus: 'expired' },
  ] });
  const { container } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  expect(await screen.findByText('Plant science mock test')).toBeInTheDocument();
  expect(container.querySelector('.eg-subject-pill-badge')).toHaveTextContent(/^1$/);
  expect(screen.queryByRole('button', { name: 'Start', exact: true })).not.toBeInTheDocument();
});

test('a strict test saves answers then freezes both answers and submission after a window interruption', async () => {
  window.location.hash = 'Home/Science';
  const endAt = new Date(Date.now() + 300000).toISOString();
  api.getTests.mockResolvedValue({
    tests: [{ id: 'strict-a', title: 'Strict Science', subject: 'Science', strictMode: true, windowStatus: 'open', endAt }],
  });
  let status = 'active';
  let revision = 0;
  const answers = {};
  const control = () => ({ status, revision: ++revision, answers: { ...answers }, endAt, serverNow: new Date().toISOString() });
  api.startTest.mockResolvedValue({
    success: true, attemptId: 'strict-attempt', strictMode: true, control: control(), answers: {},
    questions: [{ id: 'q', text: '1 + 1?', options: ['Two', 'Three'] }],
  });
  api.controlExam.mockImplementation(async (_attemptId, payload) => {
    if (payload.action === 'pause') status = 'paused';
    if (payload.action === 'save' && status === 'active') Object.assign(answers, payload.answers);
    return { success: true, control: control() };
  });
  const confirmation = jest.spyOn(window, 'confirm').mockReturnValue(true);
  try {
    render(<StudentDashboard studentId="student" onLogout={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start', exact: true }));
    const option = await screen.findByRole('button', { name: 'Two', exact: true });
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('Only your assigning teacher can resume'));
    fireEvent.click(option);
    await waitFor(() => expect(api.controlExam).toHaveBeenCalledWith('strict-attempt', { action: 'save', answers: { q: 0 } }));
    await waitFor(() => expect(option).toBeEnabled());
    await act(async () => window.dispatchEvent(new Event('blur')));
    expect(screen.getByText('Test paused — waiting for your teacher')).toBeInTheDocument();
    expect(option).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Three' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Submit Test' })).toBeDisabled();
    expect(screen.getByText(/⏱/)).toBeInTheDocument();
    expect(api.submitTestAttempt).not.toHaveBeenCalled();
  } finally {
    confirmation.mockRestore();
  }
});
