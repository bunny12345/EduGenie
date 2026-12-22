import { evaluateFormula, formatNumber, parseFormula, substituteExpression } from './masteryFormula';

const run = (expression, values = {}) => evaluateFormula(parseFormula(expression, Object.keys(values)), values);

test('evaluates the shared grammar', () => {
  expect(run('a1 + (n - 1) * d', { a1: 6, n: 6, d: -4 })).toBe(-14);
  expect(run('V / R', { V: 12, R: 4 })).toBe(3);
  expect(run('sqrt(x^2 + y^2)', { x: 3, y: 4 })).toBe(5);
  expect(run('-b + 2', { b: 3 })).toBe(-1);
  expect(run('-2^2')).toBe(-4);
  expect(run('2^3^2')).toBe(512);
  expect(run('max(1, 2, 3) + min(4, 5)')).toBe(7);
  expect(run('sin(rad(30))')).toBeCloseTo(0.5, 9);
  expect(run('m * 9.8', { m: 0.5 })).toBe(4.9);
  expect(run('pi * r^2', { r: 1 })).toBe(Math.PI);
});

test('rejects anything that is not plain arithmetic', () => {
  ['2n', 'a(b)', 'x + y', 'constructor', 'process.exit()', '1 +', '(1', 'sqrt()', 'sqrt(1, 2)', 'min(1)',
    'a; b', '"a"', '((((((((((((1))))))))))))', '1'.repeat(121)].forEach((bad) => {
    expect(() => parseFormula(bad, ['a', 'b'])).toThrow();
  });
});

test('formats results and substitutes live values identically on every client', () => {
  expect(formatNumber(-14)).toBe('−14');
  expect(formatNumber(-0)).toBe('0');
  expect(formatNumber(1 / 3)).toBe('0.3333');
  expect(formatNumber(4.9)).toBe('4.9');
  expect(formatNumber(12345678)).toBe('1.235e+7');
  expect(formatNumber(0.00001)).toBe('1.000e−5');
  expect(formatNumber(Infinity)).toBe('—');
  expect(substituteExpression('a1 + (n - 1) * d', { a1: 6, n: 6, d: -4 })).toBe('6 + (6 − 1) × (−4)');
  expect(substituteExpression('V / R', { V: 12, R: 4 })).toBe('12 ÷ 4');
  expect(substituteExpression('sqrt(x^2 + y^2)', { x: 3, y: 4 })).toBe('sqrt(3^2 + 4^2)');
  expect(substituteExpression('-b + 2', { b: 3 })).toBe('− 3 + 2');
  expect(substituteExpression('m * 9.8', { m: 0.5 })).toBe('0.5 × 9.8');
  expect(substituteExpression('max(a, b)', { a: 1, b: 2 })).toBe('max(1, 2)');
});
