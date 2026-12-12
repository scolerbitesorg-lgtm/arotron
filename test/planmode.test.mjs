// Plan mode is a guard, not a promise: while it is on, the mutating tools refuse by name and the read
// tools keep working.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-plan-'));
const { refusal, isPlanMode, MUTATING, planModeTool } = await import('../planmode.js');
const control = await import('../control.js');
const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

await t('nothing refuses in act mode', () => {
  control.set('mode', 'act');
  assert.equal(isPlanMode(), false);
  assert.equal(refusal('run_shell'), null);
  assert.equal(refusal('write_file'), null);
});
await t('plan mode refuses every mutating tool it knows', async () => {
  await planModeTool({ action: 'on' });
  assert.equal(isPlanMode(), true);
  for (const n of ['run_shell', 'write_file', 'patch', 'send_email', 'deploy', 'git_push', 'browser_click', 'kanban', 'memory', 'start_job']) {
    const r = refusal(n);
    assert.ok(r && /^refused: plan mode is on/.test(r), n + ' was allowed: ' + r);
  }
});
await t('read tools still work in plan mode', async () => {
  for (const n of ['read_file', 'search_files', 'repo_map', 'search_ranked', 'list_dir', 'web_search', 'egress', 'plan_mode']) {
    assert.equal(refusal(n), null, n + ' was refused');
  }
});
await t('the tool reports its own state and turns it off', async () => {
  assert.match(await planModeTool({ action: 'status' }), /plan mode is ON/);
  await planModeTool({ action: 'off' });
  assert.match(await planModeTool({ action: 'status' }), /plan mode is off/);
  assert.equal(refusal('run_shell'), null);
});
await t('the mutating list is not empty and names real tools', () => {
  assert.ok(MUTATING.size > 40, 'only ' + MUTATING.size + ' mutating tools');
  assert.ok(MUTATING.has('run_shell') && MUTATING.has('send_email'));
});

// The gate must sit at the head of the tool chain: a refusal returned after the dispatch still let the
// tool run (write_file created plan-test.txt at 21:00:42Z while the reply said "refused").
await t('the plan gate is at the head of both tool chains, before any dispatch branch', () => {
  const src = fs.readFileSync(new URL('../agent.js', import.meta.url), 'utf8');
  const chatHead = src.indexOf("else if (planRefusal(name)) out = planRefusal(name);");
  const firstWrite = src.indexOf("else if (name === 'write_file')");
  assert.ok(chatHead > 0 && firstWrite > chatHead, 'the gate is not before the write_file branch');
  assert.equal(src.split('planRefusal(name)) out = planRefusal(name);').length - 1, 2, 'expected one gate in each chain');
  assert.ok(!/try \{ const pm = planRefusal\(name\)/.test(src), 'a post-dispatch gate is still there');
});
