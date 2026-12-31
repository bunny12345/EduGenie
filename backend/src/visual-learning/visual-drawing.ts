import { ServiceUnavailableException } from '@nestjs/common';
import { highlightMarks, LabelAnchor, SpokenWord } from './visual-highlight';

const INKS = {
  chalk: '#EDF5FF', gold: '#FFD56B', mint: '#66E8BC', sky: '#78CEFF', coral: '#FF9788', lilac: '#C5ACFF',
};
const SHAPES = ['sector', 'inscribed', 'axes', 'line', 'arrow', 'polygon', 'circle', 'ellipse', 'arc', 'dot', 'label', 'move'] as const;
type Shape = typeof SHAPES[number];
type Ink = keyof typeof INKS;
export type DrawingCommand = { shape: Shape; coords: number[]; ink: Ink; text: string; step: number };

export const drawingSchema = {
  type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['shape', 'coords', 'ink', 'text', 'step'],
    properties: {
      shape: { type: 'string', enum: [...SHAPES] }, coords: { type: 'array', items: { type: 'number' } },
      ink: { type: 'string', enum: Object.keys(INKS) }, text: { type: 'string' }, step: { type: 'integer' },
    },
  },
};

export const drawingGuide = [
  'DRAW THE EXPLANATION. Every concept, steps and example scene requires a drawing. Use [] for the other scene types which have their own layouts. Never substitute prose, an emoji, floating words or a decorative shape for an illustration. Draw what Sam is talking about as Sam talks about it. Make separate scenes for successive constructions that would clutter one board.',
  'drawing is a list of layered {shape,coords,ink,text,step} commands. The board is 400 wide by 300 high. Origin top left, x right, y DOWN. Leave margins. step 0 starts at the opening, step 1 when item 1 is spoken, step 2 at item 2, etc. Start with a visible construction by step 1, add details, highlights and labels at the matching item cues. Earlier strokes remain visible. Use contrasting ink: chalk, sky, mint, gold, coral, lilac. Use short plain text only for label or named geometry, otherwise text="".',
  'For a circle fraction use ONE sector command with coords [numerator,denominator] (1 to 24 equal parts). For a given central angle use [degrees] instead, 0 < degrees < 360. For the angle at the circumference subtending the same arc use inscribed with the same inputs. These full-board constructions automatically draw the circle, centre, equal divisions if specified, highlighted arc, radii, angle and, for inscribed, chords and half-angle. Use at most one preset per scene; add other commands only when they clarify the same figure without contradicting or obscuring it. text="" uses A,O,B and P or set text to 3 or 4 distinct letters in that order. step is the item revealing the result. Example: one third of a circle: {"shape":"sector","coords":[1,3],"ink":"gold","text":"AOB","step":3}. Narrate the split, then the arc and central angle, then calculate 120 degrees. Do not approximate such geometry with freehand shapes.',
  'For any other figure combine: axes [originX,originY] (arrowed x right, y up); line [x1,y1,x2,y2,...] (polyline); polygon [x1,y1,x2,y2,x3,y3,...] (closed, tinted); arrow or move [x1,y1,x2,y2] (vector or travelling dot); circle [cx,cy,r]; ellipse [cx,cy,rx,ry]; arc [cx,cy,r,startDegrees,sweepDegrees] (0 at right, positive clockwise); dot [x,y]; label [x,y] with centred text up to 22 characters. Keep lines, circles and labels inside the board. Leave room around labels; check endpoints meet. Keep moving dots clear of labels and arrowheads so the direction stays visible. No markup, code, URLs or SVG.',
].join('\n');

const invalid = (message: string): never => { throw new ServiceUnavailableException(message); };

// Only the swept curve has to be visible, not the whole circle; players clip anything past the board.
function mostlyOnBoard([x, y, r, start, sweep]: number[]) {
  const inside = Array.from({ length: 21 }, (_, i) => (start + sweep * i / 20) * Math.PI / 180)
    .filter((angle) => {
      const px = x + r * Math.cos(angle);
      const py = y + r * Math.sin(angle);
      return px >= -1 && px <= 401 && py >= -1 && py <= 301;
    });
  return inside.length > 10;
}

// With dropInvalid, an unusable command is left out so one bad stroke cannot fail a paid generation.
export function readDrawing(input: unknown, itemCount: number, scene: string, dropInvalid = false): DrawingCommand[] {
  if (!Array.isArray(input)) return invalid(`${scene} drawing must be a list.`);
  const read = (value: any, index: number): DrawingCommand[] => {
    const name = `${scene} drawing ${index + 1}`;
    if (!value || !SHAPES.includes(value.shape) || typeof value.ink !== 'string' || !Object.prototype.hasOwnProperty.call(INKS, value.ink)) {
      return invalid(`${name} needs a supported shape and ink.`);
    }
    const { shape, coords, ink, step } = value;
    if (!Number.isInteger(step) || step < 0 || step > itemCount) invalid(`${name} step must be 0 to ${itemCount}.`);
    // Long or multi-line labels are wrapped on the board; "<" and ">" are ordinary maths.
    const text = typeof value.text === 'string' ? value.text.replace(/\s+/g, ' ').trim() : null;
    if (text === null || text.length > 80 || /<\/?[a-z][^<>]*>|\\|:\/\//i.test(text)) {
      invalid(`${name} text must be plain words of at most 80 characters, without markup, LaTeX or URLs.`);
    }
    if (!Array.isArray(coords) || !coords.every(Number.isFinite)) invalid(`${name} needs finite numeric coordinates.`);
    const [x, y, a, b, sweep] = coords;
    const inside = (x: number, y: number) => x >= 0 && x <= 400 && y >= 0 && y <= 300;
    const fits = (rx: number, ry: number) => rx > 0 && ry > 0 && inside(x - rx, y - ry) && inside(x + rx, y + ry);
    const preset = shape === 'sector' || shape === 'inscribed';
    if (preset) {
      const fraction = coords.length === 2 && Number.isInteger(x) && Number.isInteger(y) && x > 0 && x < y && y <= 24;
      const degrees = coords.length === 1 && x > 0 && x < 360;
      if (!fraction && !degrees) invalid(`${name} needs [numerator,denominator] for a proper fraction or [central angle in degrees].`);
      if (text && (!/^[A-Z]+$/.test(text) || new Set(text).size !== text.length || text.length !== (shape === 'sector' ? 3 : 4))) {
        invalid(`${name} needs distinct point letters like ${shape === 'sector' ? 'AOB' : 'AOBP'} or empty text.`);
      }
    } else {
      const valid = (() => {
        switch (shape) {
          case 'axes': return coords.length === 2 && x >= 35 && x <= 350 && y >= 45 && y <= 265;
          case 'dot': return coords.length === 2 && inside(x, y);
          case 'label': return coords.length === 2 && inside(x, y) && text.length > 0;
          case 'circle': return coords.length === 3 && fits(a, a);
          case 'ellipse': return coords.length === 4 && fits(a, b);
          case 'arc': return coords.length === 5 && a > 0 && sweep !== 0 && mostlyOnBoard(coords);
          case 'move':
          case 'arrow': return coords.length === 4 && inside(x, y) && inside(a, b) && (a !== x || b !== y);
          case 'line':
          case 'polygon': return coords.length >= (shape === 'line' ? 4 : 6) && coords.length % 2 === 0 &&
            coords.every((v: number, i: number) => i % 2 || inside(v, coords[i + 1])) &&
            coords.some((v: number, i: number) => v !== coords[i % 2]);
        }
      })();
      if (!valid) invalid(`${name} has invalid ${shape} coordinates on the 400 by 300 board.`);
      // A full turn or an angle beyond 360 is still a drawable arc.
      if (shape === 'arc') {
        coords[3] = b % 360;
        coords[4] = Math.max(-359.9, Math.min(359.9, sweep));
      }
      // Words attached to a shape become a label beside it rather than failing the whole generation.
      if (shape !== 'label' && text) {
        const round = ['circle', 'ellipse', 'arc', 'dot', 'axes'].includes(shape);
        const mean = (offset: number) => {
          const values = (coords as number[]).filter((_, i) => i % 2 === offset);
          return values.reduce((total, v) => total + v, 0) / values.length;
        };
        return [{ shape, coords, ink, text: '', step },
          { shape: 'label', coords: round ? [x, y - 14] : [mean(0), mean(1) - 14].map((v) => Math.max(0, v)), ink, text, step }];
      }
    }
    return [{ shape, coords, ink, text, step }];
  };
  const commands = input.flatMap((value, index) => {
    try {
      return read(value, index);
    } catch (error) {
      if (!dropInvalid) throw error;
      return [];
    }
  });
  if (commands.filter(({ shape }) => shape === 'sector' || shape === 'inscribed').length > 1) {
    invalid(`${scene} use at most one full-board circle construction.`);
  }
  if (commands.length && !commands.some(({ shape, step }) => shape === 'sector' || shape === 'inscribed' || (shape !== 'label' && step <= 1))) {
    invalid(`${scene} draw a figure, not just words, by the first cue.`);
  }
  return commands;
}

type MarkShape = Exclude<Shape, 'sector' | 'inscribed' | 'axes' | 'arrow'> | 'wedge' | 'tip';
export type DiagramMark = {
  shape: MarkShape; coords: number[]; color: string; at: number; ms: number; text?: string;
  // Narration windows in which the mark is highlighted; "flash" marks show only then.
  hi?: [number, number][]; flash?: boolean;
};

// Resolve geometry and cue times once for both players. No model-authored SVG, paths or styles.
export function compileDrawing(commands: DrawingCommand[], items: { at?: number }[], durationMs: number, words: SpokenWord[] = []) {
  const marks: DiagramMark[] = [];
  const anchors: LabelAnchor[] = [];
  // Both players paint in array order. A travelling dot must not hide a vector's direction.
  const arrowheads: DiagramMark[] = [];
  const time = (step: number) => step > 0 ? items[step - 1]?.at ?? 0 : 0;
  const add = (shape: MarkShape, coords: number[], ink: Ink, start: number, ms = 650, text?: string) => {
    const at = Math.min(Math.round(start), Math.max(0, durationMs - 900));
    const layer = shape === 'tip' ? arrowheads : marks;
    layer.push({ shape, coords, color: INKS[ink], at, ms: Math.min(ms, Math.max(1, durationMs - at - 650)), ...(text ? { text } : {}) });
  };
  const label = (text: string, x: number, y: number, ink: Ink, at: number) => {
    const lines = text.match(/\S.{0,21}(?=\s|$)|\S{1,22}/g) ?? [];
    const top = Math.max(14, Math.min(286 - (lines.length - 1) * 20, y - (lines.length - 1) * 10));
    const first = marks.length;
    lines.forEach((line, i) => {
      const margin = Math.min(195, line.length * 5.5 + 6);
      add('label', [Math.max(margin, Math.min(400 - margin, x)), top + i * 20], ink, at, 250, line);
    });
    anchors.push({ text, x, y, marks: marks.slice(first) });
  };
  const arrow = ([x, y, u, v]: number[], ink: Ink, at: number) => {
    const angle = Math.atan2(v - y, u - x);
    const size = Math.min(14, Math.hypot(v - y, u - x) * 0.4);
    const wing = (offset: number) => [u - size * Math.cos(angle + offset), v - size * Math.sin(angle + offset)];
    add('line', [x, y, u, v], ink, at);
    add('tip', [u, v, ...wing(-0.45), ...wing(0.45)], ink, at + 530, 140);
  };
  for (const { shape, coords, text, ink, step } of commands) {
    const at = time(step);
    const [x, y] = coords;
    if (shape === 'axes') {
      arrow([16, y, 377, y], ink, at);
      arrow([x, 284, x, 21], ink, at);
      label('x', 387, y + 12, ink, at + 550);
      label('y', x - 15, 17, ink, at + 550);
      label('O', x - 13, y + 15, ink, at + 550);
    } else if (shape === 'arrow') arrow(coords, ink, at);
    else if (shape === 'label') label(text, x, y, ink, at);
    else if (shape === 'sector' || shape === 'inscribed') {
      const [a, o, b, p] = text || 'AOBP';
      const angle = y ? 360 * x / y : x;
      const degrees = (n: number) => `${Number(n.toFixed(2)) === n ? n : `≈${Number(n.toFixed(2))}`}°`;
      const start = -90 - angle / 2;
      const r = 110;
      const point = (d: number, radius = r) => [200 + radius * Math.cos(d * Math.PI / 180), 150 + radius * Math.sin(d * Math.PI / 180)];
      const result = step || items.length;
      const split = Math.max(720, time(1));
      const arc = split + 500;
      const centre = Math.max(arc + 600, time(result - 1));
      const answer = Math.max(centre + 650, time(result));
      add('circle', [200, 150, r], 'chalk', 0, 950);
      add('dot', [200, 150], 'chalk', 300, 200);
      label(o, 215, 164, 'chalk', 420);
      if (y) {
        for (let i = 0; i < y; i++) add('line', [200, 150, ...point(start + 360 * i / y)], ink === 'sky' ? 'lilac' : 'sky', split, 480);
        label(`${x}/${y}`, 200, 19, ink, arc + 550);
      }
      add('wedge', [200, 150, r, start, angle], ink, arc, 900);
      add('arc', [200, 150, r, start, angle], ink, arc, 900);
      for (const [letter, d] of [[a, start], [b, start + angle]] as const) {
        add('line', [200, 150, ...point(d)], ink, centre);
        add('dot', point(d), ink, arc, 200);
        const [lx, ly] = point(d, r + 17);
        label(letter, lx, ly, 'chalk', arc);
      }
      add('arc', [200, 150, 33, start, angle], ink, centre + 200);
      label(degrees(angle), 200, 88, ink, shape === 'inscribed' ? centre + 550 : answer);
      if (shape === 'inscribed') {
        const fromP = Math.min(answer, centre + 1100);
        for (const d of [start, start + angle]) add('line', [200, 260, ...point(d)], 'mint', fromP);
        add('dot', [200, 260], 'mint', fromP, 200);
        label(p, 200, 279, 'mint', fromP);
        add('arc', [200, 260, 26, -90 - angle / 4, angle / 2], 'mint', fromP + 250);
        label(degrees(angle / 2), 200, 210, 'mint', Math.max(answer, fromP + 650));
      }
    } else {
      const next = items.find((item) => (item.at ?? 0) > at)?.at ?? durationMs - 650;
      add(shape, coords, ink, at, shape === 'move' ? Math.max(1, next - at) : Math.min(800, Math.max(150, next - at)));
    }
  }
  return highlightMarks(marks, anchors, words).concat(arrowheads);
}
