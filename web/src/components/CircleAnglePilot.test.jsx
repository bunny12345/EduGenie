import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import CircleAnglePilot from './CircleAnglePilot';

test.each(Array.from({ length: 29 }, (_, i) => 40 + i * 10))('draws the correct angle on the opposite arc for %i degrees', (angle) => {
  const { container } = render(<CircleAnglePilot centralAngle={angle} />);
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  const lines = container.querySelectorAll('svg line');
  const end = (line) => [Number(line.getAttribute('x2')), Number(line.getAttribute('y2'))];
  const a = end(lines[2]);
  const b = end(lines[3]);
  const p = [Number(lines[2].getAttribute('x1')), Number(lines[2].getAttribute('y1'))];
  const va = [a[0] - p[0], a[1] - p[1]];
  const vb = [b[0] - p[0], b[1] - p[1]];
  const degrees = Math.acos((va[0] * vb[0] + va[1] * vb[1]) / (Math.hypot(...va) * Math.hypot(...vb))) * 180 / Math.PI;
  expect(degrees).toBeCloseTo(angle / 2, 8);
  expect(screen.getByText(new RegExp(`Circumference ∠APB = ${angle / 2}°`))).toBeInTheDocument();
  expect(container.querySelector('svg path').getAttribute('d')).toMatch(new RegExp(` A 90 90 0 ${angle > 180 ? 1 : 0} 1 `));
});

test('plays, pauses, replays, and cleans up its timer', () => {
  jest.useFakeTimers();
  try {
    const { unmount } = render(<CircleAnglePilot centralAngle={100} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    act(() => jest.advanceTimersByTime(2500));
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    act(() => jest.advanceTimersByTime(5000));
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
    expect(screen.getByText('100° ÷ 2 = 50°')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }));
    expect(screen.getByRole('status')).toHaveTextContent('Step 1 of 4');
    unmount();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test('does not display malformed pilot data', () => {
  const { container } = render(<CircleAnglePilot centralAngle={360} />);
  expect(container).toBeEmptyDOMElement();
});
