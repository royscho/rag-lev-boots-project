import { chunkText } from './chunking';
import { embedTexts } from './embeddingService';
import {
  countEmbeddedChunks,
  deleteChunksForSource,
  saveChunks,
  type ChunkRow,
} from './knowledgeStore';

/**
 * The common shape every loader produces: one document of plain text plus
 * enough identity to store and re-find it. PDFs, articles and Slack channels
 * all reduce to this, so they can share the chunk -> embed -> store pipeline.
 */
export interface SourceDocument {
  source: string;
  source_id: string;
  text: string;
  /**
   * Pre-built chunks, for loaders that know their content's natural boundaries
   * better than a blind word counter does (Slack splits on conversations).
   * When absent, `text` is chunked with the default 400-word window.
   */
  chunks?: string[];
}

export interface IngestOptions {
  /** Re-embed and replace sources that are already in the table. */
  force?: boolean;
}

export interface IngestResult {
  source_id: string;
  chunksStored: number;
  skipped: boolean;
}

export const ingestDocuments = async (
  documents: SourceDocument[],
  { force = false }: IngestOptions = {}
): Promise<IngestResult[]> => {
  const results: IngestResult[] = [];

  for (const doc of documents) {
    const existing = await countEmbeddedChunks(doc.source_id);

    if (existing > 0 && !force) {
      // Embedding costs API quota, so never pay for the same text twice.
      console.log(
        `- ${doc.source_id}: already has ${existing} chunks, skipping`
      );
      results.push({
        source_id: doc.source_id,
        chunksStored: 0,
        skipped: true,
      });
      continue;
    }

    if (existing > 0) {
      await deleteChunksForSource(doc.source_id);
    }

    const chunks = doc.chunks ?? chunkText(doc.text);
    console.log(
      `- ${doc.source_id}: ${chunks.length} chunks to embed${doc.chunks ? ' (pre-chunked by loader)' : ''}`
    );

    const embeddings = await embedTexts(chunks, 'RETRIEVAL_DOCUMENT');

    const rows: ChunkRow[] = chunks.map((chunk_content, chunk_index) => ({
      source: doc.source,
      source_id: doc.source_id,
      chunk_index,
      chunk_content,
      embedding: embeddings[chunk_index],
    }));

    const chunksStored = await saveChunks(rows);
    console.log(`  stored ${chunksStored} chunks`);

    results.push({ source_id: doc.source_id, chunksStored, skipped: false });
  }

  return results;
};
