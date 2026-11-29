import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { EMBEDDING_COLUMN, EMBEDDING_DIMENSIONS } from './embeddingService';

export interface ChunkRow {
  source: string;
  source_id: string;
  chunk_index: number;
  chunk_content: string;
  embedding: number[];
}

/**
 * pgvector wants its input as the literal text '[0.1,0.2,...]', which it then
 * casts to `vector`. Note that `models/KnowledgeBase.ts` declares these columns
 * as ARRAY(REAL), which is NOT the same Postgres type - so writing embeddings
 * through the Sequelize model would fail. We go through raw SQL instead.
 */
const toVectorLiteral = (embedding: number[]): string => {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${EMBEDDING_DIMENSIONS}-dim embedding, got ${embedding.length}`
    );
  }
  return `[${embedding.join(',')}]`;
};

/**
 * How many embedded chunks we already have for a source. Used to skip sources
 * that are already in the table, so re-running the loader costs no API tokens.
 */
export const countEmbeddedChunks = async (
  sourceId: string
): Promise<number> => {
  const [row] = await sequelize.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
       FROM knowledge_base
      WHERE source_id = :sourceId
        AND ${EMBEDDING_COLUMN} IS NOT NULL`,
    { type: QueryTypes.SELECT, replacements: { sourceId } }
  );

  return Number(row?.count ?? 0);
};

export const deleteChunksForSource = async (
  sourceId: string
): Promise<void> => {
  await sequelize.query(
    `DELETE FROM knowledge_base WHERE source_id = :sourceId`,
    { replacements: { sourceId } }
  );
};

/**
 * Inserts all chunks for one source in a single multi-row INSERT.
 */
export const saveChunks = async (rows: ChunkRow[]): Promise<number> => {
  if (rows.length === 0) return 0;

  const values = rows
    .map((_, i) => `(:source${i}, :sourceId${i}, :index${i}, :content${i}, :embedding${i}::vector)`)
    .join(',\n      ');

  const replacements: Record<string, string | number> = {};
  rows.forEach((row, i) => {
    replacements[`source${i}`] = row.source;
    replacements[`sourceId${i}`] = row.source_id;
    replacements[`index${i}`] = row.chunk_index;
    replacements[`content${i}`] = row.chunk_content;
    replacements[`embedding${i}`] = toVectorLiteral(row.embedding);
  });

  await sequelize.query(
    `INSERT INTO knowledge_base
       (source, source_id, chunk_index, chunk_content, ${EMBEDDING_COLUMN})
     VALUES
       ${values}`,
    { replacements }
  );

  return rows.length;
};

export interface SourceSummary {
  source: string;
  source_id: string;
  chunk_count: number;
  char_count: number;
  fully_embedded: boolean;
}

/**
 * One row per ingested document. Serves "what's in the knowledge base?"
 * questions, which chunk-level vector search answers badly. Aggregates are
 * cast to text because pg returns bigint as a string; Number() restores them.
 */
export const listSources = async (
  filter?: string
): Promise<SourceSummary[]> => {
  const rows = await sequelize.query<{
    source: string;
    source_id: string;
    chunk_count: string;
    char_count: string;
    fully_embedded: boolean;
  }>(
    `SELECT source,
            source_id,
            COUNT(*)::text AS chunk_count,
            SUM(LENGTH(chunk_content))::text AS char_count,
            BOOL_AND(${EMBEDDING_COLUMN} IS NOT NULL) AS fully_embedded
       FROM knowledge_base
      ${filter === undefined ? '' : 'WHERE source = :filter'}
      GROUP BY source, source_id
      ORDER BY source, source_id`,
    { type: QueryTypes.SELECT, replacements: { filter: filter ?? null } }
  );

  return rows.map((row) => ({
    ...row,
    chunk_count: Number(row.chunk_count),
    char_count: Number(row.char_count),
  }));
};

/**
 * Every chunk of one document in reading order, so a caller can reassemble
 * the whole text rather than the few chunks a similarity search would return.
 */
export const getSourceChunks = async (
  sourceId: string
): Promise<{ source: string; chunk_content: string }[]> =>
  sequelize.query<{ source: string; chunk_content: string }>(
    `SELECT source, chunk_content
       FROM knowledge_base
      WHERE source_id = :sourceId
      ORDER BY chunk_index ASC`,
    { type: QueryTypes.SELECT, replacements: { sourceId } }
  );
