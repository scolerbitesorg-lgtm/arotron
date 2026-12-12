// Issue-to-patch, first step: rank the places the report points at, name the files, and get a baseline
// from the project's own tests. Nothing is edited and nothing is claimed fixed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { issueScan } from '../issueflow.js';

const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };
const root = fs.mkdtempSync(path.join(os.homedir(), 'arow-issue-'));
fs.writeFileSync(path.join(root, 'deploy.md'), '# Deploy notes\nThe deploy runs on the panel. Restart the panel app to pick up a new commit.\n');
fs.writeFileSync(path.join(root, 'cooking.md'), '# Cooking\nAdd salt to the water.\n');
fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'i', version: '1.0.0', scripts: { test: 'node -e "process.exit(1)"' } }));

await t('the report points at the file that matches it', async () => {
  const out = await issueScan({ issue: 'the panel restart does nothing after deploy' }, { root });
  assert.match(out, /most likely places/);
  assert.ok(out.indexOf('deploy.md') < out.indexOf('cooking.md'), out);
  assert.match(out, /files to read first: deploy\.md/);
});
await t('the baseline comes from the project tests, and a failure is shown', async () => {
  const out = await issueScan({ issue: 'panel restart' }, { root });
  assert.match(out, /baseline tests \(npm test\): test \(npm test\) in \.: exit 1/, out);
});
await t('a tree with no tests says so instead of pretending', async () => {
  const bare = fs.mkdtempSync(path.join(os.homedir(), 'arow-issue-bare-'));
  fs.writeFileSync(path.join(bare, 'notes.md'), 'the panel restart is described here\n');
  const out = await issueScan({ issue: 'panel restart' }, { root: bare });
  assert.match(out, /no test command found in this tree/);
});
await t('an empty issue is refused', async () => {
  assert.match(await issueScan({}, { root }), /^error: give the issue text/);
});
