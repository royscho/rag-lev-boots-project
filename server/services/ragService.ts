// Make sure you've reviewd the README.md file to understand the task and the RAG flow

import { ingestDocuments } from './ingest';
import { loadArticleDocuments } from './loaders/articleLoader';
import { loadPdfDocuments } from './loaders/pdfLoader';
import { loadSlackDocuments } from './loaders/slackLoader';
import { generateAnswer } from './llmService';
import {
  NO_ANSWER_MESSAGE,
  SYSTEM_INSTRUCTION,
  buildUserPrompt,
} from './prompt';
import { retrieveRelevantChunks } from './retrieval';

export interface LoadOptions {
  /**
   * Source types to re-embed even if already stored, e.g. ['slack'].
   * Everything else keeps the cheap skip-if-present behaviour.
   */
  force?: string[];
}

export const loadAllData = async ({ force = [] }: LoadOptions = {}) => {
  const forced = (source: string) => ({ force: force.includes(source) });

  // Every loader returns the same SourceDocument[] shape, so all three sources
  // share one chunk -> embed -> store pipeline.
  console.log('Loading PDFs...');
  const pdfResults = await ingestDocuments(
    await loadPdfDocuments(),
    forced('pdf')
  );

  console.log('Loading articles...');
  const articleResults = await ingestDocuments(
    await loadArticleDocuments(),
    forced('article')
  );

  console.log('Loading Slack channels...');
  const slackResults = await ingestDocuments(
    await loadSlackDocuments(),
    forced('slack')
  );

  const results = [...pdfResults, ...articleResults, ...slackResults];

  const stored = results.reduce((sum, r) => sum + r.chunksStored, 0);
  const skipped = results.filter((r) => r.skipped).length;
  console.log(
    `Done: ${stored} new chunks stored, ${skipped} source(s) already present.`
  );

  return results;
};

export const ask = async (userQuestion: string): Promise<string> => {
  // 1. Embed the question and find the nearest chunks in the knowledge base.
  const { chunks, bestSimilarity } = await retrieveRelevantChunks(userQuestion);

  console.log(
    `Q: "${userQuestion}" - best cosine ${bestSimilarity.toFixed(3)}, ${chunks.length} chunk(s) retrieved`
  );
  for (const chunk of chunks) {
    console.log(
      `    ${chunk.source_id}#${chunk.chunk_index} [${chunk.matchedBy.join('+')}] cos=${chunk.similarity.toFixed(3)}`
    );
  }

  // 2. Nothing relevant enough? Refuse without spending a generation call.
  //    Vector search always returns SOMETHING, so this guard is what stops the
  //    model being handed irrelevant text and inventing an answer from it.
  if (chunks.length === 0) {
    return NO_ANSWER_MESSAGE;
  }

  // 3. Build a grounded prompt and let the LLM phrase the answer.
  const prompt = buildUserPrompt(userQuestion, chunks);

  return generateAnswer(SYSTEM_INSTRUCTION, prompt);
};
