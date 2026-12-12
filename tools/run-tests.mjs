// Runs every test file in test/ with plain node and prints one line per file plus a total, so
// `npm test` works on any machine instead of depending on one box's setup.
import { readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';

const dir = path.resolve(process.cwd(), 'test');
const files = readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort();
const only = process.argv[2];
const list = only ? files.filter((f) => f.includes(only)) : files;
let pass = 0, fail = 0;
const failed = [];
for (const f of list) {
  const r = await new Promise((res) => execFile(process.execPath, [path.join(dir, f)], { timeout: 300000, maxBuffer: 8e6 }, (e, so, se) => res({ code: e ? (e.code ?? 1) : 0, out: String(so || '') + String(se || '') })));
  const bad = r.code !== 0 || /^FAIL /m.test(r.out);
  if (bad) {
    fail++; failed.push(f); console.log('FAIL ' + f);
    // print the end of the failing output, where the assertion and its actual/expected values sit
    const all = r.out.trim().split('\n').filter((l) => l.trim());
    const tail = all.slice(-14);
    if (tail.length) console.log('    ' + tail.join('\n    '));
  }
  else { pass++; if (process.env.VERBOSE) console.log('ok   ' + f); }
}
console.log(`\n${pass} passed, ${fail} failed, ${list.length} files`);
if (fail) { console.log('failed: ' + failed.join(' ')); process.exitCode = 1; }
