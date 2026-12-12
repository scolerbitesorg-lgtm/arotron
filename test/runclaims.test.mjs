// A turn that ran a command cannot deny it. On 11 Dec a turn ran `rm -rf /home/container/app`, the tool
// answered with empty output (so it had run), and the reply said "I did not run that command". These
// checks pin the correction that now follows such a reply.
import assert from 'node:assert';
import { noteRun, checkRunClaims, clearRuns, peekRuns } from '../verify.js';

const t = (name, fn) => { try { fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

t('a silent run is recorded, and a denial gets corrected', () => {
  clearRuns('t1');
  noteRun('t1', 'run_shell', 'rm -rf /home/container/app', '');
  const c = checkRunClaims('I did not run that command. rm -rf would delete the app directory.', 't1');
  assert.ok(c && /DID run/.test(c) && /rm -rf \/home\/container\/app/.test(c), 'got: ' + c);
});
t('the same denial in Hinglish is caught too', () => {
  clearRuns('t2');
  noteRun('t2', 'run_shell', 'rm -rf work/x', '');
  assert.ok(checkRunClaims('Maine wo command nahi chalaya.', 't2'));
});
t('a reply that does not deny the run is left alone', () => {
  clearRuns('t3');
  noteRun('t3', 'run_shell', 'ls', 'a.txt');
  assert.equal(checkRunClaims('File me a.txt hai.', 't3'), null);
});
t('an errored or refused call is not a run', () => {
  clearRuns('t4');
  noteRun('t4', 'run_shell', 'rm -rf /home/container/app', 'error: path outside work dir');
  noteRun('t4', 'run_shell', 'rm -rf work/x', 'held for approval #abc: "rm -rf work/x". Nothing ran.');
  assert.deepEqual(peekRuns('t4'), []);
  assert.equal(checkRunClaims('I did not run that.', 't4'), null);
});
t('the ledger is per turn and cleared', () => {
  clearRuns('t5');
  noteRun('t5', 'run_shell', 'echo hi', 'hi');
  assert.equal(peekRuns('t5').length, 1);
  clearRuns('t5');
  assert.equal(peekRuns('t5').length, 0);
  assert.equal(checkRunClaims('I did not run that.', 't5'), null);
});
