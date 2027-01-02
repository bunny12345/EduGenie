import { questionStems } from '../chat/mastery-question-bank';

type Concept = { title: string; teach?: string; points?: string[]; example?: string };
type Scene = { type: string; heading?: string; narration?: string; items?: Array<{ title?: string; text?: string; math?: string }> };

const TEACHING = new Set(['concept', 'sequence', 'steps', 'graph', 'example']);

// Headings and concept titles name the idea, so they count double against the surrounding detail.
function weighted(primary: string, detail: string) {
  const stems = new Map<string, number>();
  for (const stem of questionStems(detail)) stems.set(stem, 1);
  for (const stem of questionStems(primary)) stems.set(stem, 2);
  return stems;
}

/**
 * Finds the video scene that teaches each Mastery Path concept, without a model: teaching scenes
 * are split, in order, into runs that best match the concepts in order (word overlap weighted by
 * rarity), and each concept is placed on the closest-matching scene of its run. A concept the video
 * never reaches falls back to its closest scene anywhere, or the recap. -1 means no scene fits.
 */
export function conceptScenes(concepts: Concept[], scenes: Scene[]): number[] {
  const teaching = scenes.map((scene, index) => ({ scene, index })).filter(({ scene }) => TEACHING.has(scene.type));
  if (!concepts.length || !teaching.length) return concepts.map(() => -1);
  const sceneStems = teaching.map(({ scene }) => weighted(String(scene.heading || ''),
    [scene.narration, ...(scene.items ?? []).flatMap((item) => [item.title, item.text, item.math])].filter(Boolean).join(' ')));
  const conceptStems = concepts.map((concept) => weighted(concept.title,
    [concept.teach, ...(concept.points ?? []), concept.example].filter(Boolean).join(' ')));
  const documents = [...sceneStems, ...conceptStems];
  const frequency = new Map<string, number>();
  for (const stems of documents) for (const stem of stems.keys()) frequency.set(stem, (frequency.get(stem) ?? 0) + 1);
  const rarity = (stem: string) => Math.log(1 + documents.length / (frequency.get(stem) ?? 1));
  const norm = (stems: Map<string, number>) => Math.sqrt([...stems].reduce((sum, [stem, weight]) => sum + (weight * rarity(stem)) ** 2, 0)) || 1;
  const sceneNorms = sceneStems.map(norm);
  const conceptNorms = conceptStems.map(norm);
  const score = sceneStems.map((stems, i) => conceptStems.map((other, j) => {
    let dot = 0;
    for (const [stem, weight] of stems) {
      const match = other.get(stem);
      if (match) dot += weight * match * rarity(stem) ** 2;
    }
    return dot / (sceneNorms[i] * conceptNorms[j]);
  }));

  // best[i][j]: highest total when teaching scene i belongs to concept j and earlier scenes to concepts <= j.
  const m = concepts.length;
  const best = score.map(() => new Array<number>(m).fill(0));
  const from = score.map(() => new Array<number>(m).fill(0));
  score.forEach((row, i) => {
    let top = -Infinity;
    let topAt = 0;
    for (let j = 0; j < m; j++) {
      if (i && best[i - 1][j] > top) { top = best[i - 1][j]; topAt = j; }
      best[i][j] = row[j] + (i ? top : 0);
      from[i][j] = topAt;
    }
  });
  const owner = new Array<number>(teaching.length);
  let j = best[teaching.length - 1].indexOf(Math.max(...best[teaching.length - 1]));
  for (let i = teaching.length - 1; i >= 0; i--) {
    owner[i] = j;
    j = from[i][j];
  }

  const recap = scenes.findIndex((scene) => scene.type === 'summary');
  return concepts.map((_, c) => {
    let pick = -1;
    let pickScore = 0;
    teaching.forEach((_, i) => {
      if (owner[i] === c && (pick < 0 || score[i][c] > pickScore)) { pick = i; pickScore = score[i][c]; }
    });
    if (pick >= 0 && pickScore > 0) return teaching[pick].index;
    teaching.forEach((_, i) => { if (score[i][c] > pickScore) { pick = i; pickScore = score[i][c]; } });
    if (pickScore > 0) return teaching[pick].index;
    return recap >= 0 ? recap : teaching[teaching.length - 1].index;
  });
}
