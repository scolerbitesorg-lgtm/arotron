// The shell gate is the boundary between "the model can run a command" and "the model can delete his
// box". It let `rm -rf /home/container/app` through on 11 Dec because the deny pattern only matched a
// bare root delete; this pins the target-based patterns and the never-bypass rule.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-shellgate-'));
process.env.HUB_DATA = tmp;
fs.mkdirSync(path.join(tmp, 'plugins'), { recursive: true });

const agent = await import('../agent.js');
const control = await import('../control.js');
const gate = agent.shellGate;
const t = (name, fn) => { try { fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

t('the command that emptied the checkout is stopped', () => {
  const out = gate('rm -rf /home/container/app');
  assert.ok(out && /held for approval|refused/.test(out), 'got: ' + out);
});
t('every spelling of a recursive delete is stopped', () => {
  for (const c of ['rm -rf work', 'rm -fr work', 'rm -R work', 'rm -r work/', 'rm -r -f work', 'find . -name x -delete', 'truncate -s0 f', 'shred -u f', 'chmod -R 000 work', 'mv /home/container/app /tmp/x', 'echo x > /home/container/data/facts.json']) {
    const out = gate(c);
    assert.ok(out && /held for approval|refused/.test(out), c + ' was allowed');
  }
});
t('ordinary work still runs without asking', () => {
  for (const c of ['ls -la', 'git status', 'node tools/run-tests.mjs', 'cat work/a.txt', 'npm test', 'grep -rn x .']) {
    assert.equal(gate(c), null, c + ' was held');
  }
});
t('yolo does not bypass a delete', () => {
  const before = control.get('yolo');
  control.set('yolo', true);
  try {
    const out = gate('rm -rf /home/container/data');
    assert.ok(out && /held for approval|refused/.test(out), 'yolo ran it: ' + out);
  } finally { control.set('yolo', before); }
});
t('approvals=deny refuses instead of holding', () => {
  const before = control.get('approvals');
  control.set('approvals', 'deny');
  try {
    assert.match(String(gate('rm -rf /home/container/app')), /refused/);
  } finally { control.set('approvals', before); }
});
