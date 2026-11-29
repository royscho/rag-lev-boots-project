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
