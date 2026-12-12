// The evals tool: the hub checks its own work by running a real test file, and records what happened.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-evals-'));
const { evalsTool, SUITE } = await import('../evals.js');
const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

await t('the suite lists every eval with a one-line reason', async () => {
  const out = await evalsTool({ action: 'list' });
  assert.match(out, /evals \(10\)/);
  for (const [n] of SUITE) assert.ok(out.includes('- ' + n + ':'), 'missing ' + n);
  assert.match(out, /no eval run recorded yet/);
});
await t('one eval really runs and reports pass counts', async () => {
  const out = await evalsTool({ action: 'run', name: 'privacy' });
  assert.match(out, /^eval privacy: ok \(\d+ passed, 0 failed, \d+ms\)/, out);
});
await t('the run is recorded in the history', async () => {
  const out = await evalsTool({ action: 'history' });
  assert.match(out, /eval history \(last 1\)/);
  assert.match(out, /privacy: \d+ passed, 0 failed/);
});
await t('an unknown eval is refused by name', async () => {
  const out = await evalsTool({ action: 'run', name: 'no-such-eval' });
  assert.match(out, /^error: no eval called/);
});

// The failure counter in agent.js read "0 failed" as a failure and appended its FAILED note to a
// passing eval. The text it tests now has "0 failed" neutralised first.
await t('a passing eval line is not read as a failure by the counter', async () => {
  const out = await evalsTool({ action: 'run', name: 'privacy' });
  const firstLine = out.split('\n')[0];
  const FAILRE = /^(error|refused|unknown tool|screenshot NOT)|status (4|5)\d\d|\bfailed\b|not found|empty after|no results|timeout|ECONN|ENOTFOUND/i;
  assert.ok(FAILRE.test(firstLine), 'the raw line does contain the word failed, so the guard is needed');
  assert.ok(!FAILRE.test(firstLine.replace(/\b0 failed\b/g, 'none bad')), 'the neutralised line must pass');
});
