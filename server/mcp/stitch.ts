/**
 * Reassembles a document from the chunks stored in Postgres.
 *
 * The chunker in services/chunking.ts overlaps its 400-word windows by 40 words,
 * so consecutive chunks repeat each other's edges. Slack content skips that
 * chunker and arrives as non-overlapping chunks. So the overlap is detected at
 * each join rather than assumed: collapsing it there is safe, while blindly
 * trimming a fixed number of words would damage the Slack chunks.
 */

// Headroom above the chunker's 40-word overlap. Bounding the search keeps the
// comparison cheap and stops a long verbatim repeat from being treated as overlap.
const MAX_OVERLAP_WORDS = 60;

export const stitchChunks = (chunks: string[]): string => {
  const out: string[] = [];

  for (const chunk of chunks) {
    const words = chunk.split(/\s+/).filter(Boolean);

    // Only the seam is compared: the tail of what we have against the head of
    // the new chunk. Searching longest-first finds the largest real overlap, and
    // a repeated phrase elsewhere in the text is never considered.
    const limit = Math.min(MAX_OVERLAP_WORDS, out.length, words.length);
    let overlap = 0;
    for (let k = limit; k >= 1; k--) {
      const tail = out.slice(-k);
      if (tail.every((word, i) => word === words[i])) {
        overlap = k;
        break;
      }
    }

    out.push(...words.slice(overlap));
  }

  return out.join(' ');
};
