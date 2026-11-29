import type { RetrievedChunk } from './retrieval';

export const NO_ANSWER_MESSAGE =
  "I don't have information about that in my knowledge base. I can only answer questions about Lev-Boots based on the documents I've been given.";

export const SYSTEM_INSTRUCTION = [
  'You are a knowledgeable assistant answering questions about Lev-Boots, a levitation boot technology.',
  '',
  'Rules you must follow:',
  '1. Answer ONLY using the information in the provided context. Never use outside knowledge.',
  '2. If the context does not contain the answer, reply with exactly: ' +
    NO_ANSWER_MESSAGE,
  '3. Never invent numbers, dates, names, or specifications that are not in the context.',
  '4. Do not mention "the context", "the provided excerpts", or the retrieval process. Answer as if you simply know the material.',
  '5. Be concise and direct - a short paragraph is usually enough.',
].join('\n');

/**
 * The retrieved chunks are labelled with their source so the model can tell
 * independent documents apart instead of reading them as one run-on text.
 */
export const buildUserPrompt = (
  question: string,
  chunks: RetrievedChunk[]
): string => {
  const context = chunks
    .map(
      (chunk, i) =>
        `[Excerpt ${i + 1} - from "${chunk.source_id}"]\n${chunk.chunk_content}`
    )
    .join('\n\n---\n\n');

  return [
    'Context:',
    '"""',
    context,
    '"""',
    '',
    `Question: ${question}`,
    '',
    'Answer using only the context above.',
  ].join('\n');
};
