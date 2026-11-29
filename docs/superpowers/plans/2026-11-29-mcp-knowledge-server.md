# MCP Knowledge Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose the lev-boots knowledge base to a local MCP client as three tools — `rag_search`, `read_source`, `list_knowledge_sources` — so an agent can answer non-semantic questions the chunk-level web API cannot.

**Architecture:** A standalone stdio MCP server in the `server` workspace that imports the existing retrieval and knowledge-store modules directly — no HTTP hop, no Express process. Pure logic (chunk stitching, argument normalisation) lives in its own files and is unit-tested; the MCP entry point is a thin wiring layer whose own risk is stdout discipline.

**Tech Stack:** TypeScript, `@modelcontextprotocol/sdk` (stdio transport), zod for tool schemas, `tsx` as the runner, existing Sequelize/pgvector Postgres access, `node:test` + `node:assert/strict` as the test runner (no new dev dependency — tsx is already installed).

**Spec:** `docs/superpowers/specs/2026-11-29-mcp-knowledge-server-design.md`

## Global Constraints

- No tool returns LLM-generated prose. The calling agent is the model.
- No ingestion/write tools. Loading stays `npm run load`.
- No changes to the UI, `ask()`, `prompt.ts`, or the retrieval constants in `retrieval.ts`.
- Reuse `retrieveRelevantChunks` for search — never reimplement retrieval.
- `read_source` and `list_knowledge_sources` must work with no `GEMINI_API_KEY` (pure SQL).
- Defaults copied verbatim from the spec: `limit` default `TOP_K` = 5, capped at 20; `min_similarity` default `MIN_SIMILARITY` = 0.6; `read_source` `max_chars` default 40000; overlap-detection bound 60 words.
- New SQL follows the raw-`sequelize.query` pattern in `server/services/knowledgeStore.ts` — the Sequelize model declares the embedding columns as `ARRAY(REAL)`, which is not the pgvector type.
- Nothing may write to stdout in the MCP process except protocol frames.
- Test command for every task: `node --import tsx --test <file>` run from `server/`.

## Review Focus

Input classes the spec implies that no task's happy path exercises. Each has a test added to the owning task.

1. **A `source_id` that is not in the knowledge base** — `read_source` must return an error naming `list_knowledge_sources`, not an empty string that reads as "the document is blank". (Task 3)
2. **An empty or whitespace-only `query`** — must be rejected before `embedQuestion` spends a Gemini call on it. (Task 3)
3. **Out-of-range `limit` / `offset` / `max_chars`** (0, negative, 999, non-integer) — clamped to the spec's bounds rather than passed through to SQL or the agent. (Task 3)
4. **Chunks that legitimately repeat the previous chunk's wording** — Slack channels contain near-identical boilerplate lines; overlap detection must not swallow real content. Bounded to 60 words and anchored at the exact join. (Task 1)
5. **Postgres unreachable or `GEMINI_API_KEY` missing** — a failing tool call must return an error result, not throw out of the handler and kill the long-lived stdio process for every subsequent call. (Task 4)

---

## File Structure

| File | Responsibility |
|------|----------------|
| `server/mcp/stitch.ts` (create) | Pure chunk reassembly with overlap de-duplication |
| `server/mcp/stitch.test.ts` (create) | Unit tests for the above |
| `server/services/knowledgeStore.ts` (modify) | Add two read queries beside the existing ones |
| `server/services/knowledgeStore.test.ts` (create) | Integration tests against the local KB |
| `server/mcp/tools.ts` (create) | The three tool handlers — plain async functions returning plain objects |
| `server/mcp/tools.test.ts` (create) | Argument normalisation and error-path tests |
| `server/mcp/server.ts` (create) | MCP entry point: stdout discipline, schemas, stdio transport |
| `server/package.json` (modify) | `mcp` script, SDK + zod dependencies |
| `.mcp.json` (create, repo root) | Client registration |
| `README.md` (modify) | How to run and use the MCP server |

---

### Task 1: Chunk stitching

**Files:**
- Create: `server/mcp/stitch.ts`
- Test: `server/mcp/stitch.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `stitchChunks(chunks: string[]): string` — joins chunks in order, collapsing the repeated run of words at each join.

- [ ] **Step 1: Write the failing tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stitchChunks } from './stitch';

test('collapses an overlapping tail at the join', () => {
  const a = 'the boots reverse gravity in a localized field';
  const b = 'in a localized field the coating fails at altitude';
  assert.equal(
    stitchChunks([a, b]),
    'the boots reverse gravity in a localized field the coating fails at altitude'
  );
});

test('leaves non-overlapping chunks untouched', () => {
  assert.equal(stitchChunks(['alpha beta', 'gamma delta']), 'alpha beta gamma delta');
});

test('handles a single chunk and an empty list', () => {
  assert.equal(stitchChunks(['only one']), 'only one');
  assert.equal(stitchChunks([]), '');
});

test('collapses a full 40-word overlap', () => {
  const words = Array.from({ length: 100 }, (_, i) => `w${i}`);
  const first = words.slice(0, 60).join(' ');
  const second = words.slice(20, 100).join(' '); // 40-word overlap
  assert.equal(stitchChunks([first, second]), words.join(' '));
});

test('does not swallow real content that merely repeats earlier wording', () => {
  // The repeated phrase is NOT at the join, so it must survive.
  const a = 'any updates on the coating any updates on the test rig';
  const b = 'lab notes any updates on the coating were posted today';
  assert.equal(stitchChunks([a, b]), `${a} ${b}`);
});

test('ignores a candidate overlap longer than the 60-word bound', () => {
  const words = Array.from({ length: 200 }, (_, i) => `w${i}`);
  const first = words.slice(0, 150).join(' ');
  const second = words.slice(0, 150).join(' '); // 150-word repeat, beyond the bound
  assert.equal(stitchChunks([first, second]), `${first} ${second}`);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd server && node --import tsx --test mcp/stitch.test.ts`
Expected: FAIL — cannot find module `./stitch`.

- [ ] **Step 3: Implement `stitchChunks(chunks: string[]): string` in `server/mcp/stitch.ts`**

Algorithm (the tests do not determine it):

```
split each chunk on /\s+/ into words
accumulate into `out: string[]`
for each subsequent chunk:
  for k from min(60, out.length, chunk.length) down to 1:
    if out.slice(-k) equals chunk.slice(0, k) (word-wise, case-sensitive):
      append chunk.slice(k); break
  else append the whole chunk
join with a single space
```

The longest-first search is what makes the match anchored at the join rather than anywhere in the text.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd server && node --import tsx --test mcp/stitch.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add server/mcp/stitch.ts server/mcp/stitch.test.ts
git commit -m "feat(mcp): add chunk stitching with overlap de-duplication"
```

---

### Task 2: Knowledge-store read queries

**Files:**
- Modify: `server/services/knowledgeStore.ts` (append beside `countEmbeddedChunks`)
- Test: `server/services/knowledgeStore.test.ts`

**Interfaces:**
- Consumes: `sequelize` from `../config/database`, `EMBEDDING_COLUMN` from `./embeddingService`.
- Produces:
  - `listSources(filter?: string): Promise<SourceSummary[]>` where
    `SourceSummary = { source: string; source_id: string; chunk_count: number; char_count: number; fully_embedded: boolean }`, ordered by `source`, then `source_id`.
  - `getSourceChunks(sourceId: string): Promise<{ source: string; chunk_content: string }[]>` ordered by `chunk_index` ascending.

- [ ] **Step 1: Write the failing integration tests**

These run against the local development database, which already has the KB loaded.

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../config/database';
import { listSources, getSourceChunks } from './knowledgeStore';

test.after(() => sequelize.close());

test('listSources returns every ingested source with positive counts', async () => {
  const rows = await listSources();
  assert.ok(rows.length > 0, 'expected a loaded knowledge base');
  for (const row of rows) {
    assert.ok(['pdf', 'article', 'slack'].includes(row.source), row.source);
    assert.ok(row.chunk_count > 0);
    assert.ok(row.char_count > 0);
    assert.equal(typeof row.fully_embedded, 'boolean');
  }
});

test('listSources filters by source type', async () => {
  const rows = await listSources('article');
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.source === 'article'));
});

test('listSources returns an empty list for an unknown source type', async () => {
  assert.deepEqual(await listSources('nope'), []);
});

test('getSourceChunks returns chunks in index order', async () => {
  const [first] = await listSources();
  const chunks = await getSourceChunks(first.source_id);
  assert.equal(chunks.length, first.chunk_count);
  assert.ok(chunks.every((c) => c.source === first.source));
});

test('getSourceChunks returns an empty list for an unknown source_id', async () => {
  assert.deepEqual(await getSourceChunks('does-not-exist'), []);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd server && node --import tsx --test services/knowledgeStore.test.ts`
Expected: FAIL — `listSources` is not exported.

If instead it fails to connect to Postgres, start the database first (see `server/db_setup.md`) — these tests require it.

- [ ] **Step 3: Implement both queries in `server/services/knowledgeStore.ts`**

`listSources` is one grouped query: `GROUP BY source, source_id` selecting `COUNT(*)`, `SUM(LENGTH(chunk_content))`, and `BOOL_AND(<EMBEDDING_COLUMN> IS NOT NULL)`, with an optional `WHERE source = :filter`. Cast the aggregate counts to `::int` / `::bigint`-as-text and coerce with `Number()` in JS — `pg` returns `bigint` aggregates as strings, which is why `countEmbeddedChunks` already casts to text.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd server && node --import tsx --test services/knowledgeStore.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add server/services/knowledgeStore.ts server/services/knowledgeStore.test.ts
git commit -m "feat(mcp): add source listing and chunk-by-source queries"
```

---

### Task 3: Tool handlers

**Files:**
- Create: `server/mcp/tools.ts`
- Test: `server/mcp/tools.test.ts`

**Interfaces:**
- Consumes: `stitchChunks` (Task 1); `listSources`, `getSourceChunks` (Task 2); `retrieveRelevantChunks`, `TOP_K`, `MIN_SIMILARITY` from `../services/retrieval`.
- Produces:
  - `normalizeSearchArgs(args: { query: string; limit?: number; min_similarity?: number }): { query: string; limit: number; minSimilarity: number }` — throws `Error` on a blank query; clamps `limit` to 1..20 (default 5) and `min_similarity` to 0..1 (default 0.6); floors non-integer limits.
  - `normalizeReadArgs(args: { source_id: string; max_chars?: number; offset?: number }): { sourceId: string; maxChars: number; offset: number }` — clamps `max_chars` to 1..200000 (default 40000) and `offset` to >= 0 (default 0).
  - `ragSearch(args)`: `Promise<{ query: string; best_similarity: number; chunk_count: number; chunks: {...}[]; note?: string }>`
  - `readSource(args)`: `Promise<{ source: string; source_id: string; chunk_count: number; char_count: number; offset: number; truncated: boolean; text: string }>`
  - `listKnowledgeSources(args: { source?: string }): Promise<{ source_count: number; total_chunks: number; sources: SourceSummary[] }>`

- [ ] **Step 1: Write the failing tests for argument handling and error paths**

Only the pure normalisers and the `readSource` error path are unit-tested; `ragSearch` against live retrieval is verified in Task 4's manual check, since it costs a Gemini call.

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSearchArgs, normalizeReadArgs, readSource } from './tools';
import sequelize from '../config/database';

test.after(() => sequelize.close());

test('search args default to TOP_K and the similarity floor', () => {
  assert.deepEqual(normalizeSearchArgs({ query: 'thermal coating' }), {
    query: 'thermal coating',
    limit: 5,
    minSimilarity: 0.6,
  });
});

test('search args clamp limit to 1..20 and floor non-integers', () => {
  assert.equal(normalizeSearchArgs({ query: 'q', limit: 999 }).limit, 20);
  assert.equal(normalizeSearchArgs({ query: 'q', limit: 0 }).limit, 1);
  assert.equal(normalizeSearchArgs({ query: 'q', limit: -3 }).limit, 1);
  assert.equal(normalizeSearchArgs({ query: 'q', limit: 3.7 }).limit, 3);
});

test('search args clamp min_similarity to 0..1', () => {
  assert.equal(normalizeSearchArgs({ query: 'q', min_similarity: 5 }).minSimilarity, 1);
  assert.equal(normalizeSearchArgs({ query: 'q', min_similarity: -1 }).minSimilarity, 0);
  assert.equal(normalizeSearchArgs({ query: 'q', min_similarity: 0 }).minSimilarity, 0);
});

test('a blank query is rejected before any embedding call', () => {
  assert.throws(() => normalizeSearchArgs({ query: '   ' }), /query/i);
  assert.throws(() => normalizeSearchArgs({ query: '' }), /query/i);
});

test('read args clamp max_chars and offset', () => {
  assert.deepEqual(normalizeReadArgs({ source_id: 'x' }), {
    sourceId: 'x',
    maxChars: 40000,
    offset: 0,
  });
  assert.equal(normalizeReadArgs({ source_id: 'x', max_chars: 0 }).maxChars, 1);
  assert.equal(normalizeReadArgs({ source_id: 'x', max_chars: 9e9 }).maxChars, 200000);
  assert.equal(normalizeReadArgs({ source_id: 'x', offset: -5 }).offset, 0);
});

test('an unknown source_id errors and names list_knowledge_sources', async () => {
  await assert.rejects(
    () => readSource({ source_id: 'not-a-real-source' }),
    /list_knowledge_sources/
  );
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd server && node --import tsx --test mcp/tools.test.ts`
Expected: FAIL — cannot find module `./tools`.

- [ ] **Step 3: Implement the five functions in `server/mcp/tools.ts`**

- `ragSearch` calls `retrieveRelevantChunks(query, { limit, minSimilarity })` and maps each chunk to `{ source, source_id, chunk_index, chunk_content, similarity, matched_by }`. When `chunks` is empty it sets `note` to a factual line stating the best similarity fell below the threshold and the question is likely outside the knowledge base — **not** `NO_ANSWER_MESSAGE`, which is the UI's refusal prose.
- `readSource` calls `getSourceChunks`, throws when the list is empty (message must contain `list_knowledge_sources`), stitches with `stitchChunks`, then slices `offset`..`offset + maxChars`. `char_count` is the full stitched length; `truncated` is true when the slice did not reach the end.
- `listKnowledgeSources` calls `listSources(args.source)` and adds the two totals.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd server && node --import tsx --test mcp/tools.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add server/mcp/tools.ts server/mcp/tools.test.ts
git commit -m "feat(mcp): add rag_search, read_source and list_knowledge_sources handlers"
```

---

### Task 4: MCP entry point, client registration and docs

**Files:**
- Create: `server/mcp/server.ts`
- Modify: `server/package.json`
- Create: `.mcp.json` (repo root)
- Modify: `README.md`
- Test: `server/mcp/server.test.ts`

**Interfaces:**
- Consumes: the three handlers from Task 3.
- Produces: an executable stdio MCP server; `npm run mcp -w server`.

- [ ] **Step 1: Install the SDK**

```bash
npm info @modelcontextprotocol/sdk@1.32.2 peerDependencies
```

Install `@modelcontextprotocol/sdk@^1.32.2` into the `server` workspace, plus the zod major that command reports (`zod@^4.6.7` at the time of writing):

```bash
npm install -w server @modelcontextprotocol/sdk@^1.32.2 zod@^4.6.7
```

- [ ] **Step 2: Write the failing protocol test**

This spawns the real server and speaks JSON-RPC to it over stdin/stdout. It is the only test that can catch a stray `console.log` corrupting the stream, which is this task's main risk.

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';

const callServer = async (requests: unknown[]): Promise<{ frames: any[]; stderr: string }> => {
  const child = spawn('npx', ['tsx', path.join(import.meta.dirname, 'server.ts')], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));
  const frames = out.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { frames, stderr: err };
};

test('stdout carries only JSON-RPC frames and lists all three tools', async () => {
  const { frames } = await callServer([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ]);

  const names = frames.find((f) => f.id === 2).result.tools.map((t: any) => t.name).sort();
  assert.deepEqual(names, ['list_knowledge_sources', 'rag_search', 'read_source']);
});

test('a failing tool call returns an error result instead of killing the process', async () => {
  const { frames } = await callServer([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_source', arguments: { source_id: 'not-a-real-source' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
  ]);

  const call = frames.find((f) => f.id === 2);
  assert.equal(call.result.isError, true);
  assert.match(JSON.stringify(call.result.content), /list_knowledge_sources/);
  // The server survived the failure and still answers.
  assert.ok(frames.find((f) => f.id === 3));
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cd server && node --import tsx --test mcp/server.test.ts`
Expected: FAIL — `mcp/server.ts` does not exist.

- [ ] **Step 4: Implement `server/mcp/server.ts`**

In this order, because the stdout redirect must be in place before any service module is imported:

1. Redirect logging to stderr as the very first statement — reassign `console.log`/`console.info`/`console.debug` to `console.error`.
2. Load the environment from an **absolute** path: `dotenv.config({ path: path.join(import.meta.dirname, '../.env') })`. This matters because `embeddingService.ts` calls a bare `dotenv.config()`, which resolves `.env` against the process's cwd — and the client launches this server from the repo root, where there is no `.env` (it lives at `server/.env`). `server/.env` holds both `DATABASE_URL` and `GEMINI_API_KEY`, and there is no `.env` at the repo root — so without this, *every* tool fails on a missing database connection, even though `npm run dev` works fine. dotenv does not overwrite variables that are already set, so loading it here first wins.
3. Then import the handlers (a dynamic `await import('./tools')` after the redirect, so the service modules' own top-level code cannot reach stdout).
4. Create an `McpServer` named `lev-boots-knowledge`, version `0.1.0`.
5. Register the three tools with zod input schemas matching the arguments in Task 3, and a one-line description each. The descriptions are what tell a client when to reach for which tool, so state the division of labour: `rag_search` for semantic lookup returning scored chunks; `read_source` for a whole reconstructed document by `source_id`; `list_knowledge_sources` for the catalogue of ingested sources with chunk counts.
6. Each handler wraps its call in try/catch and returns `{ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }`, or on failure `{ isError: true, content: [{ type: 'text', text: <the error message> }] }`. No throw may escape a handler.
7. Connect a `StdioServerTransport`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && node --import tsx --test mcp/server.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 6: Add the npm script and register the client**

Add to `server/package.json` scripts: `"mcp": "tsx mcp/server.ts"`.

Create `.mcp.json` at the repo root:

```json
{
  "mcpServers": {
    "lev-boots-knowledge": {
      "command": "npx",
      "args": ["tsx", "server/mcp/server.ts"]
    }
  }
}
```

- [ ] **Step 7: Verify the whole suite and a real `rag_search` call**

Run: `cd server && node --import tsx --test mcp/*.test.ts services/knowledgeStore.test.ts`
Expected: PASS, all 19 tests.

Then exercise live retrieval once by hand (this is the step that spends a Gemini call and proves the end-to-end path):

```bash
cd server && node --import tsx -e "import('./mcp/tools.ts').then(async (t) => { \
  console.log(await t.listKnowledgeSources({})); \
  console.log(await t.ragSearch({ query: 'what are the engineers worried about regarding thermal coatings?' })); \
  console.log(await t.ragSearch({ query: 'what is the capital of France?' })); \
})"
```

Expected: the catalogue lists every source; the thermal-coating query returns 5 chunks with similarity above 0.6; the France query returns 0 chunks with a `note` and a `best_similarity` below 0.6.

Finally, confirm the server also works when launched the way the client launches it — **from the repo root**, which is the case the absolute `.env` path in step 4 exists for:

```bash
cd /Users/roys/repos/rag-lev-boots-project && printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"rag_search","arguments":{"query":"thermal coating","limit":2}}}' \
  | npx tsx server/mcp/server.ts</dev/stdin
```

Expected: a JSON-RPC result for id 2 containing chunks, with no missing-API-key error.

- [ ] **Step 8: Document it in `README.md`**

Add a short section covering: what the three tools are for, `npm run mcp -w server` to run it by hand, that `.mcp.json` registers it for Claude Code in this repo (restart the client to pick up a new server), that `rag_search` needs `GEMINI_API_KEY` while the other two are pure SQL, and that `read_source` returns a reconstruction from stored chunks rather than the original file.

- [ ] **Step 9: Commit**

```bash
git add server/mcp/server.ts server/mcp/server.test.ts server/package.json package-lock.json .mcp.json README.md
git commit -m "feat(mcp): add stdio MCP server exposing the knowledge base"
```
