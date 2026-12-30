import type { DiagramMark } from './visual-drawing';

export type SpokenWord = [string, number, number];
export type LabelAnchor = { text: string; x: number; y: number; marks: DiagramMark[] };

type Token = { value: string; raw: string; start: number; end: number; stop: boolean; opening: boolean; prev: string; next: string };
type Span = { from: number; to: number };
type Point = [number, number];

const NUMBERS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16', seventeen: '17', eighteen: '18',
  nineteen: '19', twenty: '20', thirty: '30', forty: '40', fifty: '50', sixty: '60', seventy: '70', eighty: '80', ninety: '90',
  alpha: 'α', beta: 'β', theta: 'θ', pi: 'π',
};
const UNITS: Record<string, string> = {
  centimetre: 'cm', centimetres: 'cm', centimeter: 'cm', centimeters: 'cm', metre: 'm', metres: 'm', meter: 'm', meters: 'm',
  kilometre: 'km', kilometres: 'km', millimetre: 'mm', millimetres: 'mm',
};
const FRACTIONS: Record<string, string> = { third: '3', quarter: '4', fourth: '4', fifth: '5', sixth: '6', eighth: '8' };
const RATIOS: Record<string, string> = { sine: 'sin', cosine: 'cos', tangent: 'tan' };
const SILENT = new Set(['degree', 'degrees', 'times', 'multiplied', 'the']);
// Words around a lone "a" that show it names a side or angle rather than being the article.
const BEFORE_LETTER = new Set(['angle', 'triangle', 'side', 'length', 'times', 'plus', 'minus', 'point', 'vertex', 'letter', 'called', 'be']);
const AFTER_LETTER = new Set(['times', 'equals', 'and', 'is', 'plus', 'minus', 'degrees', 'root', 'over']);

const bare = (word: string) => word.replace(/^[^\p{L}\p{N}√]+|[^\p{L}\p{N}°√]+$/gu, '');

// Speech ("square root of 2 centimetres") and board text ("√2 cm") reduce to the same tokens.
function tokenize(words: SpokenWord[]): Token[] {
  const tokens: Token[] = [];
  const raws = words.map(([word]) => bare(word));
  words.forEach(([word, start, end], index) => {
    const parts = word.replace(/(\d),(?=\d{3})/g, '$1').replace(/[√/=]/g, ' $& ').replace(/:/g, ' to ')
      .replace(/[°×·(),;!?"'’-]|\.(?!\d)/g, ' ').replace(/(\d)(?=\p{L})|(\p{L})(?=\d)/gu, '$& ').split(/\s+/).filter(Boolean);
    const stop = /[,.;:!?]$/.test(word);
    parts.forEach((part, i) => {
      const lower = part.toLowerCase();
      if (SILENT.has(lower)) return;
      const last = tokens[tokens.length - 1];
      const token = {
        raw: part, start, end, stop: stop && i === parts.length - 1,
        opening: index === 0 || /[.!?]$/.test(words[index - 1][0]),
        prev: (raws[index - 1] ?? '').toLowerCase(), next: (raws[index + 1] ?? '').toLowerCase(),
      };
      const push = (value: string) => tokens.push({ ...token, value });
      if (lower === 'root') {
        if (last?.value === 'square') { tokens.pop(); tokens.push({ ...token, value: '√', start: last.start }); } else push('√');
      } else if (lower === 'of' && (last?.value === '√' || ['half', 'sine', 'cosine', 'tangent'].includes(last?.raw.toLowerCase() ?? ''))) return;
      else if (lower === 'half' || (FRACTIONS[lower] && /^(\d+|a)$/.test(last?.value ?? ''))) {
        // "one half", "a half" and a bare "half" all read as 1 / 2.
        if (last?.value === 'a') tokens[tokens.length - 1] = { ...last, value: '1' };
        else if (!/^\d+$/.test(last?.value ?? '')) push('1');
        push('/');
        push(FRACTIONS[lower] ?? '2');
      } else if (lower === 'over' || lower === 'divided') push('/');
      else if (lower === 'by' && last?.value === '/') return;
      else if (lower === 'equals') push('=');
      else push(NUMBERS[lower] ?? UNITS[lower] ?? RATIOS[lower] ?? lower);
    });
  });
  return tokens;
}

const single = (text: string) => /^\p{L}°?$/u.test(text);

function lone(token: Token, letter: string) {
  if (token.raw !== letter) return false;
  if (letter !== 'a' && letter !== 'A') return true;
  if (BEFORE_LETTER.has(token.prev)) return true;
  if (token.opening && !token.stop) return false;
  return token.stop || (letter === 'A' ? token.next !== 'square' : AFTER_LETTER.has(token.next));
}

function find(tokens: Token[], wanted: string): Span[] {
  const found: Span[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let joined = '';
    for (let j = i; j < tokens.length && wanted.startsWith(joined + tokens[j].value); j++) {
      joined += tokens[j].value;
      if (joined === wanted) { found.push({ from: i, to: j }); break; }
      if (tokens[j].stop) break;
    }
  }
  return found;
}

function labelSpans(tokens: Token[], text: string): Span[] {
  if (single(text)) {
    const letter = text.replace('°', '');
    return tokens.flatMap((token, i) => (lone(token, letter) ? [{ from: i, to: i }] : []));
  }
  const key = (value: string) => tokenize([[value, 0, 0]]).map((token) => token.value);
  const whole = key(text);
  let spans = find(tokens, whole.join(''));
  // "a√2" is usually spoken the other way round: "root 2 times a".
  const root = whole.indexOf('√');
  if (!spans.length && root > 0 && root === whole.length - 2) spans = find(tokens, [...whole.slice(root), ...whole.slice(0, root)].join(''));
  // "AB = 1" or "25 m between feet" are rarely read verbatim; their named part is.
  if (!spans.length && text.includes('=')) {
    spans = text.split('=').map((side) => key(side).join('')).filter((side) => side.length > 1).flatMap((side) => find(tokens, side));
  }
  const unit = whole.findIndex((value) => ['cm', 'm', 'km', 'mm'].includes(value));
  const quantity = whole.findIndex((value) => /^[\d√]/.test(value));
  if (!spans.length && quantity >= 0 && unit > quantity) spans = find(tokens, whole.slice(quantity, unit + 1).join(''));
  return spans;
}

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const pairs = (coords: number[]) => Array.from({ length: coords.length / 2 }, (_, i): Point => [coords[i * 2], coords[i * 2 + 1]]);

function geometry(marks: DiagramMark[]) {
  const segments: { a: Point; b: Point; at: number }[] = [];
  const vertices: { point: Point; mark: DiagramMark }[] = [];
  for (const mark of marks) {
    if (mark.shape === 'dot') vertices.push({ point: [mark.coords[0], mark.coords[1]], mark });
    if (mark.shape !== 'line' && mark.shape !== 'polygon') continue;
    const points = pairs(mark.coords);
    points.forEach((point) => vertices.push({ point, mark }));
    const closed = mark.shape === 'polygon' ? [...points, points[0]] : points;
    closed.slice(1).forEach((b, i) => {
      // Short strokes are right-angle markers, not sides.
      if (distance(closed[i], b) >= 30) segments.push({ a: closed[i], b, at: mark.at });
    });
  }
  return { segments, vertices };
}

// The one side a length or name is written beside; ambiguous placements are left alone.
function sideBeside(segments: { a: Point; b: Point; at: number }[], x: number, y: number) {
  const near = segments.flatMap(({ a, b, at }) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const along = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy);
    if (along < 0.15 || along > 0.85) return [];
    const away = distance([x, y], [a[0] + dx * along, a[1] + dy * along]);
    return away <= 32 ? [{ a, b, at, away }] : [];
  }).sort((one, two) => one.away - two.away);
  const [best, second] = near;
  const same = second && ((distance(best.a, second.a) < 3 && distance(best.b, second.b) < 3) || (distance(best.a, second.b) < 3 && distance(best.b, second.a) < 3));
  return best && (!second || same || second.away - best.away >= 6) ? best : null;
}

// Marks each label, and the side, angle or points it names, with the times Sam is saying it.
export function highlightMarks(marks: DiagramMark[], anchors: LabelAnchor[], words: SpokenWord[]): DiagramMark[] {
  const tokens = tokenize(words);
  if (!tokens.length) return marks;
  const { segments, vertices } = geometry(marks);
  const flashes = new Map<string, DiagramMark>();
  const light = (mark: DiagramMark, { from, to }: Span) => {
    const start = Math.max(0, tokens[from].start - 100);
    const end = tokens[to].end + 900;
    if (mark.at >= end) return;
    const windows = mark.hi ??= [];
    windows.push([start, end]);
    windows.sort((one, two) => one[0] - two[0]);
    for (let i = windows.length - 1; i > 0; i--) {
      if (windows[i][0] <= windows[i - 1][1]) {
        windows[i - 1] = [windows[i - 1][0], Math.max(windows[i - 1][1], windows[i][1])];
        windows.splice(i, 1);
      }
    }
  };
  const flash = (a: Point, b: Point, drawnAt: number, span: Span) => {
    if (drawnAt >= tokens[span.to].end + 900) return;
    const key = [a.join(), b.join()].sort().join('|');
    const mark = flashes.get(key) ?? { shape: 'line' as const, coords: [...a, ...b], color: '#FF4FD8', at: drawnAt, ms: 1, flash: true };
    light(mark, span);
    if (mark.hi) flashes.set(key, mark);
  };
  const points = new Map<string, LabelAnchor>();
  const named = new Set<string>();
  for (const anchor of anchors) {
    const { text, x, y } = anchor;
    if (/^\p{Lu}$/u.test(text)) points.set(text, anchor);
    named.add(text);
    const spans = labelSpans(tokens, text);
    const angle = /°|degree/i.test(text);
    const arc = !angle ? undefined : marks
      .filter((mark) => mark.shape === 'arc' && distance([mark.coords[0], mark.coords[1]], [x, y]) <= mark.coords[2] + 30)
      .sort((one, two) => distance([one.coords[0], one.coords[1]], [x, y]) - distance([two.coords[0], two.coords[1]], [x, y]))[0];
    const side = angle || /^\p{Lu}{1,4}$/u.test(text) ? null : sideBeside(segments, x, y);
    for (const span of spans) {
      const start = tokens[span.from].start;
      // A length or angle named just before its cue appears as it is said, if its figure is already there.
      if ((side ?? arc) && (side ?? arc)!.at <= start) anchor.marks.forEach((mark) => { mark.at = Math.min(mark.at, start); });
      anchor.marks.forEach((mark) => light(mark, span));
      if (arc) light(arc, span);
      if (side) flash(side.a, side.b, side.at, span);
    }
  }
  // "AB" or "triangle ABC" lights the lettered points and the sides joining them.
  tokens.forEach((token, i) => {
    if (!/^\p{Lu}{2,4}$/u.test(token.raw) || named.has(token.raw)) return;
    const letters = [...token.raw];
    if (!letters.every((letter) => points.has(letter))) return;
    const span = { from: i, to: i };
    const corners = letters.map((letter) => {
      const anchor = points.get(letter)!;
      anchor.marks.forEach((mark) => light(mark, span));
      const at: Point = [anchor.x, anchor.y];
      return vertices.filter(({ point }) => distance(point, at) <= 28).sort((one, two) => distance(one.point, at) - distance(two.point, at))[0];
    });
    const joins = corners.slice(1).map((corner, j) => [corners[j], corner]);
    if (token.prev === 'triangle' && corners.length === 3) joins.push([corners[2], corners[0]]);
    for (const [one, two] of joins) {
      if (one && two && distance(one.point, two.point) > 1) flash(one.point, two.point, Math.max(one.mark.at, two.mark.at), span);
    }
  });
  if (!flashes.size) return marks;
  // Lit sides sit under the lettering.
  const firstLabel = marks.findIndex((mark) => mark.shape === 'label');
  const at = firstLabel < 0 ? marks.length : firstLabel;
  return [...marks.slice(0, at), ...flashes.values(), ...marks.slice(at)];
}
