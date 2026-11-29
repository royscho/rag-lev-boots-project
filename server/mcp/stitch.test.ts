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

test('prefers the longest overlap when several lengths match', () => {
  // Lengths 1, 2 and 3 all match the seam. Only the longest (3) is correct;
  // a shortest-first search would collapse just one 'a' and duplicate the rest.
  assert.equal(stitchChunks(['x a a a', 'a a a y']), 'x a a a y');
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

test('collapses an overlap of exactly the 60-word bound', () => {
  const words = Array.from({ length: 140 }, (_, i) => `w${i}`);
  const first = words.slice(0, 100).join(' ');
  const second = words.slice(40, 140).join(' '); // 60-word overlap (w40..w99)
  assert.equal(stitchChunks([first, second]), words.join(' '));
});

test('does not collapse an overlap one word past the 60-word bound', () => {
  const words = Array.from({ length: 139 }, (_, i) => `w${i}`);
  const first = words.slice(0, 100).join(' ');
  const second = words.slice(39, 139).join(' '); // 61-word overlap (w39..w99)
  assert.equal(stitchChunks([first, second]), `${first} ${second}`);
});
