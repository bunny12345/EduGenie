import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LlmIncompleteResponseError, LlmService } from '../llm/llm.service';
import { compileDrawing, readDrawing } from './visual-drawing';
import { cuePositions, readStoryboard, readStoryboardSection, splitVisualParts, timeScene, visualSections, visualSourceHash, VisualExcerpt, VisualScene } from './visual-storyboard';
import { signVisualMedia, verifyVisualMedia, visualMediaRoot, VisualLearningService } from './visual-learning.service';
import { SupabaseService } from '../supabase.service';
import { CurriculumService } from '../curriculum/curriculum.service';
import { randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { createServer } from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { narrateScene, visualSpokenText } from './visual-narration';
import { visualSamContext } from './visual-sam-context';
import { decodeAudio, insertSilences, planPauses, quietCut } from './visual-pauses';

const filler = ' Take a moment to picture it clearly, and notice how each idea connects to the one before it.';
const scene = (type: string, narration: string, items: Array<Partial<Record<string, string>>>, extra: Record<string, unknown> = {}) => ({
  type, heading: `${type} heading`, narration: narration + filler + filler, points: [], answer: '', reveal: '', source: 'Textbook p. 1',
  drawing: ['concept', 'steps', 'example'].includes(type) ? [{ shape: 'arrow', coords: [40, 150, 360, 150], ink: 'mint', step: 1, text: '' }] : [],
  items: items.map((item) => ({ cue: '', title: '', text: '', math: '', emoji: '', ...item })), ...extra,
});
const card = (cue: string) => ({ cue, title: 'Use', text: 'Explained', emoji: '🚀' });

function storyboard() {
  return {
    title: 'Arithmetic Sequences', subtitle: 'Patterns that grow by the same amount',
    scenes: [
      scene('title', 'Why do some patterns grow by the same amount every time?', [{ cue: 'grow by the same amount', text: 'Same gap' }]),
      scene('concept', 'A sequence is a list of numbers in order.', [{ cue: 'list of numbers in order', text: 'Ordered list' }]),
      scene('sequence', 'Look at 3, then 7, then 11, then 15.', [{ cue: 'Look at 3', text: '3' }, { cue: 'then 7', text: '7' }, { cue: 'then 11', text: '11' }, { cue: 'then 15', text: '15' }]),
      scene('steps', 'The common difference d is the gap. Each term adds d.', [{ cue: 'common difference d', math: 'd = x_2 - x_1' }, { cue: 'Each term adds d', math: 'x_{n+1} = x_n + d' }]),
      scene('concept', 'The gap never changes in an arithmetic sequence.', [{ cue: 'gap never changes', text: 'Constant' }]),
      scene('example', 'Find the 10th term of 3, 7, 11. First the gap is 4. Then 3 plus 9 times 4. So the answer is 39.', [
        { cue: 'Find the 10th term', title: 'Problem', text: '3, 7, 11, ...' }, { cue: 'First the gap is 4', math: 'd = 4' },
        { cue: 'So the answer is 39', title: 'Answer', math: 'x_{10} = 39' }]),
      scene('quiz', 'What is the gap in 5, 8, 11? Pause and think. The answer is B, 3.', [
        { cue: 'What is the gap', text: '2' }, { cue: 'in 5', text: '3' }, { cue: '8', text: '4' }, { cue: '11', text: '5' }], { answer: 'b', reveal: 'The answer is B' }),
      scene('summary', 'Remember the gap, the rule and the position.', [{ cue: 'Remember the gap', text: 'Gap' }, { cue: 'the rule', text: 'Rule' }, { cue: 'the position', text: 'Position' }]),
      scene('realworld', 'Savings plans, seat rows and taxi fares all grow by a fixed step.', [card('Savings plans'), card('seat rows'), card('taxi fares')], { source: 'Beyond the textbook' }),
      scene('gain', 'You gain pattern spotting and planning skills.', [card('pattern spotting'), card('planning skills')], { source: 'Beyond the textbook' }),
    ],
  };
}

test('accepts a storyboard that ends with real-world uses and what the student gains', () => {
  const result = readStoryboard(storyboard());
  assert.equal(result.scenes.length, 10);
  assert.equal(result.scenes.at(-2)!.type, 'realworld');
  assert.equal(result.scenes.at(-1)!.type, 'gain');
  assert.equal(result.scenes[6].answer, 'B');
});

test('rejects storyboards without the required ending, quiz or matching cues', () => {
  const noEnding = storyboard();
  noEnding.scenes.splice(8, 1);
  noEnding.scenes.splice(3, 0, storyboard().scenes[3]);
  assert.throws(() => readStoryboard(noEnding), /second-last scene must be "realworld"/);

  const swapped = storyboard();
  [swapped.scenes[8], swapped.scenes[9]] = [swapped.scenes[9], swapped.scenes[8]];
  assert.throws(() => readStoryboard(swapped), /realworld/);

  const badCue = storyboard();
  badCue.scenes[2].items[0].cue = 'words that are not spoken';
  badCue.scenes[2].items[1].cue = 'more words never spoken';
  assert.throws(() => readStoryboard(badCue), /exact phrase/);

  const latex = storyboard();
  latex.scenes[3].narration = latex.scenes[3].narration.replace('Each term adds d', 'x_{n+1} = x_n + d');
  assert.throws(() => readStoryboard(latex), /plain spoken words/);

  const noQuizAnswer = storyboard();
  noQuizAnswer.scenes[6].answer = 'E';
  assert.throws(() => readStoryboard(noQuizAnswer), /A, B, C or D/);
});

test('finds cues in order, ignoring case and punctuation', () => {
  assert.deepEqual(cuePositions('First, 3. Then 7! Then 11.', ['first 3', 'then 7', 'Then 11']), [0, 10, 18]);
  assert.deepEqual(cuePositions('a b', ['b', 'a']), [2, null]);
});

test('times cues, the quiz reveal and caption words from ElevenLabs character alignment', () => {
  const spoken = 'Pick one. The answer is B.';
  const characters = [...spoken];
  const starts = characters.map((_, index) => index * 0.1);
  const timed = timeScene({ ...(storyboard().scenes[6] as unknown as VisualScene), items: [
    { cue: 'Pick one', title: '', text: 'A', math: '', emoji: '' }], reveal: 'The answer is B' }, spoken,
  { characters, character_start_times_seconds: starts, character_end_times_seconds: starts.map((s) => s + 0.1) }, 0);
  assert.equal(timed.items[0].at, 0);
  assert.equal(timed.revealAt, 1000);
  assert.deepEqual(timed.words[3], ['answer', 1400, 2000]);
  assert.equal(timed.durationMs, 3200);
});

test('places a paraphrased cue between its matched neighbours', () => {
  const spoken = 'alpha beta gamma delta';
  const timed = timeScene({ ...(storyboard().scenes[1] as unknown as VisualScene), items: [
    { cue: 'alpha', title: '', text: 'a', math: '', emoji: '' }, { cue: 'not spoken', title: '', text: 'b', math: '', emoji: '' },
    { cue: 'delta', title: '', text: 'c', math: '', emoji: '' }] }, spoken, null, 2200);
  assert.deepEqual(timed.items.map((item) => item.at), [0, 900, 1700]);
});

test('adds thinking time after questions and breaths before new steps, moving the timings with the audio', async () => {
  const spoken = 'Look at the ramp. Why is it steeper? Now compare the heights.';
  const characters = [...spoken];
  const starts = characters.map((_, index) => index * 0.05);
  const alignment = { characters, character_start_times_seconds: starts, character_end_times_seconds: starts.map((s) => s + 0.05) };
  const item = (cue: string) => ({ cue, title: '', text: cue, math: '', emoji: '' });
  const base = { ...(storyboard().scenes[1] as unknown as VisualScene), items: [item('Look at the ramp'), item('compare the heights')] };
  const plan = planPauses(base, spoken, alignment);
  assert.deepEqual(plan.cuts.map((cut) => cut.ms), [3000, 800]);
  assert.equal(plan.pauses.length, 1);
  const [[from, to, question]] = plan.pauses;
  assert.equal(question, 'Why is it steeper?');
  assert.equal(to - from, 3000);
  const timed = timeScene(base, spoken, plan.alignment, 0);
  assert.ok(timed.items[1].at! >= to);
  assert.equal(planPauses(base, spoken, null).cuts.length, 0);

  const answer = [...'Which? Think. So the answer is B.'];
  const times = answer.map((_, index) => index * 0.05);
  const quiz = planPauses({ ...base, type: 'quiz', items: [], reveal: 'the answer is B' }, answer.join(''),
    { characters: answer, character_start_times_seconds: times, character_end_times_seconds: times });
  assert.deepEqual(quiz.pauses.map(([, , text]) => text), ['']);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'academix-pause-test-'));
  try {
    const input = path.join(directory, 'in.mp3');
    const output = path.join(directory, 'out.mp3');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3.1', input]);
    await insertSilences(await decodeAudio(input), output, plan.cuts);
    const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', output]).toString());
    assert.ok(Math.abs(seconds - 6.9) < 0.2, `unexpected duration ${seconds}`);

    // A word reported as starting at 1.45s is really audible from 1.3s, so the pause must go in the gap before it.
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2',
      '-af', "volume=enable='between(t,1,1.3)':volume=0", input]);
    const cut = quietCut(await decodeAudio(input), 1.45);
    assert.ok(cut > 1.05 && cut < 1.28, `pause would cut a word at ${cut}`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('falls back to proportional timing when alignment is unavailable', () => {
  const spoken = 'one two three four';
  const timed = timeScene({ ...(storyboard().scenes[1] as unknown as VisualScene), items: [
    { cue: 'three', title: '', text: 'x', math: '', emoji: '' }] }, spoken, null, 1800);
  assert.equal(timed.durationMs, 1800);
  assert.equal(timed.items[0].at, 800);
  assert.equal(timed.words.length, 4);
});

test('signed media links expire and cannot be reused for another scene', () => {
  process.env.SUPABASE_JWT_SECRET = 'visual-test-secret';
  const id = '11111111-2222-3333-4444-555555555555';
  const exp = Date.now() + 60_000;
  const sig = signVisualMedia(id, 2, exp);
  assert.equal(verifyVisualMedia(id, 2, exp, sig), true);
  assert.equal(verifyVisualMedia(id, 3, exp, sig), false);
  assert.equal(verifyVisualMedia(id, 2, exp, sig, exp + 1), false);
  assert.equal(verifyVisualMedia(id, 2, exp + 1, sig), false);
});

test('one third of the circle produces equal divisions, a timed 120 degree arc and the matching inscribed angle', () => {
  const command = { shape: 'sector', coords: [1, 3], text: 'AOB', ink: 'gold', step: 3 };
  const items = [{ at: 1500 }, { at: 4700 }, { at: 8100 }];
  const marks = compileDrawing(readDrawing([command], 3, 'circle'), items, 12000);
  const divisions = marks.filter((m) => m.shape === 'line' && m.at === 1500);
  assert.equal(divisions.length, 3);
  for (const [i, { coords }] of divisions.entries()) {
    const [cx, cy, x, y] = coords;
    const [, , u, v] = divisions[(i + 1) % divisions.length].coords;
    assert.ok(Math.abs(Math.hypot(x - cx, y - cy) - 110) < 0.001);
    assert.ok(Math.abs(((x - cx) * (u - cx) + (y - cy) * (v - cy)) / (110 * 110) + 0.5) < 0.001);
  }
  assert.deepEqual(marks.find((m) => m.shape === 'arc')?.coords, [200, 150, 110, -150, 120]);
  assert.equal(marks.find((m) => m.text === '120°')?.at, 8100);
  const inscribed = compileDrawing(readDrawing([{ ...command, shape: 'inscribed', text: 'AOBP' }], 3, 'circle'), items, 12000);
  assert.ok(inscribed.some((m) => m.text === '60°' && m.at === 8100));
  assert.ok(inscribed.some((m) => m.shape === 'arc' && m.coords[4] === 60));
  const withLabel = readDrawing([command, { shape: 'label', coords: [300, 240], text: 'Arc AB', ink: 'mint', step: 2 }], 3, 'circle');
  assert.ok(compileDrawing(withLabel, items, 12000).some((m) => m.text === 'Arc AB' && m.at === 4700));
  assert.throws(() => readDrawing([command, command], 3, 'circle'), /at most one/);
});

test('long, comparison and shape-attached labels are drawn instead of failing the generation', () => {
  const base = { ink: 'chalk', step: 1 };
  const drawing = readDrawing([
    { ...base, shape: 'line', coords: [40, 250, 360, 250], text: 'Base 12 m' },
    { ...base, shape: 'label', coords: [200, 290], text: 'Angle of elevation\nwhere 0° < θ < 90°' },
  ], 1, 'trigonometry');
  const labels = compileDrawing(drawing, [{ at: 1000 }], 8000).filter((m) => m.shape === 'label');
  assert.deepEqual(labels.map((m) => m.text), ['Base 12 m', 'Angle of elevation', 'where 0° < θ < 90°']);
  assert.ok(labels[1].coords[1] < labels[2].coords[1] && labels[2].coords[1] <= 286);
  for (const text of ['<b>bold</b>', '\\theta', 'x'.repeat(81)]) {
    assert.throws(() => readDrawing([{ ...base, shape: 'line', coords: [40, 250, 360, 250], text }], 1, 'math'), /plain words/);
  }
});

test('partial arcs near an edge are drawn, and a corrected draft drops an unusable stroke instead of failing', () => {
  const base = { ink: 'chalk', step: 1, text: '' };
  const line = { ...base, shape: 'line', coords: [40, 250, 360, 250] };
  // The full circle leaves the board but the drawn angle marker does not.
  const [marker] = readDrawing([{ ...base, shape: 'arc', coords: [40, 280, 30, 270, 90] }], 1, 'math');
  assert.deepEqual(marker.coords, [40, 280, 30, 270, 90]);
  const offBoard = { ...base, shape: 'arc', coords: [40, 280, 200, 0, 90] };
  assert.throws(() => readDrawing([line, offBoard], 1, 'math'), /arc coordinates/);
  assert.deepEqual(readDrawing([line, offBoard], 1, 'math', true).map((command) => command.shape), ['line']);
  const draft = storyboard();
  draft.scenes[1].drawing.push(offBoard);
  assert.throws(() => readStoryboard(draft), /arc coordinates/);
  assert.equal(readStoryboard(draft, undefined, true).scenes[1].drawing.length, 1);
});

test('a script-style speaker label is never read aloud', () => {
  assert.equal(visualSpokenText('Sam: The pictures build triangles. sam : Look here. Ask Sam about it.'),
    'The pictures build triangles. Look here. Ask Sam about it.');
});

test('highlights the sides, angles and points while the narration names them', () => {
  const shape = (name: string, coords: number[], text = '') => ({ shape: name, coords, text, ink: 'sky', step: 0 });
  const drawing = readDrawing([
    shape('line', [120, 220, 120, 80, 260, 220, 120, 220]),
    shape('label', [99, 153], 'a'), shape('label', [205, 141], 'a√2'),
    shape('label', [105, 236], 'A'), shape('label', [275, 236], 'B'),
  ], 1, 'math');
  const spoken = (text: string) => text.split(' ').map((word, i): [string, number, number] => [word, i * 1000, i * 1000 + 800]);
  const marks = (text: string) => compileDrawing(drawing, [{ at: 0 }], 20000, spoken(text));
  const hi = (list: ReturnType<typeof marks>, text: string) => list.find((mark) => mark.text === text)?.hi;

  // The article "a" is not side a.
  const spokenForm = marks('This is a triangle. The longest side is the square root of 2 times a here');
  assert.equal(hi(spokenForm, 'a')?.length, 1);
  assert.deepEqual(hi(marks('This is a right triangle'), 'a'), undefined);
  assert.deepEqual(hi(marks('Side length root 2 times a is long'), 'a√2'), [[1900, 6700]]);
  const sides = marks('Side a').filter((mark) => mark.flash);
  assert.deepEqual(sides.map((mark) => mark.coords), [[120, 220, 120, 80]]);

  const named = marks('Now look at AB closely');
  assert.ok(hi(named, 'A') && hi(named, 'B'));
  assert.deepEqual(named.filter((mark) => mark.flash).map((mark) => mark.coords), [[120, 220, 260, 220]]);
});

test('science diagrams use the same cues for axes, motion, arrows and labels; invalid or text-only drawings cannot be voiced', () => {
  const command = { shape: 'axes', coords: [55, 246], text: '', step: 0, ink: 'chalk' };
  const label = { ...command, shape: 'label', text: 'Force', coords: [200, 180], step: 1 };
  const path = [90, 210, 330, 210];
  const drawing = readDrawing([command, { ...command, shape: 'arrow', coords: path, step: 1 },
    label, { ...command, shape: 'move', coords: path, step: 2 }], 2, 'physics');
  const marks = compileDrawing(drawing, [{ at: 1500 }, { at: 5000 }], 9000);
  assert.deepEqual(marks.filter((m) => m.shape === 'label').map((m) => m.text), ['x', 'y', 'O', 'Force']);
  assert.equal(marks.find((m) => m.text === 'Force')?.at, 1500);
  assert.equal(marks.find((m) => m.shape === 'move')?.at, 5000);
  const tip = marks.findIndex((m) => m.shape === 'tip' && m.coords[0] === 330);
  assert.ok(tip > marks.findIndex((m) => m.shape === 'move'), 'the vector head stays visible when the moving point reaches it');
  assert.throws(() => readDrawing([label], 2, 'physics'), /draw a figure/);
  assert.throws(() => readDrawing([{ ...command, shape: 'circle', coords: [100, 110, 135] }], 2, 'physics'), /coordinates/);
  assert.throws(() => readDrawing([{ ...command, shape: 'sector', coords: [3, 0] }], 2, 'math'), /fraction/);
  assert.throws(() => readDrawing([{ ...command, shape: 'svg' }], 2, 'math'), /supported/);
  const blank = storyboard();
  blank.scenes[1].drawing = [];
  assert.throws(() => readStoryboard(blank), /actual drawing/);
});

test('processes a long Unit in order, splits incomplete model output, reviews each part and ends once', async () => {
  const chunks = Array.from({ length: 22 }, (_, i) => ({
    page_number: i + 1, chunk_index: 0, chunk_text: `Explanation ${i + 1} ` + 'f'.repeat(5000),
  }));
  const seen: string[] = [];
  let interrupted = false;
  const query: LlmService['query'] = async (messages, options) => {
    assert.ok(Array.isArray(messages));
    const { textbookExcerpts: part, earlierContext } = JSON.parse(messages[1].content) as { textbookExcerpts: VisualExcerpt[]; earlierContext: string };
    if (options?.jsonSchema?.name === 'visual_learning_review') {
      return JSON.stringify({ issues: part[0].id === 2 ? [{ scene: 1, problem: 'Check the sketch' }] : [] });
    }
    if (!interrupted) {
      interrupted = true;
      return '{"title":"truncated","scenes":[{}';
    }
    const start = part[0].id;
    const end = part.at(-1)!.id;
    assert.equal(earlierContext, start === 1 ? '' : `Through ${start - 1}`);
    if (!messages[0].content.includes('REVISION:')) seen.push(...part.map((p) => p.text));
    const { scenes, ...meta } = storyboard();
    const teaching = part.map((p) => ({ ...scenes[p.id === 1 ? 5 : 1], sourceIds: [p.id] }));
    const closing = end === chunks.length ? scenes.slice(-4).map((s) => ({ ...s, sourceIds: [] })) : [];
    return JSON.stringify({
      ...meta, nonTeaching: [], continuity: `Through ${end}`,
      scenes: [...(start === 1 ? [{ ...scenes[0], sourceIds: [] }] : []), ...teaching, ...closing],
    });
  };
  const service = new VisualLearningService(null, { query } as LlmService, null, null);
  const result = await service.writeStoryboard({ title: 'Patterns', subject: 'Maths', class_name: 'Class 10' }, [...chunks].reverse());
  assert.deepEqual(seen, chunks.map((c) => c.chunk_text));
  const { scenes } = result.storyboard;
  assert.equal(scenes.length, 27);
  assert.equal(scenes[22].source, 'Textbook p. 22');
  assert.deepEqual(scenes.slice(-4).map((s) => s.type), ['quiz', 'summary', 'realworld', 'gain']);
  assert.deepEqual(result.issues, [{ scene: 3, problem: 'Check the sketch' }]);
});

test('a single oversized page retains its last illustration and every excerpt needs accounting for', () => {
  const text = 'A step. '.repeat(13000) + 'Final labelled illustration';
  const pieces = visualSections([{ page_number: 7, chunk_index: 1, chunk_text: text }]).flat();
  assert.equal(pieces.map((p) => p.text).join(''), text);
  const part = { first: false, last: false, needExample: false };
  const data = { ...storyboard(), scenes: [{ ...storyboard().scenes[1], sourceIds: [1] }], nonTeaching: [], continuity: 'First step' };
  assert.throws(() => readStoryboardSection(data, part, pieces), /missing excerpt/);
});

test('splits token-limited responses and retries empty responses without losing textbook sections', async () => {
  const chunks = [1, 2].map((page) => ({ page_number: page, chunk_index: 0, chunk_text: `Page ${page} ` + 'x'.repeat(1000) }));
  const requested: number[][] = [];
  let empty = false;
  const query: LlmService['query'] = async (messages, options) => {
    assert.ok(Array.isArray(messages));
    assert.equal(options?.requireCompleteResponse, true);
    const part = JSON.parse(messages[1].content).textbookExcerpts as VisualExcerpt[];
    if (options?.jsonSchema?.name === 'visual_learning_review') return '{"issues":[]}';
    requested.push(part.map((p) => p.id));
    if (part.length === 2) throw new LlmIncompleteResponseError('length');
    if (!empty) {
      empty = true;
      throw new LlmIncompleteResponseError('empty');
    }
    const { scenes, ...meta } = storyboard();
    const id = part[0].id;
    return JSON.stringify({
      ...meta, nonTeaching: [], continuity: `Through ${id}`,
      scenes: [
        ...(id === 1 ? [{ ...scenes[0], sourceIds: [] }, { ...scenes[5], sourceIds: [id] }] : [{ ...scenes[1], sourceIds: [id] }]),
        ...(id === 2 ? scenes.slice(-4).map((s) => ({ ...s, sourceIds: [] })) : []),
      ],
    });
  };
  const service = new VisualLearningService(null, { query } as LlmService, null, null);
  const result = await service.writeStoryboard({ title: 'Patterns', subject: 'Maths', class_name: 'Class 10' }, chunks);
  assert.deepEqual(requested, [[1, 2], [1], [1], [2]]);
  assert.deepEqual(result.storyboard.scenes.filter((s) => s.type === 'example' || s.type === 'concept').map((s) => s.source),
    ['Textbook p. 1', 'Textbook p. 2']);
});

test('retries a short section and a truncated review without discarding the draft', async () => {
  const { scenes, ...meta } = storyboard();
  const generated = {
    ...meta, nonTeaching: [], continuity: 'Covered the section',
    scenes: scenes.map((item) => ({ ...item, sourceIds: ['title', 'quiz', 'summary', 'realworld', 'gain'].includes(item.type) ? [] : [1] })),
  };
  for (const [model, budgets] of [
    ['gpt-6-luna', [32000, 48000, 16000, 32000]],
    ['gpt-4o-mini', [16000, 16000, 16000, 16000]],
  ] as const) {
    const requests: Array<{ name: string | undefined; budget: number | undefined }> = [];
    const stages: string[] = [];
    let draftCalls = 0;
    let reviewCalls = 0;
    const query: LlmService['query'] = async (_messages, options) => {
      requests.push({ name: options?.jsonSchema?.name, budget: options?.maxOutputTokens });
      if (options?.jsonSchema?.name === 'visual_learning_review') {
        if (++reviewCalls === 1) throw new LlmIncompleteResponseError('length');
        return '{"issues":[]}';
      }
      if (++draftCalls === 1) throw new LlmIncompleteResponseError('length');
      return JSON.stringify(generated);
    };
    const service = new VisualLearningService(null, { query, openAiModel: model, ollamaOnly: false } as LlmService, null, null);
    const result = await service.writeStoryboard({ title: 'Patterns', subject: 'Maths', class_name: 'Class 10' },
      [{ page_number: 1, chunk_index: 0, chunk_text: 'A short textbook section.' }], undefined, async (value) => { stages.push(value.stage); });
    assert.equal(result.storyboard.scenes.length, scenes.length);
    assert.deepEqual(requests.map(({ budget }) => budget), budgets);
    assert.deepEqual(requests.map(({ name }) => name), ['visual_learning_storyboard', 'visual_learning_storyboard', 'visual_learning_review', 'visual_learning_review']);
    assert.deepEqual(stages, ['Preparing textbook sections', 'Reviewing textbook sections']);
  }
});

test('a repeatedly truncated review fails explicitly without regenerating or splitting its draft', async () => {
  const { scenes, ...meta } = storyboard();
  let drafts = 0;
  let reviews = 0;
  const query: LlmService['query'] = async (_messages, options) => {
    if (options?.jsonSchema?.name === 'visual_learning_review') {
      reviews++;
      throw new LlmIncompleteResponseError('length');
    }
    drafts++;
    return JSON.stringify({
      ...meta, nonTeaching: [], continuity: '',
      scenes: scenes.map((item) => ({ ...item, sourceIds: ['title', 'quiz', 'summary', 'realworld', 'gain'].includes(item.type) ? [] : [1] })),
    });
  };
  const service = new VisualLearningService(null, { query } as LlmService, null, null);
  await assert.rejects(service.writeStoryboard({ title: 'Patterns', subject: 'Maths', class_name: 'Class 10' },
    [{ page_number: 1, chunk_index: 0, chunk_text: 'A textbook section. '.repeat(100) }]), /AI review exceeded its response limit twice/);
  assert.equal(drafts, 1);
  assert.equal(reviews, 2);
});

test('reports repeated empty or refused responses without saving an incomplete video', async () => {
  for (const [reason, attempts, message] of [
    ['empty', 3, /empty response repeatedly/],
    ['refused', 1, /provider declined/],
  ] as const) {
    let calls = 0;
    const query: LlmService['query'] = async () => { calls++; throw new LlmIncompleteResponseError(reason); };
    const service = new VisualLearningService(null, { query } as LlmService, null, null);
    await assert.rejects(service.writeStoryboard({ title: 'Patterns', subject: 'Maths', class_name: 'Class 10' },
      [{ page_number: 1, chunk_index: 0, chunk_text: 'A synthetic example.' }]), message);
    assert.equal(calls, attempts);
  }
});

test('splits without losing scenes at preferred concept boundaries and rejects hour-long scenes', () => {
  const scenes = [1_000_000, 1_000_000, 1_000_000, 599_999, 1].map((durationMs, index) => ({
    ...storyboard().scenes[1], type: index === 2 ? 'concept' : 'steps', heading: `Concept ${index}`, durationMs,
  })) as VisualScene[];
  const parts = splitVisualParts(scenes, [2]);
  assert.deepEqual(parts.map(({ start, end }) => [start, end]), [[0, 2], [2, 5]]);
  assert.ok(parts.every((part) => part.durationMs < 3_600_000));
  assert.deepEqual(splitVisualParts([{ ...scenes[0], durationMs: 3_599_999 }]).map((part) => part.durationMs), [3_599_999]);
  assert.throws(() => splitVisualParts([{ ...scenes[0], durationMs: 3_600_000 }]), /hour-long/);
  assert.throws(() => splitVisualParts([{ ...scenes[0], durationMs: 0 }]), /invalid/);
});

test('long videos become even parts of about half an hour, cut where a concept starts', () => {
  const minutes = (count: number, concepts: number[]) => Array.from({ length: count }, (_, index) => ({
    ...storyboard().scenes[1], type: concepts.includes(index) ? 'concept' : 'steps', heading: `Minute ${index}`, durationMs: 60_000,
  })) as VisualScene[];
  const ranges = (scenes: VisualScene[]) => splitVisualParts(scenes).map(({ start, end }) => [start, end]);
  assert.deepEqual(ranges(minutes(35, [17])), [[0, 35]]);
  assert.deepEqual(ranges(minutes(58, [27, 50])), [[0, 27], [27, 58]]);
  assert.deepEqual(ranges(minutes(58, [50])), [[0, 29], [29, 58]]);
  assert.deepEqual(ranges(minutes(90, [31, 62])), [[0, 31], [31, 62], [62, 90]]);
});

test('stopping aborts in-flight generation and wins a race against the final save', async () => {
  for (const stage of ['provider', 'save'] as const) {
    const id = randomUUID();
    const lessonId = randomUUID();
    const row: Record<string, unknown> & { status: string; error_message?: string; storyboard: { scenes?: VisualScene[] } | null } =
      { id, lesson_id: lessonId, status: 'generating', updated_at: new Date().toISOString(), storyboard: null };
    let ready!: () => void;
    const waiting = new Promise<void>((resolve) => { ready = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const builder = (changes?: Record<string, unknown>) => {
      const filters: Array<[string, unknown]> = [];
      const query = {
        eq(key: string, value: unknown) { filters.push([key, value]); return query; },
        select() { return query; },
        limit() { return query; },
        then(resolve: (result: unknown) => void, reject: (error: unknown) => void) {
          return (async () => {
            if (changes?.status === 'review' && stage === 'save') { ready(); await released; }
            if (!filters.every(([key, value]) => row[key] === value)) return { data: [], error: null };
            if (changes) Object.assign(row, changes);
            return { data: [{ ...row }], error: null };
          })().then(resolve, reject);
        },
      };
      return query;
    };
    const db = { client: { from: () => ({ select: () => builder(), update: (changes: Record<string, unknown>) => builder(changes) }) } } as unknown as SupabaseService;
    const curriculum = { listOwnerCurriculum: async () => [{ id: lessonId }] } as unknown as CurriculumService;
    const llm = { query: async (_messages: unknown, options: { signal: AbortSignal }) => {
      ready();
      return new Promise<string>((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });

    } } as unknown as LlmService;
    const service = new VisualLearningService(db, llm, null, curriculum);
    if (stage === 'save') {
      const scenes = [{ ...storyboard().scenes[0], durationMs: 1000 }] as VisualScene[];
      service.writeStoryboard = async () => ({ storyboard: { title: 'Unit', subtitle: '', scenes }, issues: [] });
      service.voiceStoryboard = async (board) => ({ ...board, scene_count: 1, part_count: 1, parts: [{ title: 'Unit', start: 0, end: 1, durationMs: 1000 }] });
    }
    const controller = new AbortController();
    (Reflect.get(service, 'jobs') as Map<string, AbortController>).set(id, controller);
    const job: Promise<void> = Reflect.get(service, 'runJob').call(service, id,
      { id: lessonId, title: 'Unit', subject: 'Mathematics', class_name: 'Class 10' },
      [{ page_number: 1, chunk_index: 0, chunk_text: 'A textbook section.' }], controller.signal);
    await waiting;
    await service.stop({} as ReturnType<CurriculumService['ownerTarget']>, id);
    release();
    await job;
    assert.equal(controller.signal.aborted, true);
    assert.equal(row.status, 'failed');
    assert.equal(row.error_message, 'Stopped by owner.');
    assert.notEqual(row.storyboard?.scenes?.length, 1);
  }
});

test('generation retries on its own, then resume reuses saved work after an error only the owner can fix', async () => {
  const mp3 = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '1', '-f', 'mp3', 'pipe:1']);
  let narrations = 0;
  let failNarration = 2;
  const server = createServer((_request, response) => {
    if (++narrations === failNarration) { response.writeHead(400); response.end('quota exceeded'); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ audio_base64: mp3.toString('base64') }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local narration test server did not start.');
  const previous = { key: process.env.ELEVENLABS_API_KEY, base: process.env.ELEVENLABS_BASE_URL };
  process.env.ELEVENLABS_API_KEY = 'test-key';
  process.env.ELEVENLABS_BASE_URL = `http://127.0.0.1:${address.port}`;

  const id = randomUUID();
  const lessonId = randomUUID();
  const unit = { id: lessonId, title: 'Patterns', subject: 'Maths', class_name: 'Class 10' };
  const chunks = [{ page_number: 1, chunk_index: 0, chunk_text: 'A short textbook section.' }];
  const row: Record<string, unknown> = {
    id, lesson_id: lessonId, status: 'generating', updated_at: new Date().toISOString(), storyboard: null,
    source_hash: visualSourceHash(unit, chunks),
  };
  const builder = (changes?: Record<string, unknown>, table?: string) => {
    const filters: Array<[string, unknown]> = [];
    const query = {
      eq(key: string, value: unknown) { filters.push([key, value]); return query; },
      select() { return query; }, limit() { return query; }, order() { return query; }, range() { return query; },
      then(resolve: (result: unknown) => void) {
        if (table === 'lesson_chunks') return resolve({ data: chunks, error: null });
        if (!filters.every(([key, value]) => key === 'lesson_id' || row[key] === value)) return resolve({ data: [], error: null });
        if (changes) Object.assign(row, changes);
        return resolve({ data: [{ ...row }], error: null });
      },
    };
    return query;
  };
  const db = { client: { from: (table: string) => ({
    select: () => builder(undefined, table), update: (changes: Record<string, unknown>) => builder(changes),
  }) } } as unknown as SupabaseService;
  const curriculum = { listOwnerCurriculum: async () => [unit] } as unknown as CurriculumService;
  const { scenes, ...meta } = storyboard();
  let drafts = 0;
  let reviews = 0;
  const llm = { query: async (_messages: unknown, options: { jsonSchema: { name: string } }) => {
    if (options.jsonSchema.name === 'visual_learning_review') {
      if (++reviews === 1) throw new LlmIncompleteResponseError('refused');
      return '{"issues":[]}';
    }
    drafts++;
    return JSON.stringify({
      ...meta, nonTeaching: [], continuity: '',
      scenes: scenes.map((item) => ({ ...item, sourceIds: ['title', 'quiz', 'summary', 'realworld', 'gain'].includes(item.type) ? [] : [1] })),
    });
  } } as unknown as LlmService;
  const service = new VisualLearningService(db, llm, null, curriculum);
  Reflect.set(service, 'retryDelayMs', 0);
  const directory = path.join(visualMediaRoot(), id);
  const target = {} as ReturnType<CurriculumService['ownerTarget']>;
  const finished = async () => {
    const running = Reflect.get(service, 'running') as Set<string>;
    while (running.size) await new Promise((resolve) => setTimeout(resolve, 20));
  };
  try {
    await Reflect.get(service, 'runJob').call(service, id, unit, chunks, new AbortController().signal);
    // The refused review was retried without help; the rejected narration request was not.
    assert.equal(row.status, 'failed');
    assert.match(String(row.error_message), /ElevenLabs narration failed: 400/);
    assert.deepEqual([drafts, reviews, narrations], [1, 2, 2]);

    failNarration = 0;
    assert.equal((await service.resume(target, id)).status, 'generating');
    await finished();
    assert.equal(row.status, 'review');
    // Scene one was kept; only the failed and remaining scenes were narrated again.
    assert.deepEqual([drafts, reviews, narrations], [1, 2, scenes.length + 1]);
    assert.equal((row.storyboard as { scenes: VisualScene[] }).scenes.length, scenes.length);
    assert.equal(fs.existsSync(path.join(directory, 'checkpoint.json')), false);
    await assert.rejects(service.resume(target, id), /no saved progress/);

    row.status = 'failed';
    fs.writeFileSync(path.join(directory, 'checkpoint.json'), '{"voiced":[]}');
    chunks[0].chunk_text = 'Replaced textbook material.';
    await assert.rejects(service.resume(target, id), /material changed/);

    // A failure that never clears is not retried forever.
    let attempts = 0;
    service.writeStoryboard = async () => { attempts++; throw new Error('Provider unavailable.'); };
    row.status = 'generating';
    await Reflect.get(service, 'runJob').call(service, id, unit, chunks, new AbortController().signal);
    assert.equal(attempts, 10);
    assert.equal(row.status, 'failed');
    assert.match(String(row.error_message), /10 failed attempts.*Provider unavailable/);
  } finally {
    if (previous.key === undefined) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.ELEVENLABS_BASE_URL; else process.env.ELEVENLABS_BASE_URL = previous.base;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('legacy clients receive only the first part and cannot complete a Unit after it', async () => {
  const saved: Array<Record<string, unknown>> = [];
  const db = { client: { from: () => ({ upsert: async (value: Record<string, unknown>) => {
    saved.push(value); return { data: [value], error: null };
  } }) } } as unknown as SupabaseService;
  const service = new VisualLearningService(db, null, null, null);
  const id = randomUUID();
  const scenes = [0, 1].map((index) => ({ ...storyboard().scenes[1], audio: `scene-${index}.mp3`, durationMs: 1_800_000 })) as VisualScene[];
  const row = { id, storyboard: { title: 'Unit', subtitle: '', scenes, parts: [
    { title: 'One', start: 0, end: 1, durationMs: 1_800_000 }, { title: 'Two', start: 1, end: 2, durationMs: 1_800_000 },
  ] } };
  const shorter = { id, storyboard: { ...row.storyboard, scenes: scenes.map((scene) => ({ ...scene, durationMs: 1000 })) } };
  assert.equal(Reflect.get(service, 'publicStoryboard').call(service, shorter, false).scenes.length, 2);
  const legacy = Reflect.get(service, 'publicStoryboard').call(service, row, false);
  const updated = Reflect.get(service, 'publicStoryboard').call(service, row, true);
  assert.equal(legacy.scenes.length, 1);
  assert.match(legacy.title, /update the app/i);
  assert.equal(updated.parts.length, 2);
  assert.match(updated.scenes[1].audioUrl, new RegExp(`/media/${id}/1\\?`));
  Reflect.set(service, 'studentUnit', async () => ({ id: 'unit' }));
  Reflect.set(service, 'approvedCards', async () => [{ id, sceneCount: 2 }]);
  Reflect.set(service, 'progressFor', async () => new Map());
  assert.equal((await service.saveProgress('student', 'unit', 0, true)).completed, false);
  assert.equal((await service.saveProgress('student', 'unit', 1, true)).completed, true);
  assert.equal(saved[0].completed_at, null);
});

test('Sam reads the paused scene, and a deleted video removes its media but never a running job', async () => {
  const scenes = ['Right triangles', 'Sine ratio', 'Cosine ratio'].map((heading) => ({
    heading, narration: `Why ${heading} works.`, items: [{ text: `${heading} card`, at: 0 }], words: [['first', 0], ['later', 9000]],
  })) as unknown as VisualScene[];
  const context = visualSamContext({ title: 'Trigonometry', subtitle: '', scenes }, 1, 500, 'why?');
  assert.equal(context.heading, 'Sine ratio');
  assert.match(context.text, /THE STUDENT PAUSED AT Scene 2: Sine ratio/);
  assert.match(context.text, /Sine ratio card/);
  assert.match(context.text, /Last words heard before pausing: "first"/);

  const id = randomUUID();
  const directory = path.join(visualMediaRoot(), id);
  fs.mkdirSync(directory, { recursive: true });
  let deleted = 0;
  const chain = { delete: () => chain, eq: () => chain, select: async () => { deleted++; return { data: [{ id }], error: null }; } };
  const service = new VisualLearningService({ client: { from: () => chain } } as unknown as SupabaseService, null, null, null);
  Reflect.set(service, 'ownerRow', async () => ({ id, status: 'generating', updated_at: new Date().toISOString() }));
  await assert.rejects(service.remove({ syllabus: 'CBSE' } as never, id), /Stop the generation/);
  assert.equal(deleted, 0);
  Reflect.set(service, 'ownerRow', async () => ({ id, status: 'approved' }));
  await service.remove({ syllabus: 'CBSE' } as never, id);
  assert.equal(deleted, 1);
  assert.equal(fs.existsSync(directory), false);
});

test('measures real narrated MP3 duration and aborts in-flight narration', async () => {
  const mp3 = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono',
    '-t', '1.2', '-f', 'mp3', 'pipe:1']);
  let requestStarted!: () => void;
  const started = new Promise<void>((resolve) => { requestStarted = resolve; });
  let hang = false;
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    if (hang) { requestStarted(); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ audio_base64: mp3.toString('base64') }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local narration test server did not start.');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'academix-visual-test-'));
  const previous = { key: process.env.ELEVENLABS_API_KEY, base: process.env.ELEVENLABS_BASE_URL };
  process.env.ELEVENLABS_API_KEY = 'test-key';
  process.env.ELEVENLABS_BASE_URL = `http://127.0.0.1:${address.port}`;
  try {
    const service = new VisualLearningService(null, null, null, null);
    const scenes = [{ ...storyboard().scenes[1] }] as VisualScene[];
    const progress: Array<{ current: number; total: number }> = [];
    const voiced = await service.voiceStoryboard({ title: 'Unit', subtitle: '', scenes }, directory, undefined, async (value) => { progress.push(value); });
    assert.ok(voiced.scenes[0].durationMs! >= 1200);
    assert.equal(voiced.parts[0].durationMs, voiced.scenes[0].durationMs);
    assert.deepEqual(progress.map(({ current, total }) => [current, total]), [[1, 1]]);
    hang = true;
    const controller = new AbortController();
    const pending = narrateScene({ apiKey: 'test-key', voiceId: 'test', modelId: 'test', baseUrl: process.env.ELEVENLABS_BASE_URL },
      'A test explanation.', { signal: controller.signal });
    await started;
    controller.abort(new Error('Stopped by owner.'));
    await assert.rejects(pending, /Stopped by owner/);
    assert.equal(requests, 2);
  } finally {
    if (previous.key === undefined) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.ELEVENLABS_BASE_URL; else process.env.ELEVENLABS_BASE_URL = previous.base;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
