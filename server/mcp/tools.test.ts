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
