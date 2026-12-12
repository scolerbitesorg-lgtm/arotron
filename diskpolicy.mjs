// Task-based disk policy for the hub.
// Every task gets its own temp root under <root>/work/tmp/<task_id>/. Screenshots, downloads, caches,
// videos and even its browser profile live there. When the task ends - success, fail or cancel - the
// whole folder goes, so nothing has to wait for an age rule. Age rules only sweep orphans: temp folders
// whose task is gone. Anything worth keeping is promoted out of temp explicitly.
//
//   node diskpolicy2.mjs --report              temp vs permanent breakdown + usage + guard
//   node diskpolicy2.mjs --sweep --dry-run     what the orphan sweep would remove
//   node diskpolicy2.mjs --sweep               run the orphan sweep
//
// Allowlist, never touched and never moved into temp: keys/, data/, pw/, cf/, code, configs,
// profile/pw/pwarm, profile/pw/main.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.env.DISK_ROOT || '/home/container';
const TEMP = path.join(ROOT, 'work', 'tmp');
const KEEP = path.join(ROOT, 'work', 'keep');
const DAY = 24 * 60 * 60 * 1000;
const AGE = {
  orphanTemp: Number(process.env.DISK_DAYS_ORPHAN || 1) * DAY,
  media: Number(process.env.DISK_DAYS_MEDIA || 3) * DAY,
  archive: Number(process.env.DISK_DAYS_ARCHIVE || 10) * DAY,
  cache: Number(process.env.DISK_DAYS_CACHE || 7) * DAY,
};
const PROTECTED = ['keys', 'data', 'pw', 'cf', 'profile', 'app', 'bin', 'br', 'py', 'node_modules'];

const walk = (dir, out = []) => {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else { try { const st = fs.statSync(p); out.push({ p, size: st.size, mtime: st.mtimeMs }); } catch {} }
  }
  return out;
};
const dirSize = (d) => walk(d).reduce((a, f) => a + f.size, 0);

export function usage() {
  try {
    const s = fs.statfsSync(ROOT);
    const total = s.blocks * s.bsize; const free = s.bavail * s.bsize;
    return { total, free, used: total - free, pct: Math.round(((total - free) / total) * 1000) / 10 };
  } catch { return null; }
}
export function guard(u = usage()) {
  if (!u) return { state: 'unknown', pct: 0 };
  if (u.pct >= 90) return { state: 'reject', pct: u.pct, note: 'refuse new heavy jobs, tell the parent' };
  if (u.pct >= 80) return { state: 'cleanup', pct: u.pct, note: 'sweep before starting anything heavy' };
  return { state: 'ok', pct: u.pct };
}

// one temp root per task
export function tempRoot(taskId) {
  const safe = String(taskId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  const dir = path.join(TEMP, safe);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.active'), String(Date.now()));
  return dir;
}
export function touchTask(taskId) {
  const f = path.join(TEMP, String(taskId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60), '.active');
  try { fs.writeFileSync(f, String(Date.now())); } catch {}
}
// run a task and always clean its temp root, unless something was promoted out of it
export async function withTask(taskId, fn) {
  const dir = tempRoot(taskId);
  try { return await fn(dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// explicit promotion: the only way anything leaves temp alive
export function promote(tempDir, relPath, name) {
  const from = path.join(tempDir, relPath);
  const to = path.join(KEEP, name || path.basename(relPath));
  fs.mkdirSync(KEEP, { recursive: true });
  fs.renameSync(from, to);
  return to;
}

export function report() {
  const rows = []; let ents = [];
  try { ents = fs.readdirSync(ROOT, { withFileTypes: true }); } catch { return rows; }
  for (const e of ents) {
    if (e.name === 'work') continue;
    const p = path.join(ROOT, e.name);
    try {
      const kb = Number(execFileSync('du', ['-sk', p], { encoding: 'utf8', timeout: 20000 }).split('\t')[0]) || 0;
      rows.push({ name: e.name, kind: PROTECTED.includes(e.name) ? 'permanent' : 'other', mb: Math.round(kb / 1024) });
    } catch { rows.push({ name: e.name, kind: '?', mb: -1 }); }
  }
  const tempMB = Math.round(dirSize(TEMP) / 1024 / 1024);
  const keepMB = Math.round(dirSize(KEEP) / 1024 / 1024);
  rows.push({ name: 'work/tmp (live tasks)', kind: 'temp', mb: tempMB });
  rows.push({ name: 'work/keep (promoted)', kind: 'permanent', mb: keepMB });
  return { usage: usage(), guard: guard(), tempMB, keepMB, top: rows.sort((a, b) => b.mb - a.mb).slice(0, 15) };
}

export function sweep({ dryRun = false } = {}) {
  const now = Date.now(); const removed = []; let freed = 0;
  // 1. orphan temp roots: no live marker, or the marker is old
  let dirs = [];
  try { dirs = fs.readdirSync(TEMP, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch {}
  for (const d of dirs) {
    const dir = path.join(TEMP, d.name);
    const marker = path.join(dir, '.active');
    let last = 0;
    try { last = Number(fs.readFileSync(marker, 'utf8')) || 0; } catch { last = 0; }
    const files = walk(dir); const newest = files.reduce((a, f) => Math.max(a, f.mtime), 0);
    const idle = now - Math.max(last, newest);
    if (!fs.existsSync(marker) || idle > AGE.orphanTemp) {
      const size = files.reduce((a, f) => a + f.size, 0);
      if (!dryRun) fs.rmSync(dir, { recursive: true, force: true });
      removed.push({ path: dir, mb: Math.round(size / 1024 / 1024), why: fs.existsSync(marker) ? 'idle task' : 'no task marker' });
      freed += size;
    }
  }
  // 2. caches anywhere in the box
  for (const c of ['.npm/_cacache', '.cache/pip', '.cache/huggingface']) {
    for (const f of walk(path.join(ROOT, c))) if (now - f.mtime > AGE.cache) { if (!dryRun) try { fs.unlinkSync(f.p); } catch {} freed += f.size; }
  }
  // 3. kept media ages out, archived media goes first
  for (const f of walk(KEEP)) {
    if (now - f.mtime > AGE.media && /\.(mp4|mov|webm|mp3|wav|m4a)$/i.test(f.p)) {
      const dest = path.join(ROOT, 'work', 'archive'); fs.mkdirSync(dest, { recursive: true });
      if (!dryRun) { try { fs.renameSync(f.p, path.join(dest, path.basename(f.p))); } catch {} }
    }
  }
  for (const f of walk(path.join(ROOT, 'work', 'archive'))) if (now - f.mtime > AGE.archive) { if (!dryRun) try { fs.unlinkSync(f.p); } catch {} freed += f.size; }
  return { dryRun, freedMB: Math.round(freed / 1024 / 1024), removed, usage: usage() };
}

if (process.argv[1] && process.argv[1].endsWith('diskpolicy2.mjs')) {
  if (process.argv.includes('--report')) console.log(JSON.stringify(report(), null, 1));
  else console.log(JSON.stringify(sweep({ dryRun: process.argv.includes('--dry-run') }), null, 1));
}
