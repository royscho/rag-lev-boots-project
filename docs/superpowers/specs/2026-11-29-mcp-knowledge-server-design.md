# Design: MCP server over the lev-boots knowledge base

Date: 2026-11-29
Status: proposed (short design — bounded feature)

## Intent and why

The knowledge base is currently reachable two ways: the React UI and the
`/api` HTTP route, both of which funnel through `ask()` and hand back a single
LLM-written answer grounded in the top-5 chunks.

That shape only serves one kind of question — a semantic one. An agent asking
"how many articles are in the knowledge base?" or "summarise the whole OpEd"
gets badly served by chunk-level vector search: the first question isn't
semantic at all, and the second needs a whole document, not five fragments
chosen by cosine distance.

This adds a third entry point — an MCP server — so an agent can query the
knowledge base directly with three complementary tools: semantic retrieval,
whole-document reads, and a catalogue of what has been ingested. Between them,
non-semantic questions become answerable.

## Goals

- Expose `rag_search`, `read_source`, and `list_knowledge_sources` over MCP.
- Reuse the existing retrieval path (`retrieveRelevantChunks`) rather than
  reimplementing search, so the MCP tools and the UI always behave the same.
- Work from the client without starting the Express server.
- `read_source` and `list_knowledge_sources` work with no Gemini API key —
  they are pure SQL.

## Non-goals

- No generated prose from any tool. The calling agent is the model.
- No ingestion or write tools. Loading stays in `npm run load`.
- No remote/multi-client access. One local client over stdio.
- No new REST endpoints on the Express server.
- No change to the UI, `ask()`, the prompt, or the retrieval constants.

## Anti-goals (how this fails even if it works)

- **A second copy of retrieval logic.** If the MCP tools drift from the UI's
  search behaviour, the system now has two truths and debugging retrieval
  becomes guesswork.
- **`rag_search` quietly answering out-of-scope questions.** The 0.6 cosine
  floor is the project's refusal guardrail. A tool that returns the
  five least-unrelated chunks for "what is the capital of France?" hands the
  calling agent licence to hallucinate.
- **`read_source` pretending to show the original document.** It reconstructs
  from stored chunks. If that reconstruction is presented as the source file,
  the agent can't tell ingestion gaps from content gaps.

## Constraints

- Full document text is never stored. `knowledge_base` holds only chunks.
- `chunkText` uses a 400-word window with 40-word overlap, so consecutive
  chunks repeat each other's edges — naive concatenation duplicates text.
- Slack documents bypass `chunkText`: `slackLoader` supplies pre-built,
  non-overlapping chunks. Any de-duplication must handle both cases.
- Embeddings are written as pgvector literals via raw SQL; the Sequelize model
  declares those columns as `ARRAY(REAL)`, which is a different Postgres type.
  New queries follow the existing raw-SQL pattern in `knowledgeStore.ts`.
- `rag_search` needs a Gemini call to embed the query (`embedQuestion`).
- The server is a long-lived stdio process: nothing may write to stdout except
  MCP protocol frames. Existing modules `console.log` freely.

## Approaches considered

**A. Standalone stdio MCP server in the `server` workspace — chosen.**
A new `server/mcp/` entry point run with `tsx`, importing `retrieval.ts` and
knowledge-store queries directly. Registered in a repo-root `.mcp.json`.
No HTTP hop, no second process, and the tools share the exact code path the UI
uses. Costs one dependency (`@modelcontextprotocol/sdk`).

**B. MCP server as a client of the existing HTTP API.**
Rejected: it requires the Express server to be running for any tool call, and
would mean adding `read_source` / `list_knowledge_sources` REST endpoints that
nothing else needs, purely to serve MCP.

**C. MCP mounted over HTTP/SSE inside the Express server.**
Rejected: streamable-HTTP transport needs session management and a running
server, which is real complexity for no gain when the only client is local.

## Decisions

### Transport and layout

- stdio transport, `@modelcontextprotocol/sdk`.
- Lives in the `server` workspace so it inherits `server/.env`, the Sequelize
  config, and the existing services.
- Launched via `tsx` (same as `npm run dev`), with an npm script in
  `server/package.json` for running it by hand.
- Client config: repo-root `.mcp.json`, committed, so Claude Code in this
  repository picks the server up. (My call — correctable.)
- **stdout discipline:** all logging goes to stderr for this process. Chosen
  mechanism is left to the builder (e.g. point `console.log` at `console.error`
  in the MCP entry point before importing the services) — the requirement is
  that no existing `console.log` can corrupt the protocol stream.

### `rag_search`

- Input: `query` (required string); optional `limit` (default `TOP_K` = 5,
  capped at 20) and `min_similarity` (default `MIN_SIMILARITY` = 0.6).
- Thin wrapper over `retrieveRelevantChunks(query, { limit, minSimilarity })`.
- Returns, per chunk: `source`, `source_id`, `chunk_index`, `chunk_content`,
  `similarity`, `matched_by` — plus the top-level `best_similarity`.
- When the similarity floor rejects the question, the tool returns an empty
  chunk list and says so explicitly, including `best_similarity`, so the agent
  can see the question was out of scope rather than the KB empty. It does not
  return `NO_ANSWER_MESSAGE` — that string is the UI's refusal prose.
- Exposing `min_similarity` lets an agent deliberately probe below the floor;
  the default keeps the guardrail on.

### `read_source`

- Input: `source_id` (required). Optional `max_chars` (default ~40000) and
  `offset` for long documents. (My call: the White Paper is the longest source;
  a cap keeps one tool call from flooding the agent's context.)
- Reads `chunk_content ORDER BY chunk_index` for that `source_id` and stitches
  the chunks back together.
- **Overlap de-duplication:** at each join, find the longest run of words (up
  to a bound a little above the 40-word overlap) where the tail of the text so
  far equals the head of the next chunk, and drop that run from the next chunk.
  This collapses `chunkText`'s 40-word overlap and leaves Slack's
  zero-overlap chunks untouched, with no need to branch on source type.
- Returns the text plus `source`, `source_id`, `chunk_count`, `char_count`,
  and `truncated` — so the agent knows it is reading a reconstruction, how
  many chunks it spans, and whether more remains.
- Unknown `source_id` is an error that names the tool to call instead
  (`list_knowledge_sources`), not an empty string.

### `list_knowledge_sources`

- No required input. Optional `source` filter (`pdf` | `article` | `slack`).
- One grouped query over `knowledge_base`: per `source_id`, its `source`,
  `chunk_count`, total `char_count`, and whether every chunk is embedded.
- This is the tool that answers "what's in here?" — counts, coverage, and the
  `source_id` values the other two tools need.

## What's left to the builder

- Exact MCP SDK surface (`McpServer` vs lower-level `Server`, Zod schemas) —
  follow current SDK docs; pin the version.
- Result serialisation: JSON in a `text` content block is fine; keep it
  readable to a model.
- Whether the new SQL lives in `knowledgeStore.ts` (preferred, next to the
  existing queries) or a dedicated module.
- The word-overlap detection bound and the `max_chars` default — tune once
  there is real output to look at.
- DB connection lifecycle for a long-lived stdio process, and a clean failure
  message when Postgres is unreachable.
