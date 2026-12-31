import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { unitMasteryPath } from '../api';
import UnitMasteryPath from './UnitMasteryPath';
import { createStudentPageCache, StudentPageCacheContext } from '../studentPageCache';

jest.mock('../api', () => ({ unitMasteryPath: jest.fn() }));

test('teaches with a worked example before revealing the independent check', async () => {
  unitMasteryPath.mockReset().mockResolvedValue({ path: {
    version: 0, completed: 0, total: 5, final: false, concepts: ['One', 'Two', 'Three'], turns: [],
    step: { title: 'Focus', teach: 'A lens bends light.', example: 'A magnifying glass gathers light.', question: 'Where do the rays meet?',
      kind: 'textbook', source: 'Light.pdf, page 8' },
  } });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Lenses' }} />);
  expect(await screen.findByText('A lens bends light.')).toBeInTheDocument();
  expect(screen.getByText('A magnifying glass gathers light.')).toBeInTheDocument();
  expect(screen.queryByText('Where do the rays meet?')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try the check' }));
  expect(screen.getByText('Where do the rays meet?')).toBeInTheDocument();
  expect(screen.getByText('Unit reference: Light.pdf, page 8')).toBeInTheDocument();
});

test('opens a new path automatically and retries a failed start without a separate Start button', async () => {
  unitMasteryPath.mockReset()
    .mockResolvedValueOnce({ path: null })
    .mockRejectedValueOnce(new Error('Could not prepare this path.'))
    .mockResolvedValueOnce({ path: null })
    .mockResolvedValueOnce({ path: quickPath({}) });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not prepare this path.');
  expect(screen.queryByText('Your Mastery Path is being prepared')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start Mastery Path' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Mastery Path' }));
  expect(await screen.findByText('Voltage pushes current.')).toBeInTheDocument();
  expect(unitMasteryPath.mock.calls.map(([, , action]) => action?.action)).toEqual([undefined, 'start', undefined, 'start']);
});

test('opening a Unit still being prepared polls automatically until the first lesson is ready', async () => {
  jest.useFakeTimers();
  try {
    unitMasteryPath.mockReset()
      .mockResolvedValueOnce({ path: null })
      .mockResolvedValueOnce({ path: null, preparing: true })
      .mockResolvedValueOnce({ path: quickPath({}) });
    const { unmount } = render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
    try {
      expect(screen.getByRole('status')).toHaveTextContent('Your Mastery Path is being prepared');
      await waitFor(() => expect(unitMasteryPath).toHaveBeenCalledTimes(2));
      expect(screen.getByRole('progressbar', { name: 'Preparing your Mastery Path' })).toBeInTheDocument();
      await act(async () => { jest.advanceTimersByTime(3000); });
      expect(screen.getByText('Voltage pushes current.')).toBeInTheDocument();
      expect(screen.queryByText('Your Mastery Path is being prepared')).not.toBeInTheDocument();
      expect(unitMasteryPath.mock.calls.map(([, , action]) => action?.action)).toEqual([undefined, 'start', 'start']);
    } finally {
      unmount();
    }
  } finally {
    jest.useRealTimers();
  }
});

test('queued preparation stays pending beyond three minutes and stops polling when closed', async () => {
  jest.useFakeTimers();
  unitMasteryPath.mockReset()
    .mockResolvedValueOnce({ path: null })
    .mockResolvedValue({ path: null, preparing: true });
  const { unmount } = render(<UnitMasteryPath unit={{ id: 'queued-unit', title: 'Circuits' }} />);
  try {
    await act(async () => {});
    for (let second = 0; second < 210; second += 10) {
      await act(async () => { jest.advanceTimersByTime(10_000); });
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Your Mastery Path is being prepared');
    const calls = unitMasteryPath.mock.calls.length;
    const signal = unitMasteryPath.mock.calls.at(-1)[1];
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(unitMasteryPath).toHaveBeenCalledTimes(calls);
  } finally {
    unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});

test('shows a preloaded path immediately while it refreshes', async () => {
  unitMasteryPath.mockReset().mockReturnValue(new Promise(() => {}));
  const cache = createStudentPageCache();
  await cache.load('mastery:physics-unit', () => ({ success: true, path: quickPath({}) }));
  render(<StudentPageCacheContext.Provider value={cache}>
    <UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />
  </StudentPageCacheContext.Provider>);
  expect(screen.getByText('Voltage pushes current.')).toBeInTheDocument();
  expect(screen.queryByText('Your Mastery Path is being prepared')).not.toBeInTheDocument();
  await waitFor(() => expect(unitMasteryPath).toHaveBeenCalledTimes(1));
});

test('resumes the saved check, submits handwritten work, and shows the Unit badge', async () => {
  unitMasteryPath.mockReset();
  const path = {
    version: 9, completed: 4, total: 5, final: true, concepts: ['One', 'Two', 'Three'],
    step: { title: 'Apply the idea', question: 'Explain your diagram.', written: true },
    turns: [],
  };
  unitMasteryPath.mockResolvedValueOnce({ path }).mockResolvedValueOnce({
    path: { ...path, completed: 5, mastered: true, orchardCredited: true, step: null },
  });
  const url = 'data:image/png;base64,YQ==';
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Lenses' }}
    preparePhoto={jest.fn().mockResolvedValue(url)} onAskSam={jest.fn()} />);
  expect(await screen.findByText('FINAL CHALLENGE · 2 OF 2')).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '4');
  fireEvent.change(screen.getByLabelText('Add a photo of your written work'), {
    target: { files: [new File(['work'], 'work.png', { type: 'image/png' })] },
  });
  expect(await screen.findByAltText('Your written work')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Check my answer' }));
  await waitFor(() => expect(unitMasteryPath).toHaveBeenLastCalledWith('physics-unit', expect.anything(), {
    action: 'answer', version: 9, answer: '', imageDataUrl: url,
  }));
  expect(await screen.findByText('🏅 Unit Mastered')).toBeInTheDocument();
  expect(screen.getByText('This Unit’s Orchard roots grew.')).toBeInTheDocument();
});

const formulaVisual = {
  type: 'formula', title: 'Try it: change the values', display: 'V = I × R', result: 'V', unit: 'V', expression: 'I * R', view: 'graph', xVar: 'I',
  variables: [{ name: 'I', label: 'Current', min: 0, max: 10, step: 1, value: 2, unit: 'A' },
    { name: 'R', label: 'Resistance', min: 1, max: 20, step: 1, value: 5, unit: 'Ω' }],
};
const quickPath = (step, extra = {}) => ({
  version: 3, completed: 0, total: 6, final: false, mastered: false, concepts: ['One', 'Two', 'Three', 'Four'], turns: [],
  step: { title: 'Ohm’s law', teach: 'Voltage pushes current.', points: ['V = I × R', 'More resistance, less current'],
    example: '2 A through 5 Ω is 10 V.', question: 'What happens to V if R doubles?', kind: 'scenario', visual: formulaVisual, ...step },
  ...extra,
});

test('shows the optional circle example without replacing the existing lesson or check', async () => {
  unitMasteryPath.mockReset().mockResolvedValue({ path: quickPath({
    circleAngle: { centralAngle: 100 }, visual: null, teach: 'Learn the circle theorem.',
  }) });
  render(<UnitMasteryPath unit={{ id: 'math-unit', title: 'Circles' }} />);
  expect(await screen.findByText('Learn the circle theorem.')).toBeInTheDocument();
  expect(screen.getByText('Circle angles: an interactive example')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Quick check →' })).toBeInTheDocument();
  expect(unitMasteryPath).toHaveBeenCalledTimes(1);
});

test('a bite-size step shows short points and a live formula, then a one-tap check', async () => {
  const path = quickPath({ type: 'choice', options: ['It doubles', 'It halves', 'No change'] });
  unitMasteryPath.mockReset().mockResolvedValueOnce({ path }).mockResolvedValueOnce({
    path: { ...path, turns: [{ step: 0, outcome: 'retry', answered: 'It halves', feedback: 'Compare V = I × R again.' }] },
  });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
  expect(await screen.findByText('Voltage pushes current.')).toBeInTheDocument();
  expect(screen.getByText('More resistance, less current')).toBeInTheDocument();
  expect(screen.getByText('V = 2 × 5')).toBeInTheDocument();
  expect(screen.getByText('= 10 V')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Resistance'), { target: { value: '10' } });
  expect(screen.getByText('V = 2 × 10')).toBeInTheDocument();
  expect(screen.getByText('= 20 V')).toBeInTheDocument();
  expect(screen.queryByText('What happens to V if R doubles?')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Quick check →' }));
  expect(screen.getByText('What happens to V if R doubles?')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /It halves/ }));
  await waitFor(() => expect(unitMasteryPath).toHaveBeenLastCalledWith('physics-unit', expect.anything(), {
    action: 'answer', version: 3, choice: 1,
  }));
  expect(await screen.findByText('Not quite — try again')).toBeInTheDocument();
  expect(screen.getByText('Compare V = I × R again.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /It halves/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: /It doubles/ })).toBeEnabled();
});

test('numeric checks send the typed answer and show the unit', async () => {
  const path = quickPath({ type: 'number', unit: 'V', question: 'What is V when I = 4 A and R = 5 Ω?' }, { final: true, completed: 4, total: 6 });
  unitMasteryPath.mockReset().mockResolvedValue({ path });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
  expect(await screen.findByText('What is V when I = 4 A and R = 5 Ω?')).toBeInTheDocument();
  expect(screen.queryByLabelText('Add a photo of your written work')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: '20' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check' }));
  await waitFor(() => expect(unitMasteryPath).toHaveBeenLastCalledWith('physics-unit', expect.anything(), {
    action: 'answer', version: 3, answer: '20',
  }));
  expect(screen.getByText('V', { selector: '.eg-mastery-number span' })).toBeInTheDocument();
});

test('tap-to-explore visuals reveal one detail at a time', async () => {
  const visual = { type: 'explore', title: 'Tap each stage', layout: 'flow', items: [
    { label: 'Sunlight', detail: 'Light reaches the leaf.' }, { label: 'Chlorophyll', detail: 'It absorbs the light.' }] };
  unitMasteryPath.mockReset().mockResolvedValue({ path: quickPath({ type: 'choice', options: ['a', 'b', 'c'], visual }) });
  render(<UnitMasteryPath unit={{ id: 'bio-unit', title: 'Photosynthesis' }} />);
  expect(await screen.findByText(/Light reaches the leaf/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Chlorophyll' }));
  expect(screen.getByText(/It absorbs the light/)).toBeInTheDocument();
  expect(screen.queryByText(/Light reaches the leaf/)).not.toBeInTheDocument();
});

test('a formula that cannot be evaluated is left out instead of breaking the step', async () => {
  const visual = { ...formulaVisual, expression: 'I * Q' };
  unitMasteryPath.mockReset().mockResolvedValue({ path: quickPath({ type: 'choice', options: ['a', 'b', 'c'], visual }) });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
  expect(await screen.findByText('Voltage pushes current.')).toBeInTheDocument();
  expect(screen.queryByLabelText('Resistance')).not.toBeInTheDocument();
});

test('adaptive paths show a short session and let the student retry in guided practice', async () => {
  const session = { phase: 'concept', conceptIndex: 1, conceptsDone: 1, check: 2, checks: 3, teach: false, key: '4:main' };
  const path = quickPath({ type: 'choice', options: ['A', 'B', 'C'] }, { completed: 4, total: 17, session });
  unitMasteryPath.mockReset().mockResolvedValueOnce({ path }).mockResolvedValueOnce({
    path: { ...path, version: 4, session: { ...session, recovery: true, key: '4:recovery' },
      step: { ...path.step, question: 'Try a smaller example.' },
      turns: [{ step: 4, outcome: 'retry', answered: 'B', feedback: 'Use the relationship first.' }] },
  });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
  expect(await screen.findByText('PRACTICE · 2 OF 3')).toBeInTheDocument();
  expect(screen.getByText('1 of 4 concepts practised')).toBeInTheDocument();
  expect(screen.queryByText(/of 17/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'B' }));
  expect(await screen.findByText('GUIDED PRACTICE')).toBeInTheDocument();
  expect(screen.getByText('Try a smaller example.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'B' })).toBeEnabled();
});

test('the mixed challenge is not mastery; the next-day review appears only after refresh unlocks it', async () => {
  const session = { phase: 'review', conceptsDone: 4, check: 1, checks: 3, waiting: true, reviewAt: '2026-12-24T11:00:00Z' };
  const locked = quickPath({}, { completed: 14, total: 17, final: true, session, step: null });
  const open = { ...locked, session: { ...session, waiting: false }, step: { title: 'Recall', type: 'number', question: 'Try it from memory.' } };
  unitMasteryPath.mockReset().mockResolvedValueOnce({ path: locked }).mockResolvedValueOnce({ path: open });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
  expect(await screen.findByText('Mixed challenge passed!')).toBeInTheDocument();
  expect(screen.queryByText(/🏅/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Your answer')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Check review availability' }));
  expect(await screen.findByText('NEXT-DAY REVIEW · 1 OF 3')).toBeInTheDocument();
  expect(screen.getByText('Try it from memory.')).toBeInTheDocument();
  expect(screen.queryByText('Mixed challenge passed!')).not.toBeInTheDocument();
});

test('houses use the saved concept titles and revisiting a lesson preserves current work', async () => {
  const path = quickPath({ type: 'written', question: 'Describe the reaction.' }, {
    concepts: ['खाद्य शृंखला', 'रासायनिक अभिक्रिया', 'अगला विचार'], completed: 4,
    session: { phase: 'concept', conceptIndex: 1, conceptsDone: 1, check: 2, checks: 3, teach: false, key: '4:main' },
    completedLessons: [{ title: 'खाद्य शृंखला', teach: 'Revisit the food chain.', example: 'Grass feeds the rabbit.',
      completedChecks: [{ position: 0, question: 'What does the rabbit eat?' }] }],
  });
  unitMasteryPath.mockReset().mockResolvedValue({ path });
  render(<UnitMasteryPath unit={{ id: 'science-unit', title: 'विज्ञान', subject: 'Science' }} />);
  const roadmap = within(await screen.findByRole('navigation', { name: 'Unit roadmap' }));
  const current = roadmap.getByRole('button', { name: /House 2 रासायनिक अभिक्रिया/ });
  const previous = roadmap.getByRole('button', { name: /House 1 खाद्य शृंखला/ });
  expect(current).toHaveAttribute('aria-current', 'step');
  expect(roadmap.getByRole('button', { name: /House 3 अगला विचार Locked/ })).toBeDisabled();
  expect(roadmap.getByRole('button', { name: /Orchard finish Locked/ })).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'My draft' } });
  fireEvent.click(previous);
  expect(previous).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Grass feeds the rabbit.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Check 1' }));
  expect(screen.getByText('What does the rabbit eat?')).toBeVisible();
  expect(screen.getByText('COMPLETED CHECK · REVIEW ONLY')).toBeVisible();
  expect(screen.queryByRole('textbox', { name: 'Your answer' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Return to current stop' }));
  expect(current).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue('My draft');
  expect(unitMasteryPath).toHaveBeenCalledTimes(1);
});

test('within the current house, a student can review the lesson and a passed check without losing work', async () => {
  const path = quickPath({ type: 'written', written: true, question: 'Explain this circuit.' }, {
    completed: 1,
    session: { phase: 'concept', conceptIndex: 0, conceptsDone: 0, check: 2, checks: 3, teach: false, key: '1:main' },
    currentConceptReview: { title: 'One', teach: 'Study how voltage changes.', completedChecks: [
      { position: 0, question: 'Which unit measures voltage?' },
    ] },
    turns: [{ step: 0, answered: 'Volt', outcome: 'pass', feedback: 'Voltage is measured in volts.' }],
  });
  const url = 'data:image/png;base64,YQ==';
  unitMasteryPath.mockReset().mockResolvedValue({ path });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} preparePhoto={jest.fn().mockResolvedValue(url)} />);
  const pages = within(await screen.findByRole('navigation', { name: 'Pages in this concept' }));
  expect(pages.queryByRole('button', { name: 'Check 3' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'My draft' } });
  fireEvent.change(screen.getByLabelText('Add a photo of your written work'), {
    target: { files: [new File(['work'], 'work.png', { type: 'image/png' })] },
  });
  expect(await screen.findByAltText('Your written work')).toBeVisible();
  fireEvent.click(pages.getByRole('button', { name: 'Lesson' }));
  expect(screen.getByText('Study how voltage changes.')).toBeVisible();
  expect(screen.queryByRole('textbox', { name: 'Your answer' })).not.toBeInTheDocument();
  fireEvent.click(pages.getByRole('button', { name: 'Check 1' }));
  expect(screen.getByText('Which unit measures voltage?')).toBeVisible();
  expect(screen.getByText(/Voltage is measured in volts/, { selector: 'article p' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Check my answer' })).not.toBeInTheDocument();
  fireEvent.click(pages.getByRole('button', { name: 'Check 2 · Current' }));
  expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue('My draft');
  expect(screen.getByAltText('Your written work')).toBeVisible();
  expect(unitMasteryPath).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Check my answer' }));
  await waitFor(() => expect(unitMasteryPath).toHaveBeenLastCalledWith('physics-unit', expect.anything(),
    { action: 'answer', version: 3, answer: 'My draft', imageDataUrl: url }));
});

test('the Orchard finish waits for confirmed credit and keeps the existing sync action', async () => {
  const refresh = jest.fn();
  const path = quickPath({}, { completed: 6, final: true, mastered: true, orchardCredited: false, step: null });
  unitMasteryPath.mockReset().mockResolvedValueOnce({ path })
    .mockResolvedValueOnce({ path: { ...path, orchardCredited: true } });
  render(<UnitMasteryPath unit={{ id: 'history-unit', title: 'Trade' }} onOrchardCredit={refresh} />);
  expect(await screen.findByRole('button', { name: /Orchard finish Credit pending/ })).toHaveAttribute('aria-current', 'step');
  const room = within(screen.getByRole('region', { name: 'Roadmap stop' }));
  expect(room.getByRole('status').querySelectorAll('svg circle')).toHaveLength(0);
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(room.getByRole('button', { name: 'Sync Orchard growth' }));
  expect(await screen.findByRole('button', { name: /Orchard finish Credit earned/ })).toHaveAttribute('aria-current', 'step');
  expect(room.getByRole('status').querySelectorAll('svg circle').length).toBeGreaterThan(0);
  expect(refresh).toHaveBeenCalledTimes(1);
});

describe('question bank study on a concept', () => {
  const session = { phase: 'concept', conceptIndex: 0, conceptsDone: 0, check: 1, checks: 3, teach: true, key: '0:main' };
  const items = [{
    id: 'q1', question: 'State Ohm’s law.', marks: 2, steps: ['Name the three quantities.', 'Write the relationship.', 'Mention the condition.'],
    answer: 'V is directly proportional to I at constant temperature.', remember: 'Voltage Is Rising with current.', keywords: ['current', 'constant temperature'],
  }, { id: 'q2', question: 'Define resistance.', marks: 1, steps: ['Say what it opposes.'], answer: 'Opposition to current.', remember: 'Resistance resists.', keywords: [] }];
  const withBank = (questionBank) => quickPath({}, { session, questionBank });

  test('reveals one step at a time, then the exam-ready answer and what to remember', async () => {
    unitMasteryPath.mockReset().mockResolvedValue({ path: withBank({ status: 'ready', concept: 'One', items }) });
    render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
    expect(await screen.findByText('Questions you may get on this concept')).toBeInTheDocument();
    expect(screen.getByText('2 marks')).toBeInTheDocument();
    expect(screen.getByText('1 mark')).toBeInTheDocument();
    expect(screen.queryByText('Name the three quantities.')).not.toBeInTheDocument();
    const first = screen.getByText('State Ohm’s law.').closest('article');
    fireEvent.click(within(first).getByRole('button', { name: 'Show me how' }));
    expect(within(first).getByText('Step 1 of 3')).toBeInTheDocument();
    expect(within(first).queryByText('Write the relationship.')).not.toBeInTheDocument();
    fireEvent.click(within(first).getByRole('button', { name: 'Next step' }));
    fireEvent.click(within(first).getByRole('button', { name: 'Next step' }));
    expect(within(first).getByText('Mention the condition.')).toBeInTheDocument();
    expect(within(first).queryByRole('button', { name: 'Next step' })).not.toBeInTheDocument();
    expect(within(first).getByText('V is directly proportional to I at constant temperature.')).toBeInTheDocument();
    expect(within(first).getByText('Voltage Is Rising with current.')).toBeInTheDocument();
    expect(within(first).getByText('constant temperature')).toBeInTheDocument();
    const second = screen.getByText('Define resistance.').closest('article');
    fireEvent.click(within(second).getByRole('button', { name: 'Show everything' }));
    expect(within(second).getByText('Opposition to current.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quick check →' }));
    expect(within(second).getByText('Opposition to current.')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Lesson' }));
    expect(within(second).getByText('Opposition to current.')).toBeVisible();
    expect(unitMasteryPath).toHaveBeenCalledTimes(1);
  });

  test('Teach me as a story requests the story for that question once and can hide it', async () => {
    unitMasteryPath.mockReset().mockImplementation(async (id, signal, action) => action?.action === 'story'
      ? { story: { itemId: action.itemId, title: 'The Busy Road', paragraphs: ['Cars are current.', 'Narrow roads resist.', 'Wide roads let more through.'], takeaway: 'More resistance means less current.' } }
      : { path: withBank({ status: 'ready', concept: 'One', items }) });
    render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
    const first = (await screen.findByText('State Ohm’s law.')).closest('article');
    fireEvent.click(within(first).getByRole('button', { name: 'Teach me as a story' }));
    expect(await within(first).findByText('The Busy Road')).toBeInTheDocument();
    expect(within(first).getByText('Cars are current.')).toBeInTheDocument();
    expect(within(first).getByText(/More resistance means less current\./)).toBeInTheDocument();
    expect(unitMasteryPath).toHaveBeenCalledWith('physics-unit', expect.any(AbortSignal), { action: 'story', itemId: 'q1' });
    fireEvent.click(within(first).getByRole('button', { name: 'Hide story' }));
    fireEvent.click(within(first).getByRole('button', { name: 'Teach me as a story' }));
    expect(within(first).getByText('The Busy Road')).toBeInTheDocument();
    expect(unitMasteryPath.mock.calls.filter(([, , action]) => action?.action === 'story')).toHaveLength(1);
  });

  test('a failed story shows the reason and can be retried', async () => {
    let attempts = 0;
    unitMasteryPath.mockReset().mockImplementation(async (id, signal, action) => {
      if (!action) return { path: withBank({ status: 'ready', concept: 'One', items: [items[1]] }) };
      if (++attempts === 1) throw new Error('Sam is holding these exam questions back while your homework is still open.');
      return { story: { itemId: 'q2', title: 'Brakes', paragraphs: ['One.', 'Two.', 'Three.'], takeaway: 'Resistance resists.' } };
    });
    render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Teach me as a story' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('holding these exam questions back');
    fireEvent.click(screen.getByRole('button', { name: 'Try the story again' }));
    expect(await screen.findByText('Brakes')).toBeInTheDocument();
  });

  test('a preparing bank shows a friendly message, re-reads quietly and merges the questions only for the same step', async () => {
    jest.useFakeTimers();
    try {
      const preparing = withBank({ status: 'preparing', concept: 'One', message: 'Sam is preparing exam questions for this concept…', items: [] });
      unitMasteryPath.mockReset().mockResolvedValueOnce({ path: preparing })
        .mockResolvedValueOnce({ path: preparing })
        .mockResolvedValueOnce({ path: withBank({ status: 'ready', concept: 'One', items }) });
      const { unmount } = render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
      try {
        await act(async () => {});
        expect(screen.getByText('Sam is preparing exam questions for this concept…')).toBeInTheDocument();
        expect(screen.getByText('Voltage pushes current.')).toBeInTheDocument();
        await act(async () => { jest.advanceTimersByTime(2100); });
        expect(screen.getByText('Sam is preparing exam questions for this concept…')).toBeInTheDocument();
        await act(async () => { jest.advanceTimersByTime(3100); });
        expect(screen.getByText('State Ohm’s law.')).toBeInTheDocument();
        expect(screen.queryByText('Sam is preparing exam questions for this concept…')).not.toBeInTheDocument();
        expect(unitMasteryPath.mock.calls.every(([, , action]) => !action)).toBe(true);
      } finally {
        unmount();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  test('questions read for a different step are never merged into the current one', async () => {
    jest.useFakeTimers();
    try {
      const preparing = withBank({ status: 'preparing', concept: 'One', message: 'Sam is preparing exam questions for this concept…', items: [] });
      unitMasteryPath.mockReset().mockResolvedValueOnce({ path: preparing }).mockResolvedValue({
        path: { ...withBank({ status: 'ready', concept: 'Two', items }), version: 4, session: { ...session, conceptIndex: 1, key: '3:main' } },
      });
      const { unmount } = render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
      try {
        await act(async () => {});
        await act(async () => { jest.advanceTimersByTime(2100); });
        expect(screen.queryByText('State Ohm’s law.')).not.toBeInTheDocument();
        expect(screen.getByText('Sam is preparing exam questions for this concept…')).toBeInTheDocument();
      } finally {
        unmount();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  test('withheld questions explain why without exposing any content, and paths without a bank are unchanged', async () => {
    const message = 'Sam is holding these exam questions back while your homework is still open. They return after you submit it.';
    unitMasteryPath.mockReset().mockResolvedValue({ path: withBank({ status: 'withheld', concept: 'One', message, items: [] }) });
    const { unmount } = render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show me how' })).not.toBeInTheDocument();
    unmount();
    unitMasteryPath.mockReset().mockResolvedValue({ path: quickPath({}, { session }) });
    render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Circuits' }} />);
    await screen.findByText('Voltage pushes current.');
    expect(screen.queryByText('Questions you may get on this concept')).not.toBeInTheDocument();
  });
});
