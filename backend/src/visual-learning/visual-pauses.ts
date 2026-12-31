import { execFile } from 'child_process';
import * as fs from 'fs';
import { promisify } from 'util';
import { cuePositions, VisualAlignment, VisualScene } from './visual-storyboard';

export const THINK_MS = 3000;
export const BREATH_MS = 800;
const RATE = 44_100;
// Peak level (of 32767) below which the narration is between words.
const QUIET = 600;
const execFileAsync = promisify(execFile);

// "at" is the second in the recorded clip where silence goes in; Infinity means after the last word.
export type VisualCut = { at: number; ms: number };

/**
 * A real teacher waits: after a question so the student can think, before the next step so they can look,
 * and before giving the quiz answer. The voice model has no exact pause control, so silence is cut into its audio.
 */
export function planPauses(scene: VisualScene, spoken: string, alignment: VisualAlignment | null,
  snap: (at: number, min: number) => number = (at) => at) {
  const starts = alignment?.character_start_times_seconds ?? [];
  const ends = alignment?.character_end_times_seconds ?? [];
  if (!spoken || alignment?.characters?.join('') !== spoken || starts.length !== spoken.length || ends.length !== spoken.length) {
    return { alignment, cuts: [] as VisualCut[], pauses: [] as Array<[number, number, string]> };
  }
  const sentences = [...spoken.matchAll(/\S[\s\S]*?(?:[.!?]+["'”’]?(?=\s|$)|$)/g)]
    .map((match) => ({ start: match.index!, text: match[0] }));
  const sentenceStart = (position: number) => sentences.reduce((start, sentence) => (sentence.start <= position ? sentence.start : start), 0);
  const asks = (index: number) => /\?["'”’]?$/.test(sentences[index]?.text ?? '');
  const planned = new Map<number, { ms: number; question?: string }>();
  const add = (position: number, ms: number, question?: string) => {
    if (position <= 0) return;
    const existing = planned.get(position);
    planned.set(position, { ms: Math.max(ms, existing?.ms ?? 0), question: question ?? existing?.question });
  };

  add(spoken.length, BREATH_MS);
  cuePositions(spoken, scene.items.map((item) => item.cue)).slice(1)
    .forEach((position) => { if (position !== null) add(sentenceStart(position), BREATH_MS); });
  if (scene.type === 'quiz') {
    const [reveal] = cuePositions(spoken, [scene.reveal]);
    if (reveal !== null) add(sentenceStart(reveal) || reveal, THINK_MS, '');
  } else {
    sentences.forEach((sentence, index) => {
      // Several questions in a row share one pause, after the last of them.
      if (!asks(index) || asks(index + 1)) return;
      const short = sentence.text.split(/\s+/).length < 4 && index > 0;
      add(sentences[index + 1]?.start ?? spoken.length, THINK_MS, short ? `${sentences[index - 1].text} ${sentence.text}` : sentence.text);
    });
  }

  const cuts: VisualCut[] = [];
  const pauses: Array<[number, number, string]> = [];
  const shiftedStarts = [...starts];
  const shiftedEnds = [...ends];
  let shift = 0;
  let previous = 0;
  for (const [position, { ms, question }] of [...planned].sort(([a], [b]) => a - b)) {
    const before = ends[spoken.slice(0, position).trimEnd().length - 1];
    const atEnd = position >= spoken.length;
    const at = atEnd ? Infinity : snap(Math.max(previous, (before + Math.max(before, starts[position])) / 2), previous);
    const from = Math.round(((atEnd ? before : at) + shift) * 1000);
    if (question !== undefined) pauses.push([from, from + ms, question]);
    cuts.push({ at, ms });
    previous = at;
    shift += ms / 1000;
    for (let index = position; index < spoken.length; index++) {
      shiftedStarts[index] += ms / 1000;
      shiftedEnds[index] += ms / 1000;
    }
  }
  return {
    alignment: { characters: alignment.characters, character_start_times_seconds: shiftedStarts, character_end_times_seconds: shiftedEnds },
    cuts,
    pauses,
  };
}

export async function decodeAudio(file: string, signal?: AbortSignal) {
  const { stdout } = await execFileAsync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'],
    { signal, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  return new Int16Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length));
}

/**
 * The voice service can report a word as starting after it is already audible, and cutting there leaves a blip
 * before the pause. Returns the middle of the longest real quiet gap around "at" (both in seconds).
 */
export function quietCut(pcm: Int16Array, at: number, min = 0) {
  const frame = RATE / 100;
  const last = Math.floor(pcm.length / frame);
  let quietest = { index: -1, peak: Infinity };
  let best = { from: 0, length: 0 };
  let run = 0;
  for (let index = Math.floor(Math.max(min, at - 0.45) * 100); index < Math.min(last, Math.ceil((at + 0.2) * 100)); index++) {
    let peak = 0;
    for (let sample = index * frame; sample < (index + 1) * frame; sample++) peak = Math.max(peak, Math.abs(pcm[sample]));
    if (peak < quietest.peak) quietest = { index, peak };
    run = peak < QUIET ? run + 1 : 0;
    if (run > best.length) best = { from: index - run + 1, length: run };
  }
  if (best.length) return Math.max(min, (best.from + best.length / 2) / 100);
  return quietest.index < 0 ? at : Math.max(min, (quietest.index + 0.5) / 100);
}

export async function insertSilences(pcm: Int16Array, output: string, cuts: VisualCut[], signal?: AbortSignal) {
  const pieces: Int16Array[] = [];
  const fade = RATE / 125;
  let from = 0;
  for (const { at, ms } of [...cuts, { at: Infinity, ms: 0 }]) {
    const to = Math.min(pcm.length, Number.isFinite(at) ? Math.round(at * RATE) : pcm.length);
    const piece = pcm.slice(from, to);
    // Fades stop the joins from clicking.
    for (let sample = 0; sample < Math.min(fade, piece.length); sample++) {
      if (from > 0) piece[sample] *= sample / fade;
      if (to < pcm.length) piece[piece.length - 1 - sample] *= sample / fade;
    }
    pieces.push(piece, new Int16Array(Math.round((ms / 1000) * RATE)));
    from = to;
  }
  const raw = `${output}.pcm`;
  fs.writeFileSync(raw, Buffer.concat(pieces.map((piece) => Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength))));
  try {
    await execFileAsync('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', raw,
      '-c:a', 'libmp3lame', '-b:a', '128k', output], { signal });
  } finally {
    fs.rmSync(raw, { force: true });
  }
}
