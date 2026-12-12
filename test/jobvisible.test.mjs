// A job interrupted by a restart must be visible after it. list_jobs used to read only the live session,
// so a restored job was in ALL_JOBS and in jobs.json but invisible in the chat.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-jobvisible-'));
process.env.HUB_DATA = tmp;
fs.mkdirSync(path.join(tmp, 'hubmem'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'hubmem', 'jobs.json'), JSON.stringify([
  { id: 'j-1', owner: 'admin', task: 'was running at the restart', status: 'running', t0: 1, cp: { step: 3, last: 'read_file x' }, risky: false },
  { id: 'j-2', owner: 'admin', task: 'already done', status: 'done', t0: 2, summary: 'finished' },
]));

const { restoreJobs, visibleJobs, ALL_JOBS, resumableJobs } = await import('../agent.js');
const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

await t('a job that was running at the restart comes back as interrupted', () => {
  restoreJobs();
  const j = ALL_JOBS.get('j-1');
  assert.ok(j, 'the job was not restored');
  assert.equal(j.status, 'interrupted');
  assert.match(String(j.summary), /step 3/);
});
await t('the restored job is visible in a fresh session', () => {
  const rows = visibleJobs({ jobs: new Map() });
  assert.ok(rows.some((r) => r.id === 'j-1'), 'restored job not listed: ' + rows.map((r) => r.id).join(','));
  assert.ok(rows.some((r) => r.id === 'j-2'));
});
await t('session jobs and restored jobs are not listed twice', () => {
  const rows = visibleJobs({ jobs: new Map([['j-1', ALL_JOBS.get('j-1')]]) });
  assert.equal(rows.filter((r) => r.id === 'j-1').length, 1);
});
await t('a resumable job is the interrupted one with a checkpoint that changed nothing outside', () => {
  const ids = resumableJobs().map((j) => j.id);
  assert.ok(ids.includes('j-1'), 'expected j-1 resumable, got ' + ids.join(','));
});
