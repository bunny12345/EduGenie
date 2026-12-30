import type { VisualScene, VisualStoryboard } from './visual-storyboard';

const LIMIT = 14_000;
const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? []);

function describe(scene: VisualScene, index: number) {
  const items = (scene.items ?? []).map((item) => [item.title, item.text, item.math].filter(Boolean).join(': ')).filter(Boolean);
  const labels = (scene.drawing ?? []).map((command) => command.text).filter(Boolean);
  return [
    `Scene ${index + 1}: ${scene.heading}`,
    `Narration: ${scene.narration}`,
    items.length ? `On screen: ${items.join(' | ')}` : '',
    labels.length ? `Diagram labels: ${labels.join(', ')}` : '',
    scene.answer ? `Quiz answer: ${scene.answer}` : '',
  ].filter(Boolean).join('\n');
}

/** What Sam reads about an open video: the paused scene first, then its neighbours and the scenes matching the question. */
export function visualSamContext(storyboard: VisualStoryboard, sceneIndex: unknown, timeMs: unknown, question: string) {
  const scenes = storyboard.scenes;
  const current = Math.max(0, Math.min(scenes.length - 1, Math.floor(Number(sceneIndex) || 0)));
  const scene = scenes[current];
  const heard = (scene.words ?? []).filter(([, start]) => start <= (Number(timeMs) || 0)).slice(-30).map(([word]) => word).join(' ');
  const asked = words(question);
  const score = (index: number) => [...words(`${scenes[index].heading} ${scenes[index].narration}`)].filter((word) => asked.has(word)).length;
  const near = [current, current - 1, current - 2, current + 1, current - 3].filter((index) => index >= 0 && index < scenes.length);
  const others = scenes.map((_, index) => index).filter((index) => !near.includes(index))
    .map((index) => ({ index, score: score(index) })).sort((a, b) => b.score - a.score).map(({ index }) => index);
  const blocks = new Map<number, string>();
  let size = 0;
  for (const index of [...near, ...others]) {
    const block = describe(scenes[index], index);
    if (size && size + block.length > LIMIT) continue;
    blocks.set(index, block);
    size += block.length;
  }
  const text = [
    `Video outline: ${scenes.map((item) => item.heading).join('; ').slice(0, 2000)}`,
    ...[...blocks].sort(([a], [b]) => a - b).map(([, block]) => block),
    `THE STUDENT PAUSED AT Scene ${current + 1}: ${scene.heading}.`,
    heard ? `Last words heard before pausing: "${heard}"` : '',
  ].filter(Boolean).join('\n\n');
  return { heading: scene.heading, narration: scene.narration, text };
}
