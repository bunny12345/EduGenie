import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { unitMasteryPath } from '../api';
import UnitMasteryPath from './UnitMasteryPath';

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
