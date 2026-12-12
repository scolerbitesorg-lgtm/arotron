// Every shell and code tool goes through here. The command runs under sandbox_exec.py, which applies a
// Landlock ruleset before exec: read-only for the system, read-write only for <root>/sandbox and /tmp.
// The hub's own app/, data/ and keys/ are simply not in the ruleset, so the kernel refuses them - this is
// the fix for the 11 Dec run where `rm -rf /home/container/app` deleted the live checkout.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WRAPPER = path.join(HERE, 'sandbox_exec.py');

export const mode = () => String(process.env.HUB_SANDBOX || 'on').toLowerCase();
export const available = () => { try { return fs.existsSync(WRAPPER); } catch { return false; } };
export const enabled = () => mode() !== 'off' && available();

export function sandboxDir(root) {
  const base = path.resolve(root || '.');
  const dir = path.join(base, 'sandbox');
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}

// wrap(cmd, root) -> { file, args, cwd, sandboxed }
export function wrap(cmd, root) {
  const base = path.resolve(root || '.');
  if (!enabled()) return { file: 'bash', args: ['-lc', String(cmd)], cwd: base, sandboxed: false };
  const dir = sandboxDir(base);
  return { file: 'python3', args: [WRAPPER, dir, 'bash', '-lc', String(cmd)], cwd: dir, sandboxed: true };
}

export const note = () => (enabled()
  ? 'shell and code run sandboxed: read-write only under <work>/sandbox and /tmp, the hub\'s own app/, data/ and keys/ are not reachable'
  : 'shell and code are NOT sandboxed (HUB_SANDBOX=' + mode() + ')');
