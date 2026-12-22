// Safe, eval-free formula engine for Mastery Path visuals. The web and Flutter
// clients ship the same grammar so a sandboxed expression behaves identically
// everywhere; keep all three in sync (web/src/masteryFormula.js,
// mobile/lib/utils/mastery_formula.dart).

export type FormulaVariable = { name: string; label: string; min: number; max: number; step: number; value: number; unit?: string };
export type FormulaVisual = {
  type: 'formula';
  title: string;
  display: string;
  result: string;
  unit?: string;
  expression: string;
  variables: FormulaVariable[];
  view: 'graph' | 'dots' | 'line';
  xVar: string;
  scaleMin?: number;
  scaleMax?: number;
};
export type ExploreVisual = {
  type: 'explore';
  title: string;
  layout: 'flow' | 'timeline' | 'grid';
  items: Array<{ label: string; detail: string; tag?: string }>;
};
export type MasteryVisual = FormulaVisual | ExploreVisual;

type Node =
  | { k: 'num'; v: number }
  | { k: 'var'; name: string }
  | { k: 'neg'; a: Node }
  | { k: 'bin'; op: '+' | '-' | '*' | '/' | '^'; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[] };

const CONSTANTS = new Map<string, number>([['pi', Math.PI], ['e', Math.E]]);
const FUNCTIONS = new Map<string, { arity: number | 'many'; run: (...args: number[]) => number }>(Object.entries({
  sqrt: { arity: 1, run: Math.sqrt }, abs: { arity: 1, run: Math.abs },
  sin: { arity: 1, run: Math.sin }, cos: { arity: 1, run: Math.cos }, tan: { arity: 1, run: Math.tan },
  ln: { arity: 1, run: Math.log }, log: { arity: 1, run: Math.log10 }, exp: { arity: 1, run: Math.exp },
  rad: { arity: 1, run: (x) => x * Math.PI / 180 },
  min: { arity: 'many' as const, run: Math.min }, max: { arity: 'many' as const, run: Math.max },
}));
const RESERVED = new Set([...CONSTANTS.keys(), ...FUNCTIONS.keys()]);
const MAX_LENGTH = 120;
const MAX_TOKENS = 80;
const MAX_DEPTH = 10;

class FormulaError extends Error {}

export function parseFormula(source: string, variables: string[]): Node {
  if (typeof source !== 'string' || !source.trim() || source.length > MAX_LENGTH) throw new FormulaError('length');
  const tokens = source.match(/\s*(?:\d+\.?\d*|\.\d+|[A-Za-z][A-Za-z0-9_]*|[-+*/^(),]|\S)/g) || [];
  if (tokens.length > MAX_TOKENS || tokens.join('').replace(/\s/g, '') !== source.replace(/\s/g, '')) throw new FormulaError('tokens');
  const list = tokens.map((token) => token.trim());
  const known = new Set(variables);
  let index = 0;
  let depth = 0;
  const peek = () => list[index];
  const take = () => list[index++];
  const enter = () => { if (++depth > MAX_DEPTH) throw new FormulaError('depth'); };
  const leave = () => { depth--; };
  function expression(): Node {
    enter();
    let node = term();
    while (peek() === '+' || peek() === '-') node = { k: 'bin', op: take() as '+' | '-', a: node, b: term() };
    leave();
    return node;
  }
  function term(): Node {
    let node = unary();
    while (peek() === '*' || peek() === '/') node = { k: 'bin', op: take() as '*' | '/', a: node, b: unary() };
    return node;
  }
  function unary(): Node {
    if (peek() === '-') { take(); enter(); const node: Node = { k: 'neg', a: unary() }; leave(); return node; }
    if (peek() === '+') { take(); return unary(); }
    return power();
  }
  function power(): Node {
    const base = primary();
    if (peek() === '^') { take(); return { k: 'bin', op: '^', a: base, b: unary() }; }
    return base;
  }
  function primary(): Node {
    const token = take();
    if (token === undefined) throw new FormulaError('end');
    if (/^(?:\d|\.\d)/.test(token)) {
      const value = Number(token);
      if (!Number.isFinite(value)) throw new FormulaError('number');
      return { k: 'num', v: value };
    }
    if (token === '(') {
      const node = expression();
      if (take() !== ')') throw new FormulaError('paren');
      return node;
    }
    if (/^[A-Za-z]/.test(token)) {
      if (peek() === '(') {
        const fn = FUNCTIONS.get(token);
        if (!fn) throw new FormulaError('function');
        take();
        const args: Node[] = [];
        if (peek() !== ')') {
          args.push(expression());
          while (peek() === ',') { take(); args.push(expression()); }
        }
        if (take() !== ')') throw new FormulaError('paren');
        if (fn.arity === 'many' ? args.length < 2 || args.length > 4 : args.length !== fn.arity) throw new FormulaError('arity');
        return { k: 'call', fn: token, args };
      }
      if (CONSTANTS.has(token)) return { k: 'num', v: CONSTANTS.get(token)! };
      if (!known.has(token)) throw new FormulaError('variable');
      return { k: 'var', name: token };
    }
    throw new FormulaError('token');
  }
  const root = expression();
  if (index !== list.length) throw new FormulaError('trailing');
  return root;
}

export function evaluateFormula(node: Node, values: Record<string, number>): number {
  switch (node.k) {
    case 'num': return node.v;
    case 'var': return values[node.name];
    case 'neg': return -evaluateFormula(node.a, values);
    case 'call': return FUNCTIONS.get(node.fn)!.run(...node.args.map((arg) => evaluateFormula(arg, values)));
    default: {
      const a = evaluateFormula(node.a, values);
      const b = evaluateFormula(node.b, values);
      switch (node.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        default: return a ** b;
      }
    }
  }
}

function finiteNumber(value: unknown, limit = 1e6): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit ? value : undefined;
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() && value.trim().length <= max ? value.trim() : undefined;
}

function sampleRange(node: Node, variables: FormulaVariable[]): { min: number; max: number } | undefined {
  const samples: number[] = [];
  const points = (variable: FormulaVariable) => [variable.min, (variable.min + variable.max) / 2, variable.max, variable.value];
  const walk = (index: number, values: Record<string, number>) => {
    if (index === variables.length) { samples.push(evaluateFormula(node, values)); return; }
    for (const point of points(variables[index])) walk(index + 1, { ...values, [variables[index].name]: point });
  };
  walk(0, {});
  if (samples.some((value) => !Number.isFinite(value) || Math.abs(value) > 1e9)) return undefined;
  return { min: Math.min(...samples), max: Math.max(...samples) };
}

function niceStep(span: number): number {
  const rough = span / 10;
  const power = 10 ** Math.floor(Math.log10(rough || 1));
  const unit = rough / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

export function readFormulaVisual(raw: Record<string, unknown>): FormulaVisual | undefined {
  const title = text(raw.title, 80);
  const display = text(raw.display, 100);
  const result = text(raw.result, 30);
  const expression = text(raw.expression, MAX_LENGTH);
  if (!title || !display || !result || !expression || !Array.isArray(raw.variables)) return undefined;
  if (raw.variables.length < 1 || raw.variables.length > 4) return undefined;
  const variables: FormulaVariable[] = [];
  for (const item of raw.variables as Array<Record<string, unknown>>) {
    const name = typeof item?.name === 'string' ? item.name : '';
    const label = text(item?.label, 40);
    const min = finiteNumber(item?.min);
    const max = finiteNumber(item?.max);
    const step = finiteNumber(item?.step);
    const value = finiteNumber(item?.value);
    const unit = item?.unit === undefined || item.unit === '' ? undefined : text(item.unit, 14);
    if (!/^[A-Za-z][A-Za-z0-9_]{0,9}$/.test(name) || RESERVED.has(name) || variables.some((v) => v.name === name) ||
        !label || min === undefined || max === undefined || step === undefined || value === undefined ||
        min >= max || step <= 0 || (max - min) / step > 500 || (max - min) / step < 1 || value < min || value > max ||
        (item?.unit !== undefined && item.unit !== '' && !unit)) return undefined;
    variables.push({ name, label, min, max, step, value, ...(unit ? { unit } : {}) });
  }
  let node: Node;
  try { node = parseFormula(expression, variables.map((variable) => variable.name)); } catch (error) {
    if (error instanceof FormulaError) return undefined;
    throw error;
  }
  const range = sampleRange(node, variables);
  if (!range) return undefined;
  const view = raw.view === 'dots' || raw.view === 'line' ? raw.view : 'graph';
  const xVar = typeof raw.xVar === 'string' && variables.some((variable) => variable.name === raw.xVar)
    ? raw.xVar : variables[0].name;
  const unit = raw.unit === undefined || raw.unit === '' ? undefined : text(raw.unit, 14);
  if (raw.unit !== undefined && raw.unit !== '' && !unit) return undefined;
  let scaleMin = finiteNumber(raw.scaleMin, 1e9);
  let scaleMax = finiteNumber(raw.scaleMax, 1e9);
  if (view === 'line') {
    if (scaleMin === undefined || scaleMax === undefined || scaleMin >= scaleMax ||
        range.min < scaleMin - (scaleMax - scaleMin) || range.max > scaleMax + (scaleMax - scaleMin)) {
      const span = range.max - range.min || Math.abs(range.max) || 1;
      const step = niceStep(span);
      scaleMin = Math.floor((range.min - span * 0.1) / step) * step;
      scaleMax = Math.ceil((range.max + span * 0.1) / step) * step;
    }
  } else {
    scaleMin = undefined;
    scaleMax = undefined;
  }
  return {
    type: 'formula', title, display, result, expression, variables, view, xVar,
    ...(unit ? { unit } : {}),
    ...(scaleMin !== undefined && scaleMax !== undefined ? { scaleMin, scaleMax } : {}),
  };
}

export function readExploreVisual(raw: Record<string, unknown>): ExploreVisual | undefined {
  const title = text(raw.title, 80);
  const layout = raw.layout === 'flow' || raw.layout === 'timeline' || raw.layout === 'grid' ? raw.layout : undefined;
  if (!title || !layout || !Array.isArray(raw.items) || raw.items.length < 2 || raw.items.length > 6) return undefined;
  const items: ExploreVisual['items'] = [];
  for (const item of raw.items as Array<Record<string, unknown>>) {
    const label = text(item?.label, 40);
    const detail = text(item?.detail, 220);
    const tag = item?.tag === undefined || item.tag === '' ? undefined : text(item.tag, 24);
    if (!label || !detail || (item?.tag !== undefined && item.tag !== '' && !tag)) return undefined;
    items.push({ label, detail, ...(tag ? { tag } : {}) });
  }
  if (new Set(items.map(({ label }) => label.toLowerCase())).size !== items.length) return undefined;
  return { type: 'explore', title, layout, items };
}

// Visuals are optional extras: an invalid one is dropped so it never blocks a Unit's path.
export function readMasteryVisual(raw: unknown): MasteryVisual | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const visual = raw as Record<string, unknown>;
  if (visual.type === 'formula') return readFormulaVisual(visual);
  if (visual.type === 'explore') return readExploreVisual(visual);
  return undefined;
}
