// Nested graphs: a node can be another graph, its state merges back into the parent, and a graph that
// points at itself is refused when it is defined rather than at run time.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { defineGraph, runGraph } from '../stategraph.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-subgraph-'));
const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

defineGraph('inner', { entry: 'a', nodes: { a: { run: async (s) => ({ innerRan: (s.innerRan || 0) + 1 }), next: 'b' }, b: { run: async (s) => ({ innerDone: true }), next: 'end' } } });
defineGraph('outer', { entry: 'first', nodes: { first: { run: async (s) => ({ started: true }), next: 'sub' }, sub: { graph: 'inner', next: 'last' }, last: { run: async (s) => ({ finished: true }), next: 'end' } } });

await t('a subgraph node runs the inner graph and merges its state back', async () => {
  const r = await runGraph('outer', { input: { x: 1 }, root });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(r.state.started, true);
  assert.equal(r.state.innerRan, 1);
  assert.equal(r.state.innerDone, true);
  assert.equal(r.state.finished, true);
  assert.equal(r.state.x, 1);
});
await t('the parent trace shows the subgraph node as one step', async () => {
  const r = await runGraph('outer', { input: {}, root });
  assert.deepEqual(r.trace, ['first', 'sub', 'last'], JSON.stringify(r.trace));
});
await t('a graph that points at itself is refused when defined', () => {
  const v = defineGraph('loop', { entry: 'a', nodes: { a: { graph: 'loop', next: 'end' } } });
  assert.match(String(v.error || ''), /own graph/);
});
await t('a node pointing at a graph that does not exist fails by name', async () => {
  defineGraph('broken', { entry: 'a', nodes: { a: { graph: 'nope', next: 'end' } } });
  const r = await runGraph('broken', { input: {}, root });
  assert.equal(r.ok, false);
  assert.match(String(r.error), /graph nope, which is not defined/);
});
