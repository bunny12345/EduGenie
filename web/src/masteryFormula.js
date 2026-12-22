// Safe, eval-free formula engine for Mastery Path visuals. It mirrors the grammar in
// backend/src/chat/mastery-formula.ts and mobile/lib/utils/mastery_formula.dart; keep all three in sync.

const CONSTANTS = new Map([['pi', Math.PI], ['e', Math.E]]);
const FUNCTIONS = new Map([
  ['sqrt', { arity: 1, run: Math.sqrt }], ['abs', { arity: 1, run: Math.abs }],
  ['sin', { arity: 1, run: Math.sin }], ['cos', { arity: 1, run: Math.cos }], ['tan', { arity: 1, run: Math.tan }],
  ['ln', { arity: 1, run: Math.log }], ['log', { arity: 1, run: Math.log10 }], ['exp', { arity: 1, run: Math.exp }],
  ['rad', { arity: 1, run: (x) => x * Math.PI / 180 }],
  ['min', { arity: 'many', run: Math.min }], ['max', { arity: 'many', run: Math.max }],
]);
const MAX_LENGTH = 120;
const MAX_TOKENS = 80;
const MAX_DEPTH = 10;

export function tokenize(source) {
  if (typeof source !== 'string' || !source.trim() || source.length > MAX_LENGTH) throw new Error('Invalid formula');
  const tokens = (source.match(/\s*(?:\d+\.?\d*|\.\d+|[A-Za-z][A-Za-z0-9_]*|[-+*/^(),]|\S)/g) || []).map((token) => token.trim());
  if (tokens.length > MAX_TOKENS || tokens.join('') !== source.replace(/\s/g, '')) throw new Error('Invalid formula');
  return tokens;
}

export function parseFormula(source, variables) {
  const list = tokenize(source);
  const known = new Set(variables);
  let index = 0;
  let depth = 0;
  const peek = () => list[index];
  const take = () => list[index++];
  const fail = () => { throw new Error('Invalid formula'); };
  const guard = (build) => {
    if (++depth > MAX_DEPTH) fail();
    const node = build();
    depth--;
    return node;
  };
  const expression = () => guard(() => {
    let node = term();
    while (peek() === '+' || peek() === '-') node = { k: 'bin', op: take(), a: node, b: term() };
    return node;
  });
  function term() {
    let node = unary();
    while (peek() === '*' || peek() === '/') node = { k: 'bin', op: take(), a: node, b: unary() };
    return node;
  }
  function unary() {
    if (peek() === '-') { take(); return guard(() => ({ k: 'neg', a: unary() })); }
    if (peek() === '+') { take(); return unary(); }
    return power();
  }
  function power() {
    const base = primary();
    if (peek() === '^') { take(); return { k: 'bin', op: '^', a: base, b: unary() }; }
    return base;
  }
  function primary() {
    const token = take();
    if (token === undefined) fail();
    if (/^(?:\d|\.\d)/.test(token)) return { k: 'num', v: Number(token) };
    if (token === '(') {
      const node = expression();
      if (take() !== ')') fail();
      return node;
    }
    if (/^[A-Za-z]/.test(token)) {
      if (peek() === '(') {
        const fn = FUNCTIONS.get(token);
        if (!fn) fail();
        take();
        const args = [];
        if (peek() !== ')') {
          args.push(expression());
          while (peek() === ',') { take(); args.push(expression()); }
        }
        if (take() !== ')') fail();
        if (fn.arity === 'many' ? args.length < 2 || args.length > 4 : args.length !== fn.arity) fail();
        return { k: 'call', fn: token, args };
      }
      if (CONSTANTS.has(token)) return { k: 'num', v: CONSTANTS.get(token) };
      if (!known.has(token)) fail();
      return { k: 'var', name: token };
    }
    return fail();
  }
  const root = expression();
  if (index !== list.length) fail();
  return root;
}

export function evaluateFormula(node, values) {
  switch (node.k) {
    case 'num': return node.v;
    case 'var': return values[node.name];
    case 'neg': return -evaluateFormula(node.a, values);
    case 'call': return FUNCTIONS.get(node.fn).run(...node.args.map((arg) => evaluateFormula(arg, values)));
    default: {
      const a = evaluateFormula(node.a, values);
      const b = evaluateFormula(node.b, values);
      if (node.op === '+') return a + b;
      if (node.op === '-') return a - b;
      if (node.op === '*') return a * b;
      if (node.op === '/') return a / b;
      return a ** b;
    }
  }
}

export function formatNumber(value) {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  const magnitude = Math.abs(value);
  const text = magnitude >= 1e7 || magnitude < 1e-4 ? value.toExponential(3) : String(Number(value.toFixed(4)));
  return text.replace(/-/g, '−');
}

const OPERATORS = { '+': ' + ', '-': ' − ', '*': ' × ', '/': ' ÷ ', ',': ', ' };

// Shows the formula with the current slider values filled in, e.g. "6 + (6 − 1) × (−4)".
export function substituteExpression(expression, values) {
  const text = tokenize(expression).map((token) => {
    if (OPERATORS[token]) return OPERATORS[token];
    if (Object.prototype.hasOwnProperty.call(values, token)) {
      const value = formatNumber(values[token]);
      return values[token] < 0 ? `(${value})` : value;
    }
    return token;
  }).join('');
  return text.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s+/g, ' ').trim();
}
