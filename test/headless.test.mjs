// The headless entry: argument parsing and the failure modes that must not need a model.
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = (args, env = {}) => new Promise((res) => execFile(process.execPath, [path.join(APP, 'arow.mjs'), ...args], { timeout: 60000, env: { ...process.env, ...env } }, (e, so, se) => res({ code: e ? (e.code ?? 1) : 0, out: String(so || ''), err: String(se || '') })));

const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

await t('no task prints usage and exits 2', async () => {
  const r = await run([]);
  assert.equal(r.code, 2);
  assert.match(r.err, /usage: node arow\.mjs/);
});
await t('a task with no provider key fails loudly instead of hanging', async () => {
  const r = await run(['say hi'], { HUB_KEYDIR: '/nonexistent-keys-dir', HUB_DATA: '', HUB_WORK: '' });
  assert.notEqual(r.code, 0);
  assert.match(r.err + r.out, /no provider with a key|Error/);
});
