import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { EMBEDDING_COLUMN, embedQuestion } from './embeddingService';

export interface RetrievedChunk {
  id: number;
  source: string;
  source_id: string;
  chunk_index: number;
  chunk_content: string;
  /** Cosine similarity to the question. 0 if only keyword search found it. */
  similarity: number;
  /** Which search(es) surfaced this chunk - useful for debugging retrieval. */
  matchedBy: ('vector' | 'keyword')[];
}

/** How many chunks end up in the prompt. */
export const TOP_K = 5;

/**
 * Cosine similarity below which we treat the question as unanswerable.
 * Vector search ALWAYS returns its nearest neighbours - even for "what is the
 * capital of France?" it will happily hand back the five least-unrelated boot
 * chunks. This cutoff is what turns "nearest" into "actually relevant".
 */
export const MIN_SIMILARITY = 0.6;

/** How many candidates each search contributes before fusion. */
const CANDIDATE_POOL = 20;

/**
 * Reciprocal Rank Fusion constant. Scores from the two searches are on
 * incompatible scales (cosine similarity ~0.5-0.9 vs ts_rank ~0.0-1.0, with
 * different distributions), so normalizing them against each other is
 * guesswork. RRF sidesteps that entirely by ignoring the scores and using only
 * each chunk's POSITION in its list: 1 / (K + rank).
 *
 * K=60 is the value from the original RRF paper. A larger K flattens the
 * contribution of top ranks, making the two lists more equal; a smaller K lets
 * a #1 result dominate.
 */
const RRF_K = 60;

interface ScoredRow {
  id: number;
  source: string;
  source_id: string;
  chunk_index: number;
  chunk_content: string;
  similarity?: number;
}

/** Nearest neighbours by cosine distance in the embedding space. */
const vectorSearch = async (
  questionEmbedding: number[]
): Promise<ScoredRow[]> => {
  const vectorLiteral = `[${questionEmbedding.join(',')}]`;

  // Ordering by the raw `<=>` operator is what lets Postgres use the ivfflat
  // cosine index created in the first migration.
  return sequelize.query<ScoredRow>(
    `SELECT id, source, source_id, chunk_index, chunk_content,
            1 - (${EMBEDDING_COLUMN} <=> :vector::vector) AS similarity
       FROM knowledge_base
      WHERE ${EMBEDDING_COLUMN} IS NOT NULL
      ORDER BY ${EMBEDDING_COLUMN} <=> :vector::vector
      LIMIT :limit`,
    {
      type: QueryTypes.SELECT,
      replacements: { vector: vectorLiteral, limit: CANDIDATE_POOL },
    }
  );
};

/**
 * Literal term matching via Postgres full-text search.
 *
 * This is what vector search is bad at: an exact phrase like "thermal coating"
 * that appears as a passing mention inside a chunk about five other things.
 * The chunk's embedding averages that mention away, but tsvector finds it.
 *
 * `websearch_to_tsquery` accepts natural phrasing (and quoted "phrases"), and
 * returns an empty query for pure stopwords rather than erroring.
 */
const runKeywordQuery = async (
  question: string,
  mode: 'strict' | 'relaxed'
): Promise<ScoredRow[]> => {
  // 'strict' keeps websearch_to_tsquery's default AND between terms.
  // 'relaxed' rewrites those ANDs into ORs, so a chunk matching SOME of the
  // question's terms still surfaces. NULLIF guards the case where the question
  // is all stopwords and the tsquery comes back empty.
  const queryExpression =
    mode === 'strict'
      ? `websearch_to_tsquery('english', :question)`
      : `to_tsquery('english', NULLIF(replace(websearch_to_tsquery('english', :question)::text, ' & ', ' | '), ''))`;

  return sequelize.query<ScoredRow>(
    `SELECT id, source, source_id, chunk_index, chunk_content
       FROM knowledge_base,
            ${queryExpression} AS query
      WHERE to_tsvector('english', chunk_content) @@ query
      ORDER BY ts_rank_cd(to_tsvector('english', chunk_content), query) DESC
      LIMIT :limit`,
    {
      type: QueryTypes.SELECT,
      replacements: { question, limit: CANDIDATE_POOL },
    }
  );
};

/**
 * Strict first, relaxed only if strict found nothing.
 *
 * A natural-language question ("what are the engineers worried about regarding
 * thermal coatings?") stems to 'engin' & 'worri' & 'regard' & 'thermal' &
 * 'coat' - five terms that never co-occur in one chunk, so AND returns zero
 * rows and keyword search contributes nothing. Falling back to OR restores
 * recall, while trying AND first keeps the precision of an exact phrase match
 * when the question happens to contain one.
 */
const keywordSearch = async (question: string): Promise<ScoredRow[]> => {
  const strict = await runKeywordQuery(question, 'strict');
  if (strict.length > 0) return strict;

  return runKeywordQuery(question, 'relaxed');
};

export const retrieveRelevantChunks = async (
  question: string,
  { limit = TOP_K, minSimilarity = MIN_SIMILARITY } = {}
): Promise<{ chunks: RetrievedChunk[]; bestSimilarity: number }> => {
  const questionEmbedding = await embedQuestion(question);

  const [vectorRows, keywordRows] = await Promise.all([
    vectorSearch(questionEmbedding),
    keywordSearch(question),
  ]);

  // Fuse: every chunk accumulates 1/(K + rank) from each list it appears in.
  // A chunk ranked well by BOTH searches beats one that only one search liked.
  const fused = new Map<
    number,
    { row: ScoredRow; score: number; matchedBy: ('vector' | 'keyword')[] }
  >();

  const addRows = (rows: ScoredRow[], label: 'vector' | 'keyword') => {
    rows.forEach((row, index) => {
      const rank = index + 1;
      const existing = fused.get(row.id);

      if (existing) {
        existing.score += 1 / (RRF_K + rank);
        existing.matchedBy.push(label);
        // Keep the cosine similarity wherever it came from.
        if (row.similarity !== undefined) {
          existing.row.similarity = row.similarity;
        }
      } else {
        fused.set(row.id, {
          row,
          score: 1 / (RRF_K + rank),
          matchedBy: [label],
        });
      }
    });
  };

  addRows(vectorRows, 'vector');
  addRows(keywordRows, 'keyword');

  // The refusal gate stays on pure cosine similarity, NOT on the fused score.
  // Keyword search can match a stray word in an otherwise unrelated question,
  // and we do not want that to talk us into answering something out of scope.
  const bestSimilarity =
    vectorRows.length > 0 ? Number(vectorRows[0].similarity ?? 0) : 0;

  if (bestSimilarity < minSimilarity) {
    return { chunks: [], bestSimilarity };
  }

  const chunks = [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ row, matchedBy }) => ({
      id: row.id,
      source: row.source,
      source_id: row.source_id,
      chunk_index: row.chunk_index,
      chunk_content: row.chunk_content,
      similarity: Number(row.similarity ?? 0),
      matchedBy,
    }));

  return { chunks, bestSimilarity };
};
