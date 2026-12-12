// The deploy gate: run the browser suite and refuse to deploy on anything but green.
//   node deploygate.mjs            -> runs the whole suite, exits 0 only when every test passed
//   node deploygate.mjs --only a,b -> partial run; always blocks (a deploy must run everything)
// A deploy script calls this first and stops when it exits non-zero.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
const REPO = process.env.GATE_REPO || "/home/container/cf/repo";
const src = readFileSync(REPO + '/browsertest.mjs', 'utf8');
const TOTAL = (src.match(/^  \['/gm) || []).length; // every test is one entry in TESTS
const t0 = Date.now();
const child = spawn(process.execPath, ['browsertest.mjs', ...process.argv.slice(2)], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
child.stderr.on('data', (d) => { out += d; });
const code = await new Promise((r) => child.on('exit', r));
// The suite prints one line per test and then a summary list of the same tests, so counting lines
// reported 28/15. Count each test name once.
const seen = new Set();
let pass = 0; let fail = 0;
for (const line of out.split('\n')) {
  const m = line.match(/^(PASS|FAIL) (\S+) \[/);
  if (!m || seen.has(m[2])) continue;
  seen.add(m[2]);
  if (m[1] === 'PASS') pass++; else fail++;
}
const secs = Math.round((Date.now() - t0) / 1000);
const partial = process.argv.includes('--only');
const ok = code === 0 && fail === 0 && TOTAL > 0 && pass === TOTAL && !partial;
console.log('\nGATE ' + (ok ? 'GREEN' : 'RED') + ' - ' + pass + '/' + TOTAL + ' passed, ' + fail + ' failed, ' + secs + 's');
if (ok) console.log('DEPLOY ALLOWED');
else {
  if (TOTAL === 0) console.log('DEPLOY BLOCKED: could not read the test list, nothing to trust');
  else if (partial) console.log('DEPLOY BLOCKED: partial run (--only) cannot approve a deploy');
  else if (pass !== TOTAL) console.log('DEPLOY BLOCKED: ' + (TOTAL - pass) + ' test(s) did not run or did not pass');
  else console.log('DEPLOY BLOCKED: the browser suite is not green');
  process.exit(1);
}
