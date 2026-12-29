import katex from 'katex';
import { mathSegments } from './mathText';

const tex = (text) => mathSegments(text, true).filter((segment) => segment.tex != null).map((segment) => segment.tex);

test('typesets plain-text fractions, roots and powers from question banks', () => {
  expect(tex('P(black) = 4/9 and P(white) = 5/9.')).toEqual(['\\frac{4}{9}', '\\frac{5}{9}']);
  expect(tex('5/9 = (5 × 13)/(9 × □) = □/□')).toEqual([
    '\\frac{5}{9}=\\frac{5\\times 13}{9\\times \\square }=\\frac{\\square }{\\square }',
  ]);
  expect(tex('Height = √(25² − 20²) = √225 = 15 cm.')[0]).toContain('\\sqrt{{25}^{2}-{20}^{2}}');
  expect(tex('So x² + 6x − 40 = 0 = (x − 4)(x + 10).')).toEqual([
    '{x}^{2}+6x-40=0=\\left(x-4\\right)\\left(x+10\\right)',
  ]);
  expect(tex('Area = 4 × 6 × sin 60° = 10√3 cm².').join(' ')).toContain('\\sin 60^{\\circ}=10\\sqrt{3}');
});

test('leaves prose, dates, rates and measurements as written', () => {
  for (const text of ['Use and/or here on 12/05/2026.', 'A speed of 5 m/s for 28 m³ of water.', 'Count 4 + 5 = 9 beads, ratio 8:27.',
    'a. First box - a small one.']) {
    expect(mathSegments(text, true)).toEqual([{ text }]);
  }
  expect(mathSegments('Half is 1/2.', false)).toEqual([{ text: 'Half is 1/2.' }]);
});

test('keeps every character of the source and renders valid LaTeX', () => {
  const text = 'Thus x² − 7x + 2 = (x − (7 + √41)/2)(x − (7 − √41)/2), so \\(\\frac{9}{36}=\\frac14\\) and V = ⅓πr²h.';
  const segments = mathSegments(text, true);
  expect(segments.map((segment) => segment.text).join('')).toBe(text);
  segments.filter((segment) => segment.tex).forEach((segment) => expect(() => katex.renderToString(segment.tex)).not.toThrow());
});
