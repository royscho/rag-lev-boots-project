import dotenv from 'dotenv';

dotenv.config();

/**
 * We commit to 768 dimensions for the whole project, so questions and chunks
 * always land in the same vector space. Switching this later means re-embedding
 * everything, which is why it lives in one place.
 */
export const EMBEDDING_DIMENSIONS = 768;
export const EMBEDDING_COLUMN = 'embeddings_768' as const;
export const EMBEDDING_MODEL = 'gemini-embedding-001';

const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${EMBEDDING_MODEL}:batchEmbedContents`;

/**
 * Gemini asks you to declare what the embedding is for. Stored documents and
 * incoming questions get different task types, which nudges the model to place
 * a question near the passages that answer it rather than near other questions.
 */
export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

const MAX_TEXTS_PER_REQUEST = 20;
const MAX_ATTEMPTS = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Gemini only returns unit-length vectors at its full 3072 dimensions; a
 * truncated 768-dim vector comes back shorter than unit length. Cosine
 * similarity ignores magnitude so this is not strictly required, but
 * normalizing keeps the vectors well behaved if we ever switch the search to
 * dot product or L2 distance.
 */
const normalize = (vector: number[]): number[] => {
  const magnitude = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  return magnitude === 0 ? vector : vector.map((v) => v / magnitude);
};

const embedBatch = async (
  texts: string[],
  taskType: EmbeddingTaskType
): Promise<number[][]> => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY environment variable is required');
  }

  const body = {
    requests: texts.map((text) => ({
      model: `models/${EMBEDDING_MODEL}`,
      content: { parts: [{ text }] },
      taskType,
      outputDimensionality: EMBEDDING_DIMENSIONS,
    })),
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (response.ok) {
      const data = (await response.json()) as {
        embeddings?: { values: number[] }[];
      };
      const embeddings = data.embeddings ?? [];

      if (embeddings.length !== texts.length) {
        throw new Error(
          `Gemini returned ${embeddings.length} embeddings for ${texts.length} texts`
        );
      }

      return embeddings.map((e) => normalize(e.values));
    }

    const detail = await response.text();
    const retryable = response.status === 429 || response.status >= 500;

    if (!retryable || attempt === MAX_ATTEMPTS) {
      throw new Error(
        `Gemini embedding request failed (${response.status}): ${detail.slice(0, 300)}`
      );
    }

    // Free-tier rate limits are the main thing we hit here, so back off
    // exponentially rather than hammering the API.
    const waitMs = 2000 * 2 ** (attempt - 1);
    console.warn(
      `  embedding request got ${response.status}, retrying in ${waitMs}ms (attempt ${attempt}/${MAX_ATTEMPTS})`
    );
    await sleep(waitMs);
  }

  throw new Error('Unreachable: embedding retry loop exited');
};

/**
 * Embeds any number of texts, in request-sized batches, preserving input order.
 */
export const embedTexts = async (
  texts: string[],
  taskType: EmbeddingTaskType
): Promise<number[][]> => {
  const results: number[][] = [];

  for (let i = 0; i < texts.length; i += MAX_TEXTS_PER_REQUEST) {
    const batch = texts.slice(i, i + MAX_TEXTS_PER_REQUEST);
    results.push(...(await embedBatch(batch, taskType)));
    console.log(
      `  embedded ${Math.min(i + batch.length, texts.length)}/${texts.length} chunks`
    );
  }

  return results;
};

export const embedQuestion = async (question: string): Promise<number[]> => {
  const [embedding] = await embedTexts([question], 'RETRIEVAL_QUERY');
  return embedding;
};
