// Retrieval with a rerank step: the chunk that answers the query must come first, and the reason it is
// first must be visible.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { rank, rerankTool, chunkFile } from '../rerank.js';

const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-rerank-'));
fs.writeFileSync(path.join(root, 'deploy.md'), '# Deploy notes\nThe deploy runs on the panel. Restart the panel app to pick up a new commit.\n');
fs.writeFileSync(path.join(root, 'cooking.md'), '# Cooking\nAdd salt to the water before the pasta.\n');
fs.writeFileSync(path.join(root, 'telemetry.md'), '# Telemetry\nThe deploy has a restart path and a rollback path; restart is the normal one.\n');
fs.writeFileSync(path.join(root, 'big.md'), Array.from({ length: 40 }, (_, i) => 'line ' + i + ' filler words here').join('\n') + '\nthe panel restart is described right here\n');

await t('the chunk that answers the query ranks first', () => {
  const r = rank(root, 'panel restart deploy');
  assert.ok(r.hits.length >= 1, 'no hits');
  assert.equal(r.hits[0].file, 'deploy.md');
  assert.match(r.hits[0].why, /3\/3 terms/);
  assert.match(r.hits[0].why, /filename match/);
});
await t('a file with no query terms is not returned', () => {
  const r = rank(root, 'panel restart deploy');
  assert.ok(!r.hits.some((h) => h.file === 'cooking.md'));
});
await t('a later chunk in a big file is found by its line number', () => {
  const r = rank(root, 'panel restart described', { limit: 5 });
  const big = r.hits.find((h) => h.file === 'big.md');
  assert.ok(big && big.start >= 29 && big.start <= 41, JSON.stringify(r.hits.map((h) => [h.file, h.start])));
});
await t('chunks carry the line they start on', () => {
  const chunks = chunkFile(path.join(root, 'big.md'));
  assert.ok(chunks.length > 1);
  assert.equal(chunks[1].start, 15);
});
await t('the tool prints a numbered list with reasons, and refuses an empty query', async () => {
  const out = await rerankTool({ query: 'panel restart deploy' }, { root });
  assert.match(out, /^top \d+ of \d+ chunks/);
  assert.match(out, /1\. deploy\.md:1\s+\[3\/3 terms/);
  assert.match(await rerankTool({ query: '' }, { root }), /^error: give a query/);
});
await t('a path outside the work dir is refused', async () => {
  assert.match(await rerankTool({ query: 'panel restart', path: '/etc' }, { root }), /^error: path outside work dir/);
});
