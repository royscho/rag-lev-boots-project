/**
 * Splits a long document into word-bounded chunks for embedding.
 *
 * Why chunk at all? An embedding is a single fixed-size vector, so the longer
 * the text behind it, the more its meaning gets averaged away. Small chunks
 * keep each vector about one idea, which is what makes similarity search useful.
 *
 * `overlapWords` repeats the tail of each chunk at the head of the next one, so
 * a sentence that straddles a boundary still appears whole somewhere.
 */
export interface ChunkOptions {
  wordsPerChunk?: number;
  overlapWords?: number;
}

export const chunkText = (
  text: string,
  { wordsPerChunk = 400, overlapWords = 40 }: ChunkOptions = {}
): string[] => {
  if (overlapWords >= wordsPerChunk) {
    throw new Error('overlapWords must be smaller than wordsPerChunk');
  }

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const chunks: string[] = [];
  const step = wordsPerChunk - overlapWords;

  for (let start = 0; start < words.length; start += step) {
    const chunk = words.slice(start, start + wordsPerChunk).join(' ');
    chunks.push(chunk);

    // The last window already reached the end - stop before emitting a
    // near-duplicate tail chunk.
    if (start + wordsPerChunk >= words.length) break;
  }

  return chunks;
};

/**
 * PDF extraction leaves hard line breaks mid-sentence and stray multiple
 * spaces. Chunking splits on whitespace anyway, but clean text makes the
 * chunks readable when we later paste them into an LLM prompt.
 */
export const normalizeWhitespace = (raw: string): string =>
  raw
    .replace(/\r\n/g, '\n')
    .replace(/-\n(\p{Ll})/gu, '$1') // re-join words hyphenated across lines
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
