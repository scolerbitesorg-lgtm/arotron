// A flow a live turn defines: declarative nodes only (set / from / inc / append, or a pointer at
// another flow), refused when it is broken, kept on disk across a restart, and stopped by name when
// two flows point at each other instead of blowing the stack.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { graphTool, listGraphs, getGraph } from '../stategraph.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-graphdef-'));
const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

await t('a flow is defined and run through the tool, with a node that runs another flow', async () => {
  const inner = await graphTool('graph_define', { name: 'tally', nodes: { bump: { inc: { n: 1 }, append: { steps: 'bump' }, next: 'end' } } }, { root });
  assert.match(inner, /flow tally defined/, inner);
  const outer = await graphTool('graph_define', {
    name: 'report',
    nodes: {
      start: { set: { started: true }, from: { copied: 'n' }, next: 'count' },
      count: { graph: 'tally', next: 'finish' },
      finish: { set: { finished: true }, append: { steps: '$copied' }, next: 'end' },
    },
  }, { root });
  assert.match(outer, /flow report defined/, outer);
  const out = await graphTool('graph_run', { flow: 'report', input: { n: 1 } }, { root });
  assert.match(out, /flow report finished \(3 nodes/, out);
  const runId = /run (\S+?)\)/.exec(out)[1];
  const cp = JSON.parse(fs.readFileSync(path.join(root, '.graphs', runId, 'state.json'), 'utf8'));
  assert.equal(cp.done, true);
  assert.equal(cp.state.started, true);
  assert.equal(cp.state.copied, 1);
  assert.equal(cp.state.n, 2, 'the inner flow incremented the parent state: ' + JSON.stringify(cp.state));
  assert.equal(cp.state.finished, true);
  assert.deepEqual(cp.state.steps, ['bump', 1]);
  assert.deepEqual(cp.trace, ['start', 'count', 'finish']);
});

await t('the defined flows are on disk and a fresh process lists them (restart)', async () => {
  const defs = JSON.parse(fs.readFileSync(path.join(root, '.graphs', 'defs.json'), 'utf8'));
  assert.deepEqual(Object.keys(defs).sort(), ['report', 'tally']);
  const mod = pathToFileURL(path.resolve('stategraph.js')).href;
  const code = `import(${JSON.stringify(mod)}).then(async (m) => { const r = await m.graphTool('graph_list', {}, { root: ${JSON.stringify(root)} }); console.log(r); const g = await m.graphTool('graph_run', { flow: 'report', input: { n: 5 } }, { root: ${JSON.stringify(root)} }); console.log(g); });`;
  const out = await new Promise((res) => execFile(process.execPath, ['--input-type=module', '-e', code], { timeout: 60000 }, (e, so, se) => res(String(so || '') + String(se || ''))));
  const listed = /flows: ([^\n]*)/.exec(out)[1].split(', ').sort();
  assert.deepEqual(listed, ['report', 'tally'], out);
  assert.match(out, /flow report finished \(3 nodes/, out);
});

await t('a flow that points at itself is refused by the tool', async () => {
  const r = await graphTool('graph_define', { name: 'selfish', nodes: { a: { graph: 'selfish', next: 'end' } } }, { root });
  assert.match(r, /^error: node a points at its own graph/, r);
  assert.equal(getGraph('selfish'), null);
});

await t('a node that does nothing, a bad edge and a bad name are each refused', async () => {
  const nothing = await graphTool('graph_define', { name: 'empty', nodes: { a: { next: 'end' } } }, { root });
  assert.match(nothing, /does nothing/, nothing);
  const badEdge = await graphTool('graph_define', { name: 'badedge', nodes: { a: { set: { x: 1 }, next: 'nowhere' } } }, { root });
  assert.match(badEdge, /points at nowhere, which does not exist/, badEdge);
  const badName = await graphTool('graph_define', { name: 'no spaces here', nodes: { a: { set: { x: 1 }, next: 'end' } } }, { root });
  assert.match(badName, /flow name must be/, badName);
  assert.equal(getGraph('empty'), null);
  assert.equal(getGraph('badedge'), null);
});

await t('two flows that point at each other stop by name, not by crashing', async () => {
  await graphTool('graph_define', { name: 'ping', nodes: { go: { graph: 'pong', next: 'end' } } }, { root });
  await graphTool('graph_define', { name: 'pong', nodes: { go: { graph: 'ping', next: 'end' } } }, { root });
  const out = await graphTool('graph_run', { flow: 'ping', input: {} }, { root });
  assert.match(out, /^error: /, out);
  assert.match(out, /nesting deeper than 5 levels/, out);
  assert.ok(listGraphs().includes('ping'));
});
