import React from 'react';
import { act, render, screen } from '@testing-library/react';
import SamAvatar from './SamAvatar';

/* eslint-disable testing-library/no-node-access -- This non-interactive SVG rig requires inspecting its animated geometry. */
test('silent playback cannot gesture and ending speech starts settling immediately, including short audio gaps', () => {
  jest.useFakeTimers();
  let level = 0;
  const voice = () => ({ level, bright: 0.4 });
  try {
    const { rerender, unmount } = render(<SamAvatar mode="speaking" getLevel={voice} />);
    const forearm = screen.getByRole('img').querySelector('clipPath[id$="-r-u"]').parentElement.lastElementChild;
    const angle = () => Number(forearm.getAttribute('transform').match(/rotate\(([-.\d]+)/)[1]);
    for (let i = 0; i < 30; i += 1) {
      act(() => jest.advanceTimersByTime(200));
      expect(Math.abs(angle())).toBeLessThan(15);
    }
    level = 0.35;
    act(() => jest.advanceTimersByTime(900));
    const waving = angle();
    expect(waving).toBeLessThan(-90);
    rerender(<SamAvatar mode="idle" getLevel={voice} />);
    act(() => jest.advanceTimersByTime(320));
    expect(angle() - waving).toBeGreaterThan(35);
    act(() => jest.advanceTimersByTime(1600));
    expect(Math.abs(angle())).toBeLessThan(15);
    rerender(<SamAvatar mode="speaking" getLevel={voice} />);
    for (let i = 0; i < 8; i += 1) {
      act(() => jest.advanceTimersByTime(500));
      expect(Math.abs(angle())).toBeLessThan(15);
    }
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('continuous speech does not rotate through random poses; a later audible phrase can gesture gently', () => {
  jest.useFakeTimers();
  let level = 0.35;
  try {
    const { unmount } = render(<SamAvatar mode="speaking" getLevel={() => ({ level, bright: 0.4 })} />);
    const svg = screen.getByRole('img');
    const forearms = ['r', 'l'].map((side) => svg.querySelector(`clipPath[id$="-${side}-u"]`).parentElement.lastElementChild);
    const angles = () => forearms.map((element) => Math.abs(Number(element.getAttribute('transform').match(/rotate\(([-.\d]+)/)[1])));
    act(() => jest.advanceTimersByTime(4500));
    for (let i = 0; i < 20; i += 1) {
      act(() => jest.advanceTimersByTime(500));
      expect(angles().every((angle) => angle < 15)).toBe(true);
    }
    level = 0;
    act(() => jest.advanceTimersByTime(1200));
    level = 0.35;
    act(() => jest.advanceTimersByTime(800));
    expect(angles().some((angle) => angle > 15)).toBe(true);
    expect(angles().every((angle) => angle < 85)).toBe(true);
    level = 0;
    act(() => jest.advanceTimersByTime(2200));
    expect(angles().every((angle) => angle < 15)).toBe(true);
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('the palm joins the outer finger roots tangentially as the resting hand opens to listen', () => {
  jest.useFakeTimers();
  try {
    const { rerender, unmount } = render(<SamAvatar mode="idle" />);
    const upperArm = screen.getByRole('img').querySelector('clipPath[id$="-r-u"]').parentElement;
    const profile = upperArm.lastElementChild.lastElementChild.firstElementChild.firstElementChild;
    const palm = profile.querySelector('g[mask] > path');
    const numbers = (value) => value.match(/-?\d*\.?\d+/g).map(Number);
    const checkJoin = () => {
      const outline = numbers(palm.getAttribute('d'));
      for (const [index, side, rootAt, controlAt] of [[3, -1, 6, 4], [0, 1, 12, 14]]) {
        const finger = profile.children[index];
        const [x, y] = numbers(finger.getAttribute('transform'));
        const bone = finger.firstElementChild;
        const angle = numbers(bone.getAttribute('transform'))[0] * Math.PI / 180;
        const shape = numbers(bone.firstElementChild.getAttribute('d'));
        const localX = side * -shape[0];
        const root = [x + localX * Math.cos(angle), y + localX * Math.sin(angle)];
        expect(outline[rootAt]).toBeCloseTo(root[0], 1);
        expect(outline[rootAt + 1]).toBeCloseTo(root[1], 1);
        const dx = side * -shape[2] - localX, dy = shape[3];
        const direction = [dx * Math.cos(angle) - dy * Math.sin(angle), dx * Math.sin(angle) + dy * Math.cos(angle)];
        const tangent = [root[0] - outline[controlAt], root[1] - outline[controlAt + 1]];
        const cross = tangent[0] * direction[1] - tangent[1] * direction[0];
        expect(Math.abs(cross) / (Math.hypot(...tangent) * Math.hypot(...direction))).toBeLessThan(0.01);
        expect(tangent[0] * direction[0] + tangent[1] * direction[1]).toBeGreaterThan(0);
      }
    };
    act(() => jest.advanceTimersByTime(4000));
    checkJoin();
    const restingPalm = palm.getAttribute('d');
    rerender(<SamAvatar mode="listening" />);
    act(() => jest.advanceTimersByTime(4000));
    checkJoin();
    expect(palm.getAttribute('d')).not.toBe(restingPalm);
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('resting profile fingers curl independently rather than sharing a broad finger bundle', () => {
  jest.useFakeTimers();
  try {
    const { unmount } = render(<SamAvatar mode="idle" />);
    act(() => jest.advanceTimersByTime(4000));
    const upperArm = screen.getByRole('img').querySelector('clipPath[id$="-r-u"]').parentElement;
    const profile = upperArm.lastElementChild.lastElementChild.firstElementChild.firstElementChild;
    const bends = [...profile.children].slice(0, 4).map((finger) => (
      Number(finger.firstElementChild.getAttribute('transform').match(/rotate\(([-.\d]+)/)[1])
    ));
    expect(new Set(bends).size).toBe(4);
    expect(bends).toEqual([...bends].sort((a, b) => b - a));
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('thinking turns the wrist inward and hides folded fingertips, then restores the listening hand', () => {
  jest.useFakeTimers();
  const random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const { rerender, unmount } = render(<SamAvatar mode="thinking" />);
    act(() => jest.advanceTimersByTime(5000));
    const upperArm = screen.getByRole('img', { name: 'Sam, your AI tutor' }).querySelector('clipPath[id$="-r-u"]').parentElement;
    const forearm = upperArm.lastElementChild;
    const hand = forearm.lastElementChild.firstElementChild;
    const [profile, front] = hand.children;
    const rotation = (element) => Number(element.getAttribute('transform').match(/rotate\(([-.\d]+)/)[1]);
    expect(rotation(hand)).toBeGreaterThan(0);
    const pointing = rotation(upperArm) + rotation(forearm) + rotation(hand);
    expect(Math.cos(pointing * Math.PI / 180)).toBeLessThan(-0.9);
    expect(Number(profile.getAttribute('opacity'))).toBeLessThan(0.05);
    expect(Number(front.getAttribute('opacity'))).toBeGreaterThan(0.95);
    for (const finger of [...front.firstElementChild.children].slice(0, 4)) {
      expect(finger.querySelectorAll('path')[5].style.display).toBe('none');
    }

    rerender(<SamAvatar mode="listening" />);
    act(() => jest.advanceTimersByTime(5000));
    expect(rotation(hand)).toBeLessThan(0);
    expect(Number(profile.getAttribute('opacity'))).toBeGreaterThan(0.95);
    expect(Number(front.getAttribute('opacity'))).toBeLessThan(0.05);
    unmount();
  } finally {
    random.mockRestore();
    jest.useRealTimers();
  }
});
test('unmeasured speech keeps the lips moving without invented phrase-length silences', () => {
  jest.useFakeTimers();
  let measurement = null;
  const voice = () => measurement;
  try {
    const { rerender, unmount } = render(<SamAvatar mode="speaking" getLevel={voice} />);
    const interior = screen.getByRole('img').querySelector('g[clip-path$="-mouth-clip)"]');
    const shapes = new Set();
    let closedMs = 0;
    let longestClosedMs = 0;
    for (let i = 0; i < 1125; i += 1) {
      act(() => jest.advanceTimersByTime(16));
      closedMs = interior.style.opacity === '0' ? closedMs + 16 : 0;
      longestClosedMs = Math.max(longestClosedMs, closedMs);
      shapes.add(interior.previousElementSibling.getAttribute('d'));
    }
    expect(longestClosedMs).toBeLessThan(160);
    expect(shapes.size).toBeGreaterThan(100);
    measurement = { level: 0, bright: 0.4 };
    act(() => jest.advanceTimersByTime(400));
    expect(interior.style.opacity).toBe('0');
    measurement = { level: 0.35, bright: 0.4 };
    act(() => jest.advanceTimersByTime(160));
    expect(interior.style.opacity).toBe('1');
    measurement = null;
    rerender(<SamAvatar mode="idle" getLevel={voice} />);
    act(() => jest.advanceTimersByTime(160));
    expect(interior.style.opacity).toBe('0');
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('mouth details follow measured speech and disappear during silence', () => {
  jest.useFakeTimers();
  let level = 0;
  try {
    const { rerender, unmount } = render(<SamAvatar mode="speaking" getLevel={() => ({ level, bright: 0.4 })} />);
    const interior = screen.getByRole('img').querySelector('g[clip-path$="-mouth-clip)"]');
    act(() => jest.advanceTimersByTime(160));
    expect(interior.style.opacity).toBe('0');
    level = 0.35;
    act(() => jest.advanceTimersByTime(160));
    expect(interior.style.opacity).toBe('1');
    level = 0;
    act(() => jest.advanceTimersByTime(400));
    expect(interior.style.opacity).toBe('0');
    rerender(<SamAvatar mode="listening" getLevel={() => ({ level: 1, bright: 0.4 })} />);
    act(() => jest.advanceTimersByTime(160));
    expect(interior.style.opacity).toBe('0');
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('Sam greets once and switches directly from speech to thinking', () => {
  jest.useFakeTimers();
  const random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
  const voice = () => ({ level: 0.35, bright: 0.4 });
  try {
    const { rerender, unmount } = render(<SamAvatar mode="speaking" getLevel={voice} />);
    const upperArm = screen.getByRole('img').querySelector('clipPath[id$="-r-u"]').parentElement;
    const forearm = upperArm.lastElementChild;
    const rotation = (element) => Number(element.getAttribute('transform').match(/rotate\(([-.\d]+)/)[1]);
    act(() => jest.advanceTimersByTime(1200));
    expect(rotation(forearm)).toBeLessThan(-90);
    const wavingShoulder = rotation(upperArm);
    rerender(<SamAvatar mode="thinking" getLevel={voice} />);
    act(() => jest.advanceTimersByTime(160));
    expect(rotation(upperArm)).toBeGreaterThan(wavingShoulder + 10);
    rerender(<SamAvatar mode="idle" getLevel={voice} />);
    act(() => jest.advanceTimersByTime(10000));
    rerender(<SamAvatar mode="speaking" getLevel={voice} />);
    act(() => jest.advanceTimersByTime(1000));
    expect(rotation(forearm)).toBeGreaterThan(-70);
    unmount();
  } finally {
    random.mockRestore();
    jest.useRealTimers();
  }
});

test('head reactions ease between listening and thinking instead of snapping', () => {
  jest.useFakeTimers();
  try {
    const { rerender, unmount } = render(<SamAvatar mode="listening" />);
    const head = screen.getByRole('img').querySelector('g[clip-path$="-mouth-clip)"]').parentElement.parentElement;
    const rotation = () => Number(head.getAttribute('transform').match(/rotate\(([-.\d]+)/)[1]);
    act(() => jest.advanceTimersByTime(1000));
    const listeningTilt = rotation();
    expect(listeningTilt).toBeCloseTo(5, 1);
    rerender(<SamAvatar mode="thinking" />);
    act(() => jest.advanceTimersByTime(16));
    expect(rotation()).toBeLessThan(listeningTilt);
    expect(listeningTilt - rotation()).toBeLessThan(2);
    act(() => jest.advanceTimersByTime(1000));
    expect(rotation()).toBeCloseTo(-6, 1);
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('simultaneous Home and Unit Sams keep every SVG paint and animated mouth clip isolated', () => {
  jest.useFakeTimers();
  try {
    const { rerender, unmount } = render(
      <>
        <SamAvatar mode="idle" shirtColor="#23318f" />
        <SamAvatar mode="speaking" shirtColor="#4167ae" getLevel={() => ({ level: 0.35, bright: 0.4 })} />
      </>
    );
    const avatars = screen.getAllByRole('img');
    const checkResources = () => {
      const ids = avatars.flatMap((svg) => [...svg.querySelectorAll('[id]')].map((el) => el.id));
      expect(new Set(ids).size).toBe(ids.length);
      for (const svg of avatars) {
        for (const element of svg.querySelectorAll('*')) {
          const targetIds = ['fill', 'stroke', 'clip-path', 'mask', 'filter']
            .map((attribute) => element.getAttribute(attribute)?.match(/^url\(#(.+)\)$/)?.[1])
            .filter(Boolean);
          for (const id of targetIds) {
            const target = svg.querySelector(`[id="${id}"]`);
            expect(target).not.toBeNull();
            expect(target).toBe(document.getElementById(id));
          }
        }
        const interior = svg.querySelector('g[clip-path$="-mouth-clip)"]');
        const id = interior.getAttribute('clip-path').slice(5, -1);
        expect(document.getElementById(id).firstElementChild.getAttribute('d')).toBe(interior.previousElementSibling.getAttribute('d'));
      }
    };
    act(() => jest.advanceTimersByTime(1000));
    checkResources();
    expect(avatars[0].querySelector('g[clip-path$="-mouth-clip)"]').style.opacity).toBe('0');
    expect(avatars[1].querySelector('g[clip-path$="-mouth-clip)"]').style.opacity).toBe('1');
    rerender(<><SamAvatar mode="thinking" /><SamAvatar mode="idle" /></>);
    act(() => jest.advanceTimersByTime(1000));
    checkResources();
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('the cropped web avatar retains the app breathing amplitude and timing', () => {
  let frame;
  const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
  const raf = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frame = callback; return 1; });
  const cancel = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  try {
    const { unmount } = render(<SamAvatar viewTop={96} viewHeight={590} />);
    const svg = screen.getByRole('img');
    const body = svg.lastElementChild.firstElementChild;
    for (let seconds = 1; seconds <= 3; seconds += 1) {
      const callback = frame;
      const timestamp = seconds * 1000;
      act(() => callback(timestamp));
      const [, y] = body.getAttribute('transform').match(/translate\(([-.\d]+) ([-.\d]+)\)/).slice(1).map(Number);
      expect(y).toBeCloseTo(Math.sin(seconds * 1.6) * 1.6, 1);
      expect(Math.abs(y)).toBeLessThanOrEqual(1.6);
    }
    expect(svg).toHaveAttribute('viewBox', '0 96 520 590');
    unmount();
  } finally {
    clock.mockRestore();
    raf.mockRestore();
    cancel.mockRestore();
  }
});
/* eslint-enable testing-library/no-node-access */

test('the thinking trail shows three bubbles and a cloud, then hides them when Sam stops thinking', () => {
  jest.useFakeTimers();
  try {
    const { container, rerender, unmount } = render(<SamAvatar mode="thinking" />);
    const trail = container.querySelector('.eg-sam-thought-trail');
    expect(trail.querySelectorAll('circle')).toHaveLength(3);
    const cloud = trail.querySelector('path');
    act(() => jest.advanceTimersByTime(40));
    for (const shape of [...trail.querySelectorAll('circle'), cloud]) {
      expect(Number(shape.style.opacity)).toBeGreaterThan(0.5);
    }
    rerender(<SamAvatar mode="idle" />);
    act(() => jest.advanceTimersByTime(40));
    expect(cloud.style.opacity).toBe('0');
    unmount();
  } finally {
    jest.useRealTimers();
  }
});
