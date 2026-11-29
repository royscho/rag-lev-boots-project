import type { SourceDocument } from '../ingest';

const BASE_URL = 'https://lev-boots-slack-api.jona-581.workers.dev/';

const CHANNELS = ['lab-notes', 'engineering', 'offtopic'];

/**
 * The API allows roughly 10 requests in quick succession before returning 429,
 * so we pace ourselves rather than relying on retries alone.
 */
const DELAY_BETWEEN_PAGES_MS = 500;
const MAX_ATTEMPTS = 5;
/** Safety valve: the API reports `total`, but never trust a remote loop bound. */
const MAX_PAGES_PER_CHANNEL = 50;

interface SlackMessage {
  id: string;
  channel: string;
  user: string;
  role: string;
  ts: string;
  text: string;
  thread_ts: string;
}

interface SlackPage {
  channel: string;
  page: number;
  limit: number;
  total: number;
  items: SlackMessage[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const fetchPage = async (
  channel: string,
  page: number
): Promise<SlackPage> => {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const response = await fetch(
      `${BASE_URL}?channel=${encodeURIComponent(channel)}&page=${page}`
    );

    if (response.ok) {
      return (await response.json()) as SlackPage;
    }

    if (response.status !== 429 || attempt === MAX_ATTEMPTS) {
      throw new Error(
        `Slack API failed for ${channel} page ${page}: HTTP ${response.status}`
      );
    }

    const waitMs = 1000 * 2 ** (attempt - 1);
    console.log(`  rate limited on ${channel} p${page}, waiting ${waitMs}ms`);
    await sleep(waitMs);
  }

  throw new Error('Unreachable: Slack retry loop exited');
};

/**
 * Walks every page of one channel.
 *
 * Two independent stop conditions, because relying on either alone is fragile:
 * an empty `items` array (the API's real signal - page 9 of an 8-page channel
 * returns `items: []` with HTTP 200, not a 404), and the reported `total`.
 */
const fetchChannel = async (channel: string): Promise<SlackMessage[]> => {
  const seen = new Map<string, SlackMessage>();
  let page = 1;

  while (page <= MAX_PAGES_PER_CHANNEL) {
    const data = await fetchPage(channel, page);

    if (data.items.length === 0) break;

    // Dedupe by message id in case pages overlap.
    for (const message of data.items) seen.set(message.id, message);

    if (data.total && seen.size >= data.total) break;

    page += 1;
    await sleep(DELAY_BETWEEN_PAGES_MS);
  }

  console.log(`  ${channel}: ${seen.size} messages across ${page} page(s)`);

  // Pages are not returned in chronological order, so sort before we build the
  // document - a conversation that jumps around in time reads as nonsense, and
  // chunk boundaries would split unrelated messages together.
  return [...seen.values()].sort((a, b) => a.ts.localeCompare(b.ts));
};

/**
 * Keeping the speaker and their role inline matters: "Alvarez (safety)" tells
 * the LLM why that opinion carries weight, which a bare wall of text would lose.
 */
const formatMessage = (message: SlackMessage): string => {
  const date = message.ts.replace('T', ' ').replace('Z', '');
  return `[${date}] ${message.user} (${message.role}): ${message.text}`;
};

const formatTranscript = (channel: string, messages: SlackMessage[]): string =>
  [`Slack channel #${channel}`, '', ...messages.map(formatMessage)].join('\n');

const countWords = (text: string): number =>
  text.split(/\s+/).filter(Boolean).length;

/** Target chunk size - matches the 400 words used for PDFs and articles. */
const MAX_WORDS_PER_CHUNK = 400;

/**
 * Groups messages into threads via `thread_ts` (a root message's thread_ts is
 * its own id), ordered by when each conversation started.
 */
const groupIntoThreads = (messages: SlackMessage[]): SlackMessage[][] => {
  const threads = new Map<string, SlackMessage[]>();

  for (const message of messages) {
    const existing = threads.get(message.thread_ts);
    if (existing) {
      existing.push(message);
    } else {
      threads.set(message.thread_ts, [message]);
    }
  }

  // Messages arrive sorted by ts, so each thread is already in order and the
  // Map preserves first-seen order - i.e. threads ordered by their first message.
  return [...threads.values()];
};

/**
 * Packs whole threads into ~400-word chunks.
 *
 * A thread is a question and its answers; splitting one at an arbitrary word
 * count can put the answer in a different chunk from the question. So threads
 * are never split - we just stop filling a chunk when the next thread would
 * overflow it. A single thread larger than the budget becomes its own
 * (oversized) chunk rather than being cut in half.
 */
const packThreadsIntoChunks = (threads: SlackMessage[][]): string[] => {
  const chunks: string[] = [];

  let current: string[] = [];
  let currentWords = 0;

  const flush = () => {
    if (current.length === 0) return;
    // NOTE: deliberately no "Slack channel #x" header here. Repeating the
    // channel name in every chunk poisons the embedding - a question like
    // "what are the ENGINEERS worried about?" then matches every chunk of
    // #engineering on the header alone, burying the chunk that holds the real
    // answer. The channel still reaches the LLM via source_id, which the
    // prompt renders as [Excerpt N - from "slack-engineering"].
    chunks.push(current.join('\n\n'));
    current = [];
    currentWords = 0;
  };

  for (const thread of threads) {
    const block = thread.map(formatMessage).join('\n');
    const words = countWords(block);

    if (currentWords > 0 && currentWords + words > MAX_WORDS_PER_CHUNK) {
      flush();
    }

    current.push(block);
    currentWords += words;
  }

  flush();

  return chunks;
};

export const loadSlackDocuments = async (): Promise<SourceDocument[]> => {
  const documents: SourceDocument[] = [];

  for (const channel of CHANNELS) {
    const messages = await fetchChannel(channel);
    const threads = groupIntoThreads(messages);
    const chunks = packThreadsIntoChunks(threads);

    console.log(
      `  ${channel}: ${threads.length} threads packed into ${chunks.length} chunks`
    );

    documents.push({
      source: 'slack',
      source_id: `slack-${channel}`,
      // `text` is kept as the full transcript for debugging; `chunks` is what
      // actually gets embedded.
      text: formatTranscript(channel, messages),
      chunks,
    });
  }

  return documents;
};
