// lint_run and test_run: the project's own tools say whether the edit was good, and the tool can only
// run commands it knows - never a string from the model handed to a shell.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { lintLoop, testLoop, detect } from '../quality.js';

const t = (name, fn) => { try { fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-quality-'));
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
  name: 'q', version: '1.0.0',
  scripts: { lint: "node -e \"console.error('error: bad thing at line 3');process.exit(1)\"", test: "node -e \"console.log('ok 1');process.exit(0)\"" },
}));

t('the linter is detected from package.json', () => {
  assert.equal(detect(tmp, 'lint'), 'npm run lint');
  assert.equal(detect(tmp, 'test'), 'npm test');
});
t('a failing linter returns its exit code and the error line', async () => {
  const out = await lintLoop({}, { root: tmp });
  assert.ok(/exit 1/.test(out), out);
  assert.ok(/bad thing at line 3/.test(out), out);
});
t('a passing test run says exit 0 and keeps the output', async () => {
  const out = await testLoop({}, { root: tmp });
  assert.ok(/exit 0/.test(out) && /ok 1/.test(out), out);
});
t('a command the tool does not know is refused, not run', async () => {
  const out = await lintLoop({ cmd: 'rm -rf /' }, { root: tmp });
  assert.ok(/^error: refused/.test(out), out);
});
t('a path outside the work dir is refused', async () => {
  const out = await lintLoop({ path: '/etc' }, { root: tmp });
  assert.ok(/^error: path outside work dir/.test(out), out);
});
t('a project with no lint command says so instead of guessing', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-quality-empty-'));
  const out = await lintLoop({}, { root: empty });
  assert.ok(/^error: no lint command found/.test(out), out);
});

// Watch mode: bounded, re-runs the tests on a change, and leaves nothing running.
await t('watch mode re-runs the tests when a file changes and then stops', async () => {
  const { watchRun } = await import('../quality.js');
  const dir = fs.mkdtempSync(path.join(os.homedir(), 'arow-watch-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'w', version: '1.0.0', scripts: { test: 'node -e "console.log(1)"' } }));
  setTimeout(() => { try { fs.writeFileSync(path.join(dir, 'x.txt'), 'change'); } catch {} }, 1200);
  const out = await watchRun({ path: '.', seconds: 5 }, { root: dir });
  assert.match(out, /watched .* for 5s \(test: npm test\)/, out);
  assert.ok(/\(start\)/.test(out), out);
  assert.ok(/\(change\)/.test(out), 'no run on the change: ' + out);
  assert.match(out, /nothing is left running/);
});
await t('watch mode refuses a directory with no test command', async () => {
  const { watchRun } = await import('../quality.js');
  const empty = fs.mkdtempSync(path.join(os.homedir(), 'arow-watch-empty-'));
  assert.match(await watchRun({ seconds: 5 }, { root: empty }), /^error: no test command found/);
});
