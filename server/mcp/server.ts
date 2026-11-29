// A stdio MCP server owns stdout: only JSON-RPC frames may be written there.
// This redirect must stay the first statement, and everything that could log
// (dotenv, the service modules, the SDK) is therefore imported dynamically
// below, after it. Static imports would be hoisted above this line.
console.log = console.info = console.debug = console.error;

import path from 'node:path';

const { default: dotenv } = await import('dotenv');
// The client launches this from the repo root, but .env lives in server/.
// embeddingService.ts calls a bare dotenv.config() (cwd-relative), which would
// miss it; dotenv never overwrites set variables, so loading it here wins.
dotenv.config({ path: path.join(import.meta.dirname, '../.env') });

const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = await import('zod');
const { ragSearch, readSource, listKnowledgeSources } = await import('./tools');

// Schemas validate shape and type only. Defaults and bounds live in the
// normalizers in tools.ts, so they are not repeated here.
const run = async <T>(fn: () => Promise<T>) => {
  try {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(await fn(), null, 2) }],
    };
  } catch (error) {
    // A throw escaping a handler would take the process down for every later call.
    return {
      isError: true,
      content: [
        { type: 'text' as const, text: error instanceof Error ? error.message : String(error) },
      ],
    };
  }
};

const server = new McpServer({ name: 'lev-boots-knowledge', version: '0.1.0' });

server.registerTool(
  'rag_search',
  {
    description:
      'Semantic search over the Lev-Boots knowledge base (articles, PDFs, Slack threads). Embeds the query and returns the best-matching text chunks with similarity scores, source and source_id. Use this to find where something is discussed or to answer a specific question. It returns raw chunks, not a written answer, and returns zero chunks with a note when nothing is relevant enough. To read an entire document use read_source; to see what sources exist use list_knowledge_sources.',
    inputSchema: {
      query: z.string().describe('Natural-language question or topic to search for.'),
      limit: z.number().optional().describe('Maximum chunks to return (default 5, max 20).'),
      min_similarity: z
        .number()
        .optional()
        .describe('Minimum similarity from 0 to 1 for a chunk to count as relevant (default 0.6).'),
    },
  },
  (args) => run(() => ragSearch(args))
);

server.registerTool(
  'read_source',
  {
    description:
      'Read one whole document by source_id, reconstructed in order from its stored chunks (not the original file, so formatting may differ slightly). Use this after rag_search or list_knowledge_sources when you need the full context of a source rather than isolated chunks. Long documents are paged: check "truncated" and pass offset to continue. An unknown source_id returns an error; get valid ids from list_knowledge_sources.',
    inputSchema: {
      source_id: z.string().describe('The source_id of the document, as returned by rag_search or list_knowledge_sources.'),
      max_chars: z.number().optional().describe('Maximum characters to return in this call (default 40000).'),
      offset: z.number().optional().describe('Character offset to start from, for paging through long documents (default 0).'),
    },
  },
  (args) => run(() => readSource(args))
);

server.registerTool(
  'list_knowledge_sources',
  {
    description:
      'List the sources ingested into the knowledge base, with source_id, source type, chunk count, character count and whether every chunk has an embedding. Use this to discover what the knowledge base contains and to obtain source_id values for read_source. It does not search content; use rag_search for that.',
    inputSchema: {
      source: z.string().optional().describe('Only list sources of this type (for example "article", "pdf" or "slack").'),
    },
  },
  (args) => run(() => listKnowledgeSources(args))
);

await server.connect(new StdioServerTransport());
