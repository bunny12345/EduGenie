import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import VisualLearning, { SceneStage, VisualPlayer, VisualPartsPlayer } from './VisualLearning';
import OwnerVisualLearning from './OwnerVisualLearning';
import { ownerVisualLearningRequest, visualLessons } from '../api';

let mockAsked;
jest.mock('./QuickSamBubble', () => function MockQuickSam({ video, openRequest }) {
  const React = require('react');
  React.useEffect(() => { if (openRequest) mockAsked = video.getMoment(); }, [openRequest]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div data-testid="quick-sam" />;
});
jest.mock('../api', () => ({
  visualLessons: jest.fn(),
  ownerVisualLearningRequest: jest.fn(),
  visualMediaUrl: (path) => path || '',
}));

beforeAll(() => {
  window.HTMLMediaElement.prototype.load = jest.fn();
  window.HTMLMediaElement.prototype.play = jest.fn(() => Promise.resolve());
  window.HTMLMediaElement.prototype.pause = jest.fn();
});
beforeEach(() => { visualLessons.mockReset(); ownerVisualLearningRequest.mockReset(); });

const video = {
  id: 'video-1', title: 'Arithmetic Sequences', lastScene: 0,
  scenes: [
    { type: 'title', heading: 'Patterns that grow', durationMs: 4000, audioUrl: '/a/0', words: [], items: [{ text: 'Equal steps', at: 0 }] },
    { type: 'gain', heading: 'What you gain', durationMs: 6000, audioUrl: '/a/1', words: [], items: [{ title: 'Plan ahead', text: 'Predict any term', at: 0 }] },
  ],
};

test('lists ready and upcoming Units and opens a ready video', async () => {
  visualLessons.mockImplementation((path) => Promise.resolve(path
    ? { lessonId: 'l1', subject: 'Mathematics', className: 'Class 10', video }
    : { units: [
      { lessonId: 'l1', title: 'Arithmetic Sequences', subject: 'Mathematics', className: 'Class 10', orderIndex: 1, video: { id: 'video-1', durationMs: 290000, sceneCount: 13, lastScene: 0 } },
      { lessonId: 'l2', title: 'Circles', subject: 'Mathematics', className: 'Class 10', orderIndex: 2, video: null },
    ] }));
  render(<VisualLearning />);

  const ready = await screen.findByRole('button', { name: 'Watch Arithmetic Sequences' });
  expect(screen.getByRole('button', { name: 'Circles: video coming soon' })).toBeDisabled();
  expect(screen.getByText('1 of 2 Units ready')).toBeInTheDocument();

  fireEvent.click(ready);
  expect(await screen.findByText('Scene 1 / 2')).toBeInTheDocument();
  expect(visualLessons).toHaveBeenCalledWith('l1?multipart=1');
  fireEvent.click(screen.getByRole('button', { name: 'Next scene' }));
  await waitFor(() => expect(visualLessons).toHaveBeenCalledWith('l1/progress', { scene: 1, completed: false }));
});

test('shows the question and a countdown during a thinking pause', () => {
  const paused = { ...video, scenes: [{ ...video.scenes[0], pauses: [[0, 3000, 'Why are the steps equal?']] }] };
  render(<VisualPlayer video={paused} title="Patterns" />);
  expect(screen.getByRole('status')).toHaveTextContent('3🤔 Your turn — think!Why are the steps equal?');
});

test('Ask Sam pauses the video and hands Sam the paused scene', async () => {
  visualLessons.mockImplementation((path) => Promise.resolve(path
    ? { lessonId: 'l1', subject: 'Mathematics', className: 'Class 10', video: { ...video, lastScene: 1 } }
    : { units: [{ lessonId: 'l1', title: 'Arithmetic Sequences', subject: 'Mathematics', className: 'Class 10', orderIndex: 1, video: { id: 'video-1', durationMs: 10000, sceneCount: 2, lastScene: 1 } }] }));
  render(<VisualLearning sam={{ studentId: 'student-1' }} />);
  expect(screen.getByTestId('quick-sam')).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Watch Arithmetic Sequences' }));
  window.HTMLMediaElement.prototype.pause.mockClear();
  fireEvent.click(await screen.findByRole('button', { name: /Ask Sam/ }));
  expect(window.HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  expect(mockAsked).toEqual({ lessonId: 'l1', scene: 1, timeMs: 0 });
});

test('the owner deletes a video only after confirming', async () => {
  ownerVisualLearningRequest.mockImplementation((_token, action) => Promise.resolve(action ? {} : { voiceReady: true, units: [{
    lessonId: 'l1', title: 'Trigonometry', subject: 'Mathematics', className: 'Class 10', documentCount: 1, orderIndex: 1,
    versions: [{ id: 'v1', version: 1, status: 'approved' }],
  }] }));
  render(<OwnerVisualLearning token="owner" onSessionExpired={jest.fn()} />);
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open Visual Learning' }));
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  expect(ownerVisualLearningRequest).not.toHaveBeenCalledWith('owner', 'versions/v1/delete', expect.anything(), expect.anything());
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('Video deleted.')).toBeInTheDocument();
  expect(ownerVisualLearningRequest).toHaveBeenCalledWith('owner', 'versions/v1/delete', { syllabus: 'CBSE' }, {});
  confirm.mockRestore();
});

test('the owner narrows Units by class and subject', async () => {
  ownerVisualLearningRequest.mockResolvedValue({ voiceReady: true, units: [
    ['l1', 'Trigonometry', 'Mathematics', 'Class 10'], ['l2', 'Light', 'Physics', 'Class 10'], ['l3', 'Fractions', 'Mathematics', 'Class 6'],
  ].map(([lessonId, title, subject, className]) => ({ lessonId, title, subject, className, documentCount: 1, orderIndex: 1, versions: [] })) });
  render(<OwnerVisualLearning token="owner" onSessionExpired={jest.fn()} />);
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open Visual Learning' }));
  fireEvent.change(await screen.findByLabelText('Subject'), { target: { value: 'Physics' } });
  expect(screen.getByText('Light')).toBeInTheDocument();
  expect(screen.queryByText('Trigonometry')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 6' } });
  expect(screen.getByLabelText('Subject')).toHaveValue('');
  expect(screen.getByText('Fractions')).toBeInTheDocument();
  expect(screen.queryByText('Light')).not.toBeInTheDocument();
});

test('part selection preserves global progress and only the last part completes the Unit', () => {
  const onProgress = jest.fn();
  const parts = [
    { title: 'Patterns', start: 0, end: 1, durationMs: 4000 },
    { title: 'Applications', start: 1, end: 2, durationMs: 6000 },
  ];
  render(<VisualPartsPlayer video={{ ...video, parts }} title={video.title} onProgress={onProgress} />);
  expect(screen.getByLabelText('Choose a video')).toHaveValue('0');
  fireEvent.ended(screen.getByLabelText('Lesson narration'));
  expect(onProgress).toHaveBeenLastCalledWith(0, false);
  expect(screen.getByText('Part complete!')).toBeInTheDocument();
  window.HTMLMediaElement.prototype.pause.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Continue to next part' }));
  expect(window.HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  expect(screen.getByText('Part 2 of 2', { exact: false })).toBeInTheDocument();
  fireEvent.ended(screen.getByLabelText('Lesson narration'));
  expect(onProgress).toHaveBeenLastCalledWith(1, true);
});

test('owner sees per-video progress, can stop generation and resume it', async () => {
  let stopped = false;
  ownerVisualLearningRequest.mockImplementation((_token, action) => {
    if (action.endsWith('/stop')) stopped = true;
    if (action.endsWith('/resume')) stopped = false;
    return Promise.resolve(action ? {} : { voiceReady: true, units: [{
      lessonId: 'l1', title: 'Trigonometry', subject: 'Mathematics', className: 'Class 10', documentCount: 1, orderIndex: 1,
      versions: [{ id: 'v1', version: 2, status: stopped ? 'failed' : 'generating', resumable: stopped,
        error: stopped ? 'Stopped by owner.' : null, progress: { stage: 'Recording narration', current: 3, total: 10 } }],
    }] });
  });
  render(<OwnerVisualLearning token="owner" onSessionExpired={jest.fn()} />);
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open Visual Learning' }));
  expect(await screen.findByText('Recording narration · 3 of 10')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Stop generation' }));
  expect(await screen.findByText('Stopped · v2')).toBeInTheDocument();
  expect(ownerVisualLearningRequest).toHaveBeenCalledWith('owner', 'versions/v1/stop', { syllabus: 'CBSE' }, {});
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
  expect(ownerVisualLearningRequest).not.toHaveBeenCalledWith('owner', 'generate', expect.anything(), expect.anything());
  confirm.mockRestore();
  fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
  expect(await screen.findByRole('button', { name: 'Stop generation' })).toBeInTheDocument();
  expect(ownerVisualLearningRequest).toHaveBeenCalledWith('owner', 'versions/v1/resume', { syllabus: 'CBSE' }, {});
});

test('reveals quiz answers and items only when the narration reaches them', () => {
  const quiz = {
    type: 'quiz', heading: 'Try it', answer: 'B', revealAt: 5000,
    items: [{ text: '60', at: 0 }, { text: '72', at: 1000 }, { text: '80', at: 2000 }],
  };
  const { rerender } = render(<SceneStage scene={quiz} t={1500} duration={8000} />);
  expect(screen.getByText(/Pause and think/)).toBeInTheDocument();
  expect(screen.queryByText('80', { selector: '.eg-vl-option.is-on > span' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Correct answer')).not.toBeInTheDocument();

  rerender(<SceneStage scene={quiz} t={5200} duration={8000} />);
  expect(screen.queryByText(/Pause and think/)).not.toBeInTheDocument();
  expect(screen.getByText('72', { selector: '.eg-vl-option.is-right > span' })).toBeInTheDocument();
  expect(screen.getByLabelText('Correct answer')).toBeInTheDocument();
});

test('finishing the last scene marks the video complete', async () => {
  const onProgress = jest.fn();
  render(<VisualPlayer video={{ ...video, lastScene: 1 }} title="Arithmetic Sequences" onProgress={onProgress} />);
  expect(screen.getByRole('heading', { name: 'What you gain' })).toBeInTheDocument();

  fireEvent.ended(screen.getByLabelText('Lesson narration'));
  expect(await screen.findByText('Video complete!')).toBeInTheDocument();
  expect(onProgress).toHaveBeenLastCalledWith(1, true);
  expect(screen.getByText(/You are building a useful way to think/)).toBeInTheDocument();
});

test('traces the arc with the audio, shows the angle on cue and undraws it on rewind', () => {
  const scene = {
    type: 'concept', heading: 'One third of a circle',
    items: [{ at: 0, title: 'Equal parts' }, { at: 4000, title: 'Central angle', math: '\\frac{1}{3}\\times 360^\\circ=120^\\circ' }],
    diagram: [
      { shape: 'circle', coords: [200, 150, 110], color: '#EDF5FF', at: 0, ms: 900 },
      { shape: 'arc', coords: [200, 150, 110, -150, 120], color: '#FFD56B', at: 1000, ms: 1000 },
      { shape: 'label', coords: [200, 88], text: '120°', color: '#FFD56B', at: 4000, ms: 250 },
    ],
  };
  const at = (t) => <SceneStage scene={scene} t={t} duration={8000} />;
  const { rerender } = render(at(1500));
  const board = screen.getByRole('img', { name: scene.heading });
  expect(screen.getByLabelText('Circle outline')).toHaveAttribute('r', '110');
  expect(screen.getByLabelText('Arc')).toHaveAttribute('d', expect.stringMatching(/200 40$/));
  expect(board).not.toHaveTextContent('120°');
  rerender(at(4500));
  expect(board).toHaveTextContent('120°');
  expect(screen.getByText('Central angle')).toBeInTheDocument();
  expect(screen.getByText(scene.items[1].math, { selector: 'annotation' }).getAttribute('encoding')).toBe('application/x-tex');
  rerender(at(900));
  expect(screen.queryByLabelText('Arc')).not.toBeInTheDocument();
  expect(board).not.toHaveTextContent('120°');
  expect(screen.getByText('Equal parts')).toBeInTheDocument();
});

test('the chosen speed survives new narration clips and part changes', () => {
  const parts = [{ title: 'One', start: 0, end: 1, durationMs: 4000 }, { title: 'Two', start: 1, end: 2, durationMs: 6000 }];
  render(<VisualPartsPlayer video={{ ...video, parts }} title={video.title} />);
  fireEvent.change(screen.getByLabelText('Playback speed'), { target: { value: '1.5' } });
  fireEvent.change(screen.getByLabelText('Choose a video'), { target: { value: '1' } });
  expect(screen.getByLabelText('Playback speed')).toHaveValue('1.5');
  // Browsers reset playbackRate to defaultPlaybackRate whenever a clip loads.
  expect(screen.getByLabelText('Lesson narration').defaultPlaybackRate).toBe(1.5);
});

test('lights a diagram part only while the narration names it', () => {
  const scene = {
    type: 'concept', heading: 'Sides', items: [{ at: 0, title: 'Side a' }],
    diagram: [
      { shape: 'line', coords: [120, 80, 120, 220], color: '#FF4FD8', at: 0, ms: 1, flash: true, hi: [[1000, 2000]] },
      { shape: 'label', coords: [99, 150], text: 'a', color: '#66E8BC', at: 0, ms: 250, hi: [[1000, 2000]] },
    ],
  };
  const at = (t) => <SceneStage scene={scene} t={t} duration={4000} />;
  const { container, rerender } = render(at(500));
  expect(container.querySelector('.eg-vl-lit')).toBeNull();
  rerender(at(1500));
  expect(container.querySelector('polyline.eg-vl-lit')).toHaveAttribute('stroke', '#FF4FD8');
  expect(container.querySelector('g.eg-vl-lit rect')).toHaveAttribute('fill', '#FF4FD8');
  rerender(at(2500));
  expect(container.querySelector('.eg-vl-lit')).toBeNull();
  expect(container.querySelector('text')).toHaveAttribute('fill', '#66E8BC');
});

test('long videos retain all chapters and seek to the final illustration', () => {
  const scenes = Array.from({ length: 100 }, (_, index) => ({
    ...video.scenes[0], heading: `Chapter ${index + 1}`, durationMs: 40000,
  }));
  render(<VisualPlayer video={{ ...video, scenes }} title="A long Unit" />);
  const slider = screen.getByRole('slider', { name: 'Video position' });
  slider.getBoundingClientRect = () => ({ left: 0, width: 100 });
  fireEvent.click(slider, { clientX: 100 });
  expect(screen.getByText('Scene 100 / 100')).toBeInTheDocument();
  expect(screen.getByText(/1:06:40/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Chapters/ }));
  expect(screen.getAllByRole('listitem')).toHaveLength(100);
});

test('mirrors Mastery Path exam questions under the chapter that teaches the concept', async () => {
  const parts = [
    { title: 'Patterns', start: 0, end: 1, durationMs: 4000 },
    { title: 'Applications', start: 1, end: 2, durationMs: 6000 },
  ];
  const question = { id: 'q1', question: 'Find the 10th term of 3, 7, 11, …', marks: 2, steps: ['d = 4'], answer: '39', remember: '', keywords: [] };
  visualLessons.mockImplementation((path) => Promise.resolve(
    path === 'l1/questions' ? { groups: [{ scene: 1, concept: 'Finding any term', items: [question] }], preparing: false }
      : path ? { lessonId: 'l1', subject: 'Mathematics', className: 'Class 10', video: { ...video, parts, lastScene: 1 } }
        : { units: [{ lessonId: 'l1', title: 'Arithmetic Sequences', subject: 'Mathematics', className: 'Class 10', orderIndex: 1, video: { id: 'video-1', durationMs: 10000, sceneCount: 2, lastScene: 1, partCount: 2 } }] }));
  render(<VisualLearning />);
  fireEvent.click(await screen.findByRole('button', { name: 'Watch Arithmetic Sequences' }));
  fireEvent.click(await screen.findByRole('button', { name: /Finding any term.*1 question/ }));

  expect(window.HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  const panel = screen.getByRole('region', { name: 'Exam questions on Finding any term' });
  expect(panel).toHaveTextContent('Find the 10th term of 3, 7, 11, …');
  expect(screen.getByRole('button', { name: /1 question/ })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.queryByRole('button', { name: 'Teach me as a story' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show everything' }));
  expect(panel).toHaveTextContent('Exam-ready answer');
  fireEvent.click(screen.getByRole('button', { name: /Chapters/ }));
  expect(screen.getByRole('button', { name: /📝 1 question/ })).toHaveAttribute('aria-expanded', 'true');

  fireEvent.change(screen.getByLabelText('Choose a video'), { target: { value: '0' } });
  expect(screen.queryByRole('button', { name: /Practise this concept/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Practice questions' })).not.toBeInTheDocument();
});
