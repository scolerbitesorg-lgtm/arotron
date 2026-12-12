// The kernel, not a string check, keeps shell and code tools inside their own directory. This is the
// regression test for 11 Dec, when `rm -rf /home/container/app` deleted the live checkout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { wrap, enabled, WRAPPER, sandboxDir } from '../sandbox.js';

const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };
// outside /tmp on purpose: /tmp is not in the ruleset, so a fixture there would prove nothing
const base = fs.mkdtempSync(path.join(os.homedir(), 'arow-sandbox-'));
const root = path.join(base, 'work');
fs.mkdirSync(path.join(root, 'sandbox'), { recursive: true });
fs.mkdirSync(path.join(base, 'data', 'keys'), { recursive: true });
fs.mkdirSync(path.join(base, 'app'), { recursive: true });
fs.writeFileSync(path.join(base, 'data', 'keys', 'gemini'), 'SECRETKEY\n');
fs.writeFileSync(path.join(base, 'app', 'main.js'), 'app\n');

const runIn = (cmd) => {
  const w = wrap(cmd, root);
  try {
    return { code: 0, out: String(execFileSync(w.file, w.args, { cwd: w.cwd, encoding: 'utf8' })) };
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') };
  }
};

await t('the wrapper is present and the tools are wired through it', () => {
  assert.ok(fs.existsSync(WRAPPER), 'sandbox_exec.py missing');
  assert.equal(enabled(), true);
  const w = wrap('echo hi', root);
  assert.equal(w.sandboxed, true);
  assert.equal(w.file, 'python3');
  assert.ok(w.cwd.endsWith('sandbox'), w.cwd);
});
await t('a command works and writes inside the sandbox', () => {
  const r = runIn('echo hi > inside.txt && cat inside.txt');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /hi/);
  assert.ok(fs.existsSync(path.join(sandboxDir(root), 'inside.txt')));
});
await t('the hub\'s keys cannot be read from inside', () => {
  const r = runIn('cat ' + path.join(base, 'data', 'keys', 'gemini'));
  assert.notEqual(r.code, 0, 'the key was readable: ' + r.out);
  assert.match(r.out, /Permission denied|Operation not permitted/);
});
await t('the app directory cannot be deleted from inside', () => {
  const r = runIn('rm -rf ' + path.join(base, 'app'));
  assert.notEqual(r.code, 0, 'rm succeeded: ' + r.out);
  assert.ok(fs.existsSync(path.join(base, 'app', 'main.js')), 'the app directory is gone');
});
await t('the sandbox has its own TMPDIR, not the hub\'s /tmp', () => {
  const r = runIn('echo "$TMPDIR"');
  assert.ok(r.out.trim().startsWith(path.join(sandboxDir(root))), r.out);
});

// Resource limits are the other half of the kernel: a runaway script must die, not take the hub with it.
const runWithEnv = (cmd, env) => {
  const w = wrap(cmd, root);
  try {
    return { code: 0, out: String(execFileSync(w.file, w.args, { cwd: w.cwd, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 })) };
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || ''), signal: e.signal };
  }
};

await t('a memory hog is killed by the address-space limit', () => {
  const started = Date.now();
  const r = runWithEnv('node -e "const a=[];for(;;)a.push(Buffer.alloc(1e6,1))"', { HUB_SANDBOX_MEM_MB: '256' });
  const took = Date.now() - started;
  assert.notEqual(r.code, 0, 'the hog exited 0');
  assert.ok(took < 45000, 'it took ' + took + 'ms');
  assert.match(r.out, /heap|memory|Allocation failed|out of memory/i);
});
await t('a busy loop is killed by the cpu limit', () => {
  const started = Date.now();
  const r = runWithEnv('while :; do :; done', { HUB_SANDBOX_CPU_S: '2' });
  const took = Date.now() - started;
  assert.notEqual(r.code, 0, 'the loop exited 0');
  assert.ok(took < 30000, 'it took ' + took + 'ms');
});
await t('a normal command is untouched by the limits', () => {
  const r = runWithEnv('echo normal-ok', {});
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /normal-ok/);
});

// 9. a hook is a shell command too, so it must go through the same kernel boundary. Before this fix
// hooks.js ran /bin/sh -c with the work dir as cwd, which made the hook path the one door out.
await t('a hook command cannot read the hub key files either', async () => {
  const saved = { data: process.env.HUB_DATA, work: process.env.HUB_WORK };
  process.env.HUB_DATA = path.join(base, 'data');
  process.env.HUB_WORK = root;
  const H = await import('../hooks.js?' + Date.now());
  H.addHook({ event: 'start', cmd: 'cat ' + path.join(base, 'data', 'keys', 'gemini') });
  const out = await H.runHooks('start', {});
  H.removeHook(out[0].id);
  assert.ok(out.length === 1, 'the hook ran');
  assert.equal(/SECRETKEY/.test(out[0].out), false, 'the key file was readable from a hook: ' + out[0].out);
  assert.match(out[0].out, /Permission denied|No such file|denied/i, out[0].out);
  if (saved.data === undefined) delete process.env.HUB_DATA; else process.env.HUB_DATA = saved.data;
  if (saved.work === undefined) delete process.env.HUB_WORK; else process.env.HUB_WORK = saved.work;
});

// 10. an existing file inside the sandbox must be overwritable: with TRUNCATE handled but not allowed,
// `echo x > f` on a file that already existed was refused while creating a new one worked.
await t('an existing file inside the sandbox can be overwritten', () => {
  const f = path.join(root, 'sandbox', 'existing.txt');
  fs.writeFileSync(f, 'old\n');
  const r = runIn('echo new > existing.txt && cat existing.txt');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /new/);
  assert.equal(fs.readFileSync(f, 'utf8').trim(), 'new');
});
