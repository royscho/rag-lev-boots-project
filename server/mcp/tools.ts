import {
  getSourceChunks,
  listSources,
  type SourceSummary,
} from '../services/knowledgeStore';
import {
  MIN_SIMILARITY,
  TOP_K,
  retrieveRelevantChunks,
} from '../services/retrieval';
import { stitchChunks } from './stitch';

const MAX_LIMIT = 20;
const DEFAULT_MAX_CHARS = 40000;
const MAX_MAX_CHARS = 200000;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

// NaN and +/-Infinity are treated as absent. NaN in particular would slip
// through clamp() unchanged and silently disable the relevance floor.
const finiteOr = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) ? value : fallback;

// The MCP schemas validate shape and type only, so the bounds live here and
// nowhere else. Handlers call these themselves rather than trusting callers.
export const normalizeSearchArgs = (args: {
  query: string;
  limit?: number;
  min_similarity?: number;
}): { query: string; limit: number; minSimilarity: number } => {
  const query = args.query.trim();
  // Fail before retrieval: embedding a blank string costs a Gemini call.
  if (!query) throw new Error('query must not be blank');

  return {
    query,
    limit: clamp(Math.floor(finiteOr(args.limit, TOP_K)), 1, MAX_LIMIT),
    minSimilarity: clamp(finiteOr(args.min_similarity, MIN_SIMILARITY), 0, 1),
  };
};

export const normalizeReadArgs = (args: {
  source_id: string;
  max_chars?: number;
  offset?: number;
}): { sourceId: string; maxChars: number; offset: number } => ({
  sourceId: args.source_id,
  maxChars: clamp(finiteOr(args.max_chars, DEFAULT_MAX_CHARS), 1, MAX_MAX_CHARS),
  offset: Math.max(0, Math.floor(finiteOr(args.offset, 0))),
});

export const ragSearch = async (args: {
  query: string;
  limit?: number;
  min_similarity?: number;
}) => {
  const { query, limit, minSimilarity } = normalizeSearchArgs(args);
  const { chunks, bestSimilarity } = await retrieveRelevantChunks(query, {
    limit,
    minSimilarity,
  });

  return {
    query,
    best_similarity: bestSimilarity,
    chunk_count: chunks.length,
    chunks: chunks.map((chunk) => ({
      source: chunk.source,
      source_id: chunk.source_id,
      chunk_index: chunk.chunk_index,
      chunk_content: chunk.chunk_content,
      similarity: chunk.similarity,
      matched_by: chunk.matchedBy,
    })),
    // A factual note, not the UI's refusal prose: the calling agent reasons
    // over this result and should be told why it is empty, not spoken to.
    ...(chunks.length === 0 && {
      note: `Best similarity ${bestSimilarity.toFixed(3)} fell below the threshold ${minSimilarity}; the question is likely outside the knowledge base.`,
    }),
  };
};

export const readSource = async (args: {
  source_id: string;
  max_chars?: number;
  offset?: number;
}) => {
  const { sourceId, maxChars, offset } = normalizeReadArgs(args);
  const rows = await getSourceChunks(sourceId);

  // An empty string would look like a real, blank document to the agent.
  if (rows.length === 0) {
    throw new Error(
      `Unknown source_id "${sourceId}". Call list_knowledge_sources to see valid source_id values.`
    );
  }

  const text = stitchChunks(rows.map((row) => row.chunk_content));
  const end = offset + maxChars;

  return {
    source: rows[0].source,
    source_id: sourceId,
    chunk_count: rows.length,
    // Full document length, so the agent can page with offset.
    char_count: text.length,
    offset,
    truncated: end < text.length,
    text: text.slice(offset, end),
  };
};

export const listKnowledgeSources = async (args: {
  source?: string;
}): Promise<{
  source_count: number;
  total_chunks: number;
  sources: SourceSummary[];
}> => {
  const sources = await listSources(args.source);

  return {
    source_count: sources.length,
    total_chunks: sources.reduce((sum, s) => sum + s.chunk_count, 0),
    sources,
  };
};
