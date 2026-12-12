// repo_map: the model sees the shape of a tree without reading every file, and the map stays small.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { mapTree, repoMapTool } from '../repomap.js';

const t = (name, fn) => { try { fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-repomap-'));
fs.mkdirSync(path.join(tmp, 'src', 'deep'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'node_modules', 'x'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'src', 'a.js'), 'export function alpha() {}\nexport class Beta {}\nconst gamma = () => 1;\n');
fs.writeFileSync(path.join(tmp, 'src', 'deep', 'b.py'), 'def delta():\n    pass\nclass Epsilon:\n    pass\n');
fs.writeFileSync(path.join(tmp, 'node_modules', 'x', 'junk.js'), 'export function junk() {}\n');
fs.writeFileSync(path.join(tmp, 'README.md'), '# hi\n');
fs.writeFileSync(path.join(tmp, 'src', 'empty.js'), '// nothing here\n');

t('the map names every definition with its line', () => {
  const m = mapTree(tmp);
  assert.ok(/src\/a\.js: alpha@1, Beta@2, gamma@3/.test(m.text), m.text);
  assert.ok(/src\/deep\/b\.py: delta@1, Epsilon@3/.test(m.text), m.text);
});
t('node_modules and non-code files are skipped', () => {
  const m = mapTree(tmp);
  assert.ok(!/node_modules|junk/.test(m.text), m.text);
  assert.ok(!/README/.test(m.text), m.text);
});
t('a file with no definitions says so instead of vanishing', () => {
  const m = mapTree(tmp);
  assert.ok(/src\/empty\.js \(\d+ lines, no top-level definitions\)/.test(m.text), m.text);
});
t('the map is capped by characters', () => {
  const m = mapTree(tmp, { max_chars: 60 });
  assert.ok(m.truncated && m.text.length < 200, 'len=' + m.text.length);
});
t('the tool reports file count and refuses a directory that is not there', async () => {
  const out = await repoMapTool({ path: tmp });
  assert.ok(/repo map of .*: 3 files/.test(out), out.slice(0, 200));
  const bad = await repoMapTool({ path: path.join(tmp, 'nope') });
  assert.ok(/^error: no such directory/.test(bad), bad);
});
