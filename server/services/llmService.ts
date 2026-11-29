import dotenv from 'dotenv';

dotenv.config();

export const GENERATION_MODEL = 'gemini-3.5-flash-lite';

const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GENERATION_MODEL}:generateContent`;

const MAX_ATTEMPTS = 4;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface GenerateContentResponse {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    finishReason?: string;
  }[];
  promptFeedback?: { blockReason?: string };
}

/**
 * Single-turn call to Gemini. `thinkingConfig` is deliberately left unset so the
 * model uses its default minimal thinking, per the project README.
 */
export const generateAnswer = async (
  systemInstruction: string,
  userPrompt: string
): Promise<string> => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY environment variable is required');
  }

  const body = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      // Near-zero temperature: we want the retrieved text restated faithfully,
      // not creative writing.
      temperature: 0.2,
    },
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
      const data = (await response.json()) as GenerateContentResponse;

      if (data.promptFeedback?.blockReason) {
        throw new Error(
          `Gemini blocked the prompt: ${data.promptFeedback.blockReason}`
        );
      }

      const text = data.candidates?.[0]?.content?.parts
        ?.map((part) => part.text ?? '')
        .join('')
        .trim();

      if (!text) {
        throw new Error(
          `Gemini returned no text (finishReason: ${data.candidates?.[0]?.finishReason ?? 'unknown'})`
        );
      }

      return text;
    }

    const detail = await response.text();
    const retryable = response.status === 429 || response.status >= 500;

    if (!retryable || attempt === MAX_ATTEMPTS) {
      throw new Error(
        `Gemini generation failed (${response.status}): ${detail.slice(0, 300)}`
      );
    }

    const waitMs = 2000 * 2 ** (attempt - 1);
    console.warn(
      `  generation got ${response.status}, retrying in ${waitMs}ms (attempt ${attempt}/${MAX_ATTEMPTS})`
    );
    await sleep(waitMs);
  }

  throw new Error('Unreachable: generation retry loop exited');
};
