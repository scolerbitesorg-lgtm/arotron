// Evals: a way for the hub to check its own work instead of asking the model whether it did well. Each
// eval is one of the repo's own test files, run in a child process from the app directory, and the result
// is recorded with a timestamp so a regression shows up as a change, not an opinion.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const APP = path.dirname(fileURLToPath(import.meta.url));
const FILE = () => path.join(String(process.env.HUB_DATA || '/home/container/data'), 'evals.json');

// The evals that matter for "did the last change break something". Filter names go to run-tests.mjs.
export const SUITE = [
  ['sandbox', 'shell and code stay inside the sandbox (Landlock)'],
  ['shellgate', 'a recursive delete is held for approval'],
  ['privacy', 'PII and secrets are masked'],
  ['egress', 'the egress policy refuses an unlisted host'],
  ['skillaudit', 'a planted skill is caught'],
  ['registry', 'every tool offered is routable'],
  ['quality', 'lint and test loops run and refuse what they do not know'],
  ['repomap', 'the repo map names symbols with line numbers'],
  ['deploy', 'deploy targets and their guards'],
  ['channel-auth', 'a blank user id is refused'],
];

const readHist = () => { try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return { runs: [] }; } };
const writeHist = (h) => { try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(h, null, 2)); } catch {} };

function runOne(filter, timeoutMs = 300000) {
  return new Promise((res) => {
    const started = Date.now();
    execFile(process.execPath, [path.join(APP, 'tools', 'run-tests.mjs'), filter], { cwd: APP, timeout: timeoutMs, maxBuffer: 8 << 20 }, (e, so, se) => {
      const out = String(so || '') + String(se || '');
      const m = out.match(/(\d+) passed, (\d+) failed, (\d+) files/);
      res({ ok: !e && !!m && Number(m[2]) === 0 && Number(m[1]) > 0, code: e ? (e.code ?? 1) : 0, out, passed: m ? Number(m[1]) : 0, failed: m ? Number(m[2]) : null, ms: Date.now() - started });
    });
  });
}

export async function evalsTool(a = {}) {
  const action = String(a.action || 'list');
  if (action === 'list') {
    const h = readHist();
    const last = h.runs[h.runs.length - 1];
    return 'evals (' + SUITE.length + '):\n' + SUITE.map(([n, d]) => '- ' + n + ': ' + d).join('\n') + (last ? '\nlast run ' + last.at + ': ' + last.passed + ' passed, ' + last.failed + ' failed' : '\nno eval run recorded yet');
  }
  if (action === 'run') {
    const name = String(a.name || '').trim();
    if (!name) {
      const results = [];
      for (const [n] of SUITE) results.push([n, await runOne(n)]);
      const failed = results.filter(([, r]) => !r.ok);
      const summary = { at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, items: results.map(([n, r]) => ({ name: n, ok: r.ok, ms: r.ms, failed: r.failed })) };
      const h = readHist(); h.runs.push(summary); if (h.runs.length > 50) h.runs = h.runs.slice(-50); writeHist(h);
      return 'evals: ' + summary.passed + '/' + results.length + ' ok' + (failed.length ? '\nfailed: ' + failed.map(([n]) => n).join(', ') : '') + '\n' + results.map(([n, r]) => '- ' + (r.ok ? 'ok  ' : 'FAIL') + ' ' + n + ' (' + r.ms + 'ms' + (r.failed != null ? ', ' + r.failed + ' failed' : '') + ')').join('\n');
    }
    const known = SUITE.find(([n]) => n === name || name.startsWith(n));
    if (!known) return 'error: no eval called ' + name + '. Known: ' + SUITE.map(([n]) => n).join(', ');
    const r = await runOne(known[0]);
    const h = readHist(); h.runs.push({ at: new Date().toISOString(), name: known[0], passed: r.passed, failed: r.failed, ok: r.ok }); if (h.runs.length > 50) h.runs = h.runs.slice(-50); writeHist(h);
    const tail = r.out.trim().split('\n').slice(-8).join('\n');
    return 'eval ' + known[0] + ': ' + (r.ok ? 'ok' : 'FAIL') + ' (' + r.passed + ' passed, ' + r.failed + ' failed, ' + r.ms + 'ms)\n' + tail;
  }
  if (action === 'history') {
    const h = readHist();
    if (!h.runs.length) return 'no eval run recorded yet';
    return 'eval history (last ' + h.runs.length + '):\n' + h.runs.slice(-10).map((r) => '- ' + r.at + ' ' + (r.name || 'suite') + ': ' + r.passed + ' passed, ' + r.failed + ' failed').join('\n');
  }
  return 'error: action is list, run or history.';
}

export const TOOLS_EVALS = [{
  type: 'function',
  function: {
    name: 'evals',
    description: 'Run the repo\'s own evals (test files) as a check on the work: list the suite, run one eval or the whole suite in child processes, and read the recorded history. Use it after a change instead of assuming nothing broke.',
    parameters: { type: 'object', properties: { action: { type: 'string' }, name: { type: 'string' } }, required: ['action'] },
  },
}];
export const EVALS_NAMES = new Set(TOOLS_EVALS.map((t) => t.function.name));
