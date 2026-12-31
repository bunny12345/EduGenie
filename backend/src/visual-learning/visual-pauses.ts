import { execFile } from 'child_process';
import { promisify } from 'util';
import { cuePositions, VisualAlignment, VisualScene } from './visual-storyboard';

export const THINK_MS = 3000;
export const BREATH_MS = 800;
const execFileAsync = promisify(execFile);

// "at" is the second in the recorded clip where silence goes in; Infinity means after the last word.
export type VisualCut = { at: number; ms: number };

/**
 * A real teacher waits: after a question so the student can think, before the next step so they can look,
 * and before giving the quiz answer. The voice model has no exact pause control, so silence is cut into its audio.
 */
export function planPauses(scene: VisualScene, spoken: string, alignment: VisualAlignment | null) {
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
    const at = atEnd ? Infinity : Math.max(previous, (before + Math.max(before, starts[position])) / 2);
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

export async function insertSilences(input: string, output: string, cuts: VisualCut[], signal?: AbortSignal) {
  let from = 0;
  const pieces = cuts.map(({ at, ms }) => {
    const piece = `atrim=start=${from}${Number.isFinite(at) ? `:end=${at}` : ''},asetpts=PTS-STARTPTS,apad=pad_dur=${ms / 1000}`;
    from = at;
    return piece;
  });
  if (Number.isFinite(from)) pieces.push(`atrim=start=${from},asetpts=PTS-STARTPTS`);
  const names = pieces.map((_, index) => index);
  const graph = [
    `[0:a]asplit=${pieces.length}${names.map((index) => `[i${index}]`).join('')}`,
    ...pieces.map((piece, index) => `[i${index}]${piece}[o${index}]`),
    `${names.map((index) => `[o${index}]`).join('')}concat=n=${pieces.length}:v=0:a=1[out]`,
  ].join(';');
  await execFileAsync('ffmpeg', ['-v', 'error', '-y', '-i', input, '-filter_complex', graph, '-map', '[out]',
    '-c:a', 'libmp3lame', '-b:a', '128k', output], { signal });
}
