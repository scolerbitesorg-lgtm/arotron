// Lint and test loops. After an edit the useful next step is not "looks good" but the project's own
// linter and test runner saying so. Both tools detect the project from its files, run a fixed command
// with no shell in between, and hand back the exit code and the errors - capped, never rewritten.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const run = (file, args, cwd, ms = 120000) => new Promise((res) => {
  execFile(file, args, { cwd, timeout: ms, maxBuffer: 4 << 20, env: { ...process.env, CI: '1', NO_COLOR: '1' } }, (e, so, se) => {
    const out = String(so || '') + String(se || '');
    res({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out, killed: !!e?.killed });
  });
});

const has = (dir, f) => { try { return fs.existsSync(path.join(dir, f)); } catch { return false; } };
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };

// The commands this tool will run. Nothing else: a model-supplied string is matched against this list,
// never handed to a shell.
const ALLOWED = [
  ['npm', ['run', 'lint']], ['npm', ['test']], ['npm', ['run', 'test']],
  ['npx', ['--no-install', 'eslint', '.']], ['node', ['--test']],
  ['ruff', ['check', '.']], ['python3', ['-m', 'pytest', '-q']], ['python3', ['-m', 'flake8', '.']],
  ['go', ['vet', './...']], ['go', ['test', './...']],
  ['cargo', ['clippy', '--quiet']], ['cargo', ['test', '--quiet']],
];
const key = (file, args) => file + ' ' + args.join(' ');
const allowed = new Map(ALLOWED.map(([f, a]) => [key(f, a), [f, a]]));

export function detect(dir, kind) {
  const pkg = read(dir, 'package.json');
  if (pkg) {
    let scripts = {};
    try { scripts = JSON.parse(pkg).scripts || {}; } catch {}
    if (kind === 'lint' && (scripts.lint || scripts.eslint)) return key('npm', scripts.lint ? ['run', 'lint'] : ['run', 'eslint']);
    if (kind === 'test' && scripts.test) return key('npm', ['test']);
  }
  if (kind === 'lint') {
    if (has(dir, 'pyproject.toml') || has(dir, 'setup.cfg') || has(dir, 'ruff.toml')) return key('ruff', ['check', '.']);
    if (has(dir, 'go.mod')) return key('go', ['vet', './...']);
    if (has(dir, 'Cargo.toml')) return key('cargo', ['clippy', '--quiet']);
    // deliberately no node --test here: that is the test suite, and calling it a lint would run the
    // whole suite on a "lint" request (it took over two minutes on this repo).
  } else {
    if (has(dir, 'pyproject.toml') || has(dir, 'pytest.ini') || has(dir, 'tox.ini')) return key('python3', ['-m', 'pytest', '-q']);
    if (has(dir, 'go.mod')) return key('go', ['test', './...']);
    if (has(dir, 'Cargo.toml')) return key('cargo', ['test', '--quiet']);
    if (fs.existsSync(path.join(dir, 'test')) && fs.readdirSync(path.join(dir, 'test')).some((f) => f.endsWith('.mjs'))) return key('node', ['--test']);
  }
  return null;
}

const inside = (root, p) => {
  const base = path.resolve(String(root || '.'));
  const f = path.resolve(base, String(p || '.'));
  if (f !== base && !f.startsWith(base + path.sep)) throw new Error('path outside work dir');
  return f;
};

async function loop(kind, a = {}, ctx = {}) {
  let dir = '';
  try { dir = inside(ctx.root || '.', a.path || '.'); } catch (e) { return 'error: ' + e.message; }
  const chosen = a.cmd ? String(a.cmd).trim() : detect(dir, kind);
  if (!chosen) return 'error: no ' + kind + ' command found in ' + dir + ' (looked at package.json scripts, pyproject/setup.cfg/ruff.toml, go.mod, Cargo.toml, test/*.mjs). Pass cmd with one of: ' + [...allowed.keys()].join(' | ');
  const argv = allowed.get(chosen.replace(/\s+/g, ' '));
  if (!argv) return 'error: refused: "' + chosen + '" is not one of the commands this tool runs. Allowed: ' + [...allowed.keys()].join(' | ');
  const r = await run(argv[0], argv[1], dir);
  const head = kind + ' (' + argv[0] + ' ' + argv[1].join(' ') + ') in ' + (path.relative(path.resolve(ctx.root || '.'), dir) || '.') + ': exit ' + r.code + (r.killed ? ' (timeout)' : '');
  const body = r.out.trim();
  if (!body) return head + '\nnothing printed' + (r.code === 0 ? ' - clean' : ' - but the exit code is not 0, so treat it as failed');
  const lines = body.split('\n');
  const bad = lines.filter((l) => /\b(error|Error|ERROR|warning|Warning|failed|FAIL|✗|✖)\b/.test(l)).slice(0, 40);
  const shown = (bad.length ? bad : lines.slice(-30)).join('\n');
  return head + '\n' + shown.slice(0, 5000) + (body.length > 5000 ? '\n... output capped' : '');
}


// Watch mode (aider's --watch): for a bounded number of seconds, watch a directory and re-run the
// project's tests whenever a file changes. It is bounded on purpose - a watcher that never ends is a
// process nobody remembers starting.
export async function watchRun(a = {}, ctx = {}) {
  let dir = '';
  try { dir = inside(ctx.root || '.', a.path || '.'); } catch (e) { return 'error: ' + e.message; }
  const seconds = Math.max(5, Math.min(Number(a.seconds) || 60, 600));
  const kind = String(a.kind || 'test').toLowerCase() === 'lint' ? 'lint' : 'test';
  const cmd = detect(dir, kind);
  if (!cmd) return 'error: no ' + kind + ' command found in ' + dir + ', so there is nothing to re-run on a change';
  const started = Date.now();
  const runs = [];
  let timer = null;
  let watcher = null;
  const fire = async (why) => {
    if (Date.now() - started > seconds * 1000) return;
    const r = await loop(kind, { path: a.path || '.', cmd }, ctx);
    runs.push({ why, at: Math.round((Date.now() - started) / 100) / 10, line: String(r).split('\n')[0] });
  };
  await fire('start');
  try {
    watcher = fs.watch(dir, { recursive: true }, () => { if (timer) clearTimeout(timer); timer = setTimeout(() => fire('change'), 400); });
  } catch (e) {
    return 'error: cannot watch ' + dir + ': ' + e.message;
  }
  await new Promise((res) => setTimeout(res, seconds * 1000));
  if (timer) clearTimeout(timer);
  try { watcher.close(); } catch {}
  const head = 'watched ' + dir + ' for ' + seconds + 's (' + kind + ': ' + cmd + '), ' + runs.length + ' run(s)';
  return head + '\n' + runs.map((r) => '- ' + r.at + 's (' + r.why + '): ' + r.line).join('\n') + '\nThe watcher has stopped; nothing is left running.';
}

export const lintLoop = (a, ctx) => loop('lint', a, ctx);
export const testLoop = (a, ctx) => loop('test', a, ctx);

const SCHEMA = {
  type: 'object',
  properties: { path: { type: 'string' }, cmd: { type: 'string' } },
  required: [],
};
export const TOOLS_QUALITY = [
  { type: 'function', function: { name: 'lint_run', description: 'Run the project\'s linter after an edit and return its exit code plus the error lines. Detects npm run lint, ruff, go vet, cargo clippy or node --test from the files present; cmd must be one of the commands it knows.', parameters: SCHEMA } },
  { type: 'function', function: { name: 'watch_run', description: 'Watch a project directory for a bounded number of seconds and re-run its tests (or its linter) whenever a file changes; returns every run with its exit line and then stops. Nothing is left running afterwards.', parameters: { type: 'object', properties: { path: { type: 'string' }, seconds: { type: 'number' }, kind: { type: 'string' } }, required: [] } } },
  { type: 'function', function: { name: 'test_run', description: 'Run the project\'s tests after an edit and return the exit code plus the failing lines. Detects npm test, pytest, go test, cargo test or node --test; cmd must be one of the commands it knows.', parameters: SCHEMA } },
];
export const QUALITY_NAMES = new Set(TOOLS_QUALITY.map((t) => t.function.name));
