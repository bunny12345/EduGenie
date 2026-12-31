import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StudentDashboard from './StudentDashboard';
import QuickSamBubble from './QuickSamBubble';
import StudentProgress from './StudentProgress';
import * as api from '../api';

jest.mock('../api');
jest.mock('./StudentOrchard', () => () => null);
jest.mock('./StudentGames', () => () => null);
jest.mock('./StudentProgress', () => jest.fn(() => null));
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
  api.unitMasteryPath.mockResolvedValue({ success: true, path: null });
  api.getLibrary.mockResolvedValue({ resources: [] });
  api.getCalendar.mockResolvedValue({ events: [] });
  api.getSettings.mockResolvedValue({ prefs: {} });
  api.checkInReward.mockResolvedValue({ alreadyCheckedIn: true });
});

test('Home background appears only on student Home', async () => {
  const { container, unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    const main = container.querySelector('.eg-main');
    expect(main).toHaveClass('eg-main-home-world');
    fireEvent.click(screen.getByRole('button', { name: 'Homework', exact: true }));
    expect(main).not.toHaveClass('eg-main-home-world');
    fireEvent.click(screen.getByRole('button', { name: 'Home', exact: true }));
    expect(main).toHaveClass('eg-main-home-world');
    fireEvent.click((await screen.findByText('Science')).closest('article'));
    expect(main).not.toHaveClass('eg-main-home-world');
  } finally {
    unmount();
  }
});

test('glass theme applies only to the four requested student pages', () => {
  const { container, unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    const main = container.querySelector('.eg-main');
    const nav = within(container.querySelector('.eg-nav'));
    for (const page of ['Progress', 'Games', 'Calendar', 'Report Card']) {
      fireEvent.click(nav.getByRole('button', { name: page, exact: true }));
      expect(main).toHaveClass('eg-main-glass-pages');
    }
    fireEvent.click(nav.getByRole('button', { name: 'Homework', exact: true }));
    expect(main).not.toHaveClass('eg-main-glass-pages');
  } finally {
    unmount();
  }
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
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI Tutor', exact: true }));
    });
    fireEvent.click(await screen.findByRole('option', { name: 'Science' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Plants' }));
    const input = await screen.findByPlaceholderText(/Ask about Plants/);
    expect(api.unitMasteryPath.mock.calls.map(([id, , action]) => [id, action])).toEqual([['unit', { action: 'prepare' }]]);
    fireEvent.change(input, { target: { value: 'First question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send', exact: true }));
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument();
    const signal = api.sendChat.mock.calls[0][11];
    act(() => api.sendChat.mock.calls[0][12]('A partial reply'));
    expect(screen.getByLabelText("Sam's reply in progress")).toHaveTextContent('A partial reply');
    expect(screen.queryByRole('button', { name: 'Play Voice' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(signal.aborted).toBe(true);
    expect(screen.queryByText('A partial reply')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Second question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send', exact: true }));
    act(() => {
      api.sendChat.mock.calls[0][12]('Stale text');
      api.sendChat.mock.calls[1][12]('New partial reply');
    });
    expect(screen.queryByText('Stale text')).not.toBeInTheDocument();
    expect(screen.getByLabelText("Sam's reply in progress")).toHaveTextContent('New partial reply');
    await act(async () => finishFirst({ reply: 'Old reply' }));
    expect(screen.queryByText('Old reply')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    await act(async () => finishSecond({ reply: 'New reply' }));
    expect(screen.getByText('New reply')).toBeInTheDocument();
    expect(screen.queryByLabelText("Sam's reply in progress")).not.toBeInTheDocument();
  } finally {
    unmount();
    localStorage.removeItem('sam-autogreeted:conv-student:subject-science:lesson-unit');
    Element.prototype.scrollIntoView = scroll;
  }
});

test('guided tutor pickers show only the chosen subject units even when an older read finishes late', async () => {
  const scroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = jest.fn();
  const seenKey = 'sam-autogreeted:conv-student:subject-mathematics:lesson-math-unit';
  localStorage.setItem(seenKey, new Date().toISOString().slice(0, 10));
  window.location.hash = 'AI Tutor/Science';
  api.getDashboard.mockResolvedValue({
    className: 'Class 8', announcements: [], streak: { days: 0 },
    classTeachers: [
      { id: 'science', subject: 'Science' }, { id: 'math', subject: 'Mathematics' },
    ],
  });
  let finishScience;
  const science = new Promise((resolve) => { finishScience = resolve; });
  api.listCurriculumLessons.mockImplementation(({ subject }) => subject === 'Science' ? science
    : Promise.resolve({ lessons: [{ id: 'math-unit', title: 'Fractions', subject: 'Mathematics' }] }));
  api.getChatHistory.mockResolvedValue({ messages: [] });
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    await waitFor(() => expect(api.listCurriculumLessons).toHaveBeenCalledWith({ className: 'Class 8', subject: 'Science' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Mathematics' }));
    expect(api.sendChat).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('option', { name: 'Fractions' }));
    await screen.findByPlaceholderText(/Ask about Fractions/);
    await act(async () => finishScience({ lessons: [{ id: 'science-unit', title: 'Plants', subject: 'Science' }] }));
    expect(screen.getByRole('combobox', { name: 'Subject' })).toHaveTextContent('Mathematics');
    expect(screen.getByRole('combobox', { name: 'Unit' })).toHaveTextContent('Fractions');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(api.sendChat).not.toHaveBeenCalled();
  } finally {
    unmount();
    localStorage.removeItem(seenKey);
    Element.prototype.scrollIntoView = scroll;
  }
});

test('Sam uses one mic to record, automatically send and cancel a pending reply', async () => {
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
    fireEvent.click(await screen.findByRole('option', { name: 'Science' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Plants' }));
    await screen.findByPlaceholderText(/Ask about Plants/);
    fireEvent.click(screen.getByRole('button', { name: 'Talk to Sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Talk to Sam' });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 850)));
    expect(getUserMedia).not.toHaveBeenCalled();

    expect(within(dialog).queryByLabelText('Review your question')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ask by voice' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Stop and send' }));
    await waitFor(() => expect(api.sendChat).toHaveBeenCalledTimes(1));
    expect(api.sendChat.mock.calls[0][1]).toBe('Explain plants');
    const signal = api.sendChat.mock.calls[0][11];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop Sam replying' }));
    expect(signal.aborted).toBe(true);
    await act(async () => finishReply({ reply: 'Late answer' }));
    expect(screen.queryByText('Late answer')).not.toBeInTheDocument();
    expect(track.stop).toHaveBeenCalled();

    let finishTranscription;
    api.transcribeTutorAudio.mockImplementationOnce(() => new Promise((resolve) => { finishTranscription = resolve; }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ask by voice' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Stop and send' }));
    await waitFor(() => expect(api.transcribeTutorAudio).toHaveBeenCalledTimes(2));
    fireEvent.click(within(dialog).getByRole('button', { name: 'End chat with Sam' }));
    fireEvent.click(screen.getByRole('button', { name: 'Talk to Sam' }));
    await act(async () => finishTranscription({ text: 'Old recording' }));
    expect(api.sendChat).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Review your question')).not.toBeInTheDocument();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 850)));
    api.transcribeTutorAudio.mockResolvedValueOnce({ text: '' });
    const reopened = screen.getByRole('dialog', { name: 'Talk to Sam' });
    fireEvent.click(within(reopened).getByRole('button', { name: 'Ask by voice' }));
    fireEvent.click(await within(reopened).findByRole('button', { name: 'Stop and send' }));
    await within(reopened).findByText('I could not catch that. Try again!');
    expect(api.sendChat).toHaveBeenCalledTimes(1);
    getUserMedia.mockRejectedValueOnce(new Error('permission denied'));
    fireEvent.click(within(reopened).getByRole('button', { name: 'Ask by voice' }));
    await within(reopened).findByText('Microphone permission denied or unavailable.');
    expect(api.sendChat).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
    else delete navigator.mediaDevices;
    window.MediaRecorder = oldRecorder;
    Element.prototype.scrollIntoView = scroll;
    localStorage.removeItem('sam-autogreeted:conv-student:subject-science:lesson-unit');
  }
});

test.each(['en-US', 'te-IN', 'prefetched-English', 'stop-prefetched-English', 'short-English', 'fallback-English'])('Tutor Sam starts short audio promptly in %s and cancels pending voice', async (mode) => {
  const prefetched = mode.includes('prefetched');
  const short = mode === 'short-English';
  const fallback = mode === 'fallback-English';
  const language = prefetched || short || fallback ? 'en-US' : mode;
  const oldAudio = window.Audio;
  const oldContext = window.AudioContext;
  const oldSpeech = window.speechSynthesis;
  const oldUtterance = window.SpeechSynthesisUtterance;
  const scroll = Element.prototype.scrollIntoView;
  const createUrl = URL.createObjectURL;
  const revokeUrl = URL.revokeObjectURL;
  Element.prototype.scrollIntoView = jest.fn();
  URL.createObjectURL = jest.fn(() => 'blob:fixture');
  URL.revokeObjectURL = jest.fn();
  const players = [];
  const utterances = [];
  if (fallback) {
    window.speechSynthesis = {
      speaking: false, getVoices: () => [], cancel: jest.fn(),
      addEventListener: jest.fn(), removeEventListener: jest.fn(),
      speak: jest.fn((utterance) => { utterances.push(utterance); utterance.onstart?.(); }),
    };
    window.SpeechSynthesisUtterance = function(text) { this.text = text; };
  }
  window.Audio = jest.fn(() => {
    const audio = { pause: jest.fn(), play: jest.fn(() => {
      if (fallback) return Promise.reject(new Error('audio unavailable'));
      audio.onplaying?.();
      return Promise.resolve();
    }) };
    players.push(audio);
    return audio;
  });
  window.AudioContext = class {
    state = 'suspended';
    resume() { return new Promise(() => {}); }
    close() { return Promise.resolve(); }
  };
  const text = short ? 'First safe sentence.' : `First safe sentence. ${'Keep thinking about the concept. '.repeat(20)}`.trim();
  const script = `Verified first sentence. ${text}`;
  const expected = language === 'en-US' ? text : script;
  let finishRemainder;
  const remainder = new Promise((resolve) => { finishRemainder = resolve; });
  const tts = { audioBase64: 'YXVkaW8=', mimeType: 'audio/mpeg' };
  if (!prefetched) api.generateLocalTtsAudio.mockResolvedValueOnce(tts);
  if (!short) api.generateLocalTtsAudio.mockReturnValueOnce(remainder);
  api.prepareSamSpeech.mockResolvedValue({ speechText: script });
  api.sendChat.mockResolvedValue({ success: true, reply: text, speechLanguage: language, speechSubject: 'Science' });
  let releaseVoice;
  if (prefetched) {
    const voiceReady = new Promise((resolve) => { releaseVoice = resolve; });
    api.sendChat.mockImplementationOnce(async (...args) => {
      const result = { success: true, reply: text.replace('sentence.', 'sentence \u{1f355}.'), speechLanguage: 'en-US', speechSubject: 'Science' };
      args[13].onReply(result, true);
      await voiceReady;
      return { ...result, voiceStart: { ...tts, text: 'First safe sentence.' } };
    });
  }
  api.listCurriculumLessons.mockResolvedValue({ lessons: [{ id: 'unit', title: 'Plants', subject: 'Science' }] });
  api.getChatHistory.mockResolvedValue({ messages: [{ role: 'ai', message: 'Previous answer' }] });
  const key = 'sam-autogreeted:conv-student:subject-science:lesson-unit';
  localStorage.setItem(key, new Date().toISOString().slice(0, 10));
  jest.useFakeTimers();
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'AI Tutor', exact: true }));
    fireEvent.click(await screen.findByRole('option', { name: 'Science' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Plants' }));
    const questionInput = await screen.findByPlaceholderText(/Ask about Plants/);
    fireEvent.click(screen.getByRole('button', { name: 'Talk to Sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Talk to Sam' });
    fireEvent.change(questionInput, { target: { value: 'Explain plants' } });
    fireEvent.change(screen.getByRole('slider', { name: 'Voice speed' }), { target: { value: '0.8' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send', exact: true })); });
    if (prefetched) {
      expect(players).toHaveLength(0);
      expect(api.generateLocalTtsAudio).not.toHaveBeenCalled();
      expect(within(dialog).getByText(/First safe sentence/)).toBeInTheDocument();
      fireEvent.change(screen.getByRole('slider', { name: 'Voice speed' }), { target: { value: '0.6' } });
      if (mode === 'stop-prefetched-English') {
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Stop Sam replying' })); });
        await act(async () => releaseVoice());
        expect(players).toHaveLength(0);
        expect(api.generateLocalTtsAudio).not.toHaveBeenCalled();
        expect(within(dialog).getAllByText(/First safe sentence/)).toHaveLength(1);
        return;
      }
      await act(async () => releaseVoice());
    }
    expect(players).toHaveLength(1);
    expect(players[0].play).toHaveBeenCalledTimes(1);
    expect(players[0].playbackRate).toBe(prefetched ? 0.6 : 0.8);
    fireEvent.change(screen.getByRole('slider', { name: 'Voice speed' }), { target: { value: '1.8' } });
    expect(players[0].playbackRate).toBe(1.8);
    if (fallback) {
      expect(utterances).toHaveLength(2);
      expect(utterances.at(-1).rate).toBe(1.8);
      expect(utterances.at(-1).text).toBe(utterances[0].text);
    }
    expect(api.generateLocalTtsAudio).toHaveBeenCalledTimes(prefetched || short ? 1 : 2);
    const calls = api.generateLocalTtsAudio.mock.calls;
    if (!prefetched) expect(calls[0][0].length).toBeLessThanOrEqual(160);
    expect([...(prefetched ? ['First safe sentence.'] : []), ...calls.map((call) => call[0])].join(' ')).toBe(expected);
    expect(calls.every((call) => call[6] === (language !== 'en-US'))).toBe(true);
    expect(calls.every((call) => call[4] === 1)).toBe(true);
    if (language === 'en-US') expect(api.prepareSamSpeech).not.toHaveBeenCalled();
    else expect(api.prepareSamSpeech).toHaveBeenCalledWith(text, 'te-IN', 'student', 'Science', expect.any(AbortSignal));
    if (mode === 'en-US') {
      await act(async () => players[0].onended());
      fireEvent.change(screen.getByRole('slider', { name: 'Voice speed' }), { target: { value: '0.6' } });
      await act(async () => finishRemainder(tts));
      expect(players).toHaveLength(2);
      expect(players[1].playbackRate).toBe(0.6);
    }
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop Sam speaking' }));
    expect(calls.at(-1)[7].aborted).toBe(true);
    await act(async () => finishRemainder(tts));
    expect(players).toHaveLength(mode === 'en-US' ? 2 : 1);
    expect(players.at(-1).pause).toHaveBeenCalled();
  } finally {
    unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
    window.Audio = oldAudio;
    window.AudioContext = oldContext;
    window.speechSynthesis = oldSpeech;
    window.SpeechSynthesisUtterance = oldUtterance;
    URL.createObjectURL = createUrl;
    URL.revokeObjectURL = revokeUrl;
    Element.prototype.scrollIntoView = scroll;
    localStorage.removeItem(key);
  }
});

test('message Play Voice uses current speed once and reuses normal-speed cached audio', async () => {
  const oldAudio = window.Audio;
  const scroll = Element.prototype.scrollIntoView;
  const createUrl = URL.createObjectURL;
  const revokeUrl = URL.revokeObjectURL;
  Element.prototype.scrollIntoView = jest.fn();
  URL.createObjectURL = jest.fn(() => 'blob:fixture');
  URL.revokeObjectURL = jest.fn();
  const players = [];
  window.Audio = jest.fn(() => {
    const player = { play: jest.fn().mockResolvedValue(), pause: jest.fn() };
    players.push(player);
    return player;
  });
  api.listCurriculumLessons.mockResolvedValue({ lessons: [{ id: 'unit', title: 'Plants', subject: 'Science' }] });
  api.getChatHistory.mockResolvedValue({ messages: [{ role: 'ai', message: 'Leaves use sunlight to make food.' }] });
  let ready;
  api.generateLocalTtsAudio.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
  const key = 'sam-autogreeted:conv-student:subject-science:lesson-unit';
  localStorage.setItem(key, new Date().toISOString().slice(0, 10));
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'AI Tutor', exact: true }));
    fireEvent.click(await screen.findByRole('option', { name: 'Science' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Plants' }));
    await screen.findByRole('button', { name: 'Play Voice' });
    fireEvent.change(screen.getByRole('slider', { name: 'Voice speed' }), { target: { value: '0.6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Play Voice' }));
    await waitFor(() => expect(api.generateLocalTtsAudio).toHaveBeenCalledTimes(1));
    expect(api.generateLocalTtsAudio.mock.calls[0][4]).toBe(1);
    fireEvent.change(screen.getByRole('slider', { name: 'Voice speed' }), { target: { value: '1.8' } });
    await act(async () => ready({ audioBase64: 'YXVkaW8=', mimeType: 'audio/mpeg' }));
    expect(players[0].playbackRate).toBe(1.8);
    fireEvent.change(screen.getByRole('slider', { name: 'Voice speed' }), { target: { value: '0.6' } });
    expect(players[0].playbackRate).toBe(0.6);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Voice' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Play Voice' })));
    expect(api.generateLocalTtsAudio).toHaveBeenCalledTimes(1);
    expect(players[1].playbackRate).toBe(0.6);
  } finally {
    unmount();
    window.Audio = oldAudio;
    Element.prototype.scrollIntoView = scroll;
    URL.createObjectURL = createUrl;
    URL.revokeObjectURL = revokeUrl;
    localStorage.removeItem(key);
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

  fireEvent.click(screen.getAllByRole('button', { name: 'Visual Learning', exact: true })[0]);
  await waitFor(() => expect(api.getLibrary).toHaveBeenCalledTimes(1));
  expect(api.getCalendar).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole('button', { name: 'Home', exact: true })[0]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Visual Learning', exact: true })[0]);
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

test.each([false, true])('sign-in preloads pages and prepares Unit Mastery without selection (exam blocked: %s)', async (blocked) => {
  jest.useFakeTimers();
  api.getExamAccess.mockResolvedValue({ exams: blocked ? [{ testId: 'strict-exam' }] : [] });
  api.listCurriculumLessons.mockResolvedValue({ success: true, lessons: [
    { id: 'plants', title: 'Plants', subject: 'Science' },
    { id: 'light', title: 'Light', subject: 'Science' },
  ] });
  const report = { success: true, score: 400 };
  api.getOrchard.mockResolvedValue({ success: true, trees: [{ subjectKey: 'science' }] });
  api.getOrchardTree.mockResolvedValue({ success: true, subjectKey: 'science' });
  api.getLearningScore.mockResolvedValue(report);
  api.getGamesCatalog.mockResolvedValue({ success: true, games: [] });
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    expect(api.getLearningScore).not.toHaveBeenCalled();
    await act(async () => {});
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(api.getOrchard).toHaveBeenCalledWith('student');
    expect(api.getOrchardTree).toHaveBeenCalledWith('student', 'science');
    expect(api.getLearningScore).toHaveBeenCalledWith('student');
    expect(api.getGamesCatalog).toHaveBeenCalledTimes(1);
    expect(api.unitMasteryPath.mock.calls.filter(([, , action]) => action).map(([id, , action]) => [id, action])).toEqual(blocked ? [] : [
      ['plants', { action: 'prepare' }], ['light', { action: 'prepare' }],
    ]);
    // Each saved path is then read ahead of time, without starting one.
    expect(api.unitMasteryPath.mock.calls.filter(([, , action]) => !action).map(([id]) => id)).toEqual(blocked ? [] : ['plants', 'light']);
    expect(api.visualLessons).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Progress', exact: true })); });
    expect(StudentProgress.mock.calls.at(-1)[0].initialData).toBe(report);
  } finally {
    unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});

test('sign-in prepares Units even while unrelated page preloads are still pending', async () => {
  jest.useFakeTimers();
  let finishOrchard;
  let finishReport;
  api.getOrchard.mockImplementation(() => new Promise((resolve) => { finishOrchard = resolve; }));
  api.getLearningScore.mockImplementation(() => new Promise((resolve) => { finishReport = resolve; }));
  api.listCurriculumLessons.mockResolvedValue({ lessons: [{ id: 'plants', subject: 'Science' }] });
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    await act(async () => {});
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(api.unitMasteryPath).toHaveBeenCalledWith('plants', expect.any(AbortSignal), { action: 'prepare' });
  } finally {
    unmount();
    await act(async () => {
      finishOrchard?.({ success: true, trees: [] });
      finishReport?.({ success: true });
    });
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});

test('sign-in preparation resumes when a background tab becomes visible', async () => {
  jest.useFakeTimers();
  const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  api.listCurriculumLessons.mockResolvedValue({ lessons: [{ id: 'plants', subject: 'Science' }] });
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    await act(async () => {});
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(api.unitMasteryPath).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    // One preparation followed by one saved-path read.
    expect(api.unitMasteryPath).toHaveBeenCalledTimes(2);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(api.unitMasteryPath).toHaveBeenCalledTimes(2);
  } finally {
    unmount();
    visibility.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});

test('closing the student portal cancels Mastery preparation and does not request the next Unit', async () => {
  jest.useFakeTimers();
  api.listCurriculumLessons.mockResolvedValue({ lessons: [
    { id: 'plants', subject: 'Science' }, { id: 'light', subject: 'Science' },
  ] });
  let finish;
  api.unitMasteryPath.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const { unmount } = render(<StudentDashboard studentId="student" onLogout={() => {}} />);
  try {
    await act(async () => {});
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(api.unitMasteryPath).toHaveBeenCalledTimes(1);
    const signal = api.unitMasteryPath.mock.calls[0][1];
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { finish({ success: true, path: null }); });
    expect(api.unitMasteryPath).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});
