export function splitSamSpeech(text) {
  const chunks = [];
  let rest = text.trim();
  while (rest) {
    const limit = chunks.length ? 600 : 160;
    const ends = [...rest.slice(0, limit).matchAll(/[.!?।॥](?=\s)/g)];
    let end = ends.length ? (chunks.length ? ends[ends.length - 1].index : ends[0].index) + 1 : Math.min(limit, rest.length);
    if (!ends.length && rest.length > limit) {
      const space = rest.lastIndexOf(' ', limit);
      if (space > 0) end = space;
    }
    chunks.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return chunks;
}
