// Repo map: a compact outline of a code tree - every file with the symbols it defines and the line they
// start on - so the model can see the shape of a project before it reads a single file. Built to stay
// small: the map is capped by characters, and a file that defines nothing is one line with its size.
import fs from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.cache', 'coverage', '.next', 'vendor', 'work', 'tmp', '.venv', 'venv', '__pycache__']);
const CODE = /\.(mjs|cjs|js|jsx|ts|tsx|py|go|rs|rb|java|kt|php|sh|css|html|sql)$/i;
const MAX_FILE = 400 * 1024;
const MAX_FILES = 400;

// One regex per language family, each capturing the name of a top-level definition.
const SYMBOLS = [
  ['js', /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function)/, /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/, /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?[A-Za-z_$][\w$]*\s*=>/],
  ['py', /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, /^\s*class\s+([A-Za-z_]\w*)/],
  ['go', /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, /^type\s+([A-Za-z_]\w*)/],
  ['other', /^\s*(?:pub\s+)?fn\s+([A-Za-z_]\w*)/, /^\s*(?:public\s+)?(?:class|interface|enum)\s+([A-Za-z_]\w*)/],
];

const symsFor = (ext, line) => {
  const fam = /^\.(mjs|cjs|js|jsx|ts|tsx)$/i.test(ext) ? 'js' : /^\.py$/i.test(ext) ? 'py' : /^\.go$/i.test(ext) ? 'go' : 'other';
  for (const re of SYMBOLS.find((s) => s[0] === fam).slice(1)) {
    const m = line.match(re);
    if (m) return m[1];
  }
  return null;
};

export function mapTree(root, opts = {}) {
  const base = path.resolve(String(root || '.'));
  const cap = Number(opts.max_chars || 12000);
  const out = [];
  let files = 0, bytes = 0, truncated = false;
  const walk = (dir, depth) => {
    if (truncated || depth > 8) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const e of entries) {
      if (truncated) return;
      if (e.name.startsWith('.') && e.name !== '.env.example') continue;
      if (SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(base, full);
      if (e.isDirectory()) { out.push(rel + '/'); walk(full, depth + 1); continue; }
      if (!CODE.test(e.name)) continue;
      if (++files > MAX_FILES) { truncated = true; out.push('... more files (cap ' + MAX_FILES + ')'); return; }
      let st = null;
      try { st = fs.statSync(full); } catch { continue; }
      if (st.size > MAX_FILE) { out.push(rel + ' (' + Math.round(st.size / 1024) + ' KB, too big to scan)'); continue; }
      let text = '';
      try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
      bytes += text.length;
      const lines = text.split('\n');
      const defs = [];
      for (let i = 0; i < lines.length; i++) {
        const name = symsFor(path.extname(e.name), lines[i]);
        if (name && !defs.some((d) => d.name === name)) defs.push({ name, line: i + 1 });
      }
      if (!defs.length) out.push(rel + ' (' + lines.length + ' lines, no top-level definitions)');
      else out.push(rel + ': ' + defs.map((d) => d.name + '@' + d.line).join(', '));
      if (out.join('\n').length > cap) { truncated = true; out.push('... cut at the ' + cap + ' character cap'); return; }
    }
  };
  walk(base, 0);
  const text = out.join('\n');
  return { text, files, bytes, truncated, lines: text.split('\n').length };
}

export async function repoMapTool(a = {}) {
  const root = String(a.path || a.root || '.');
  try {
    if (!fs.existsSync(root)) return 'error: no such directory: ' + root;
  } catch (e) { return 'error: ' + e.message; }
  const m = mapTree(root, { max_chars: a.max_chars });
  if (!m.files) return 'repo_map: no code files under ' + root + ' (looked for js/ts/py/go/rs/rb/java/kt/php/sh/css/html/sql, skipped node_modules, .git, dist, build, work)';
  return 'repo map of ' + root + ': ' + m.files + ' files, ' + m.lines + ' map lines' + (m.truncated ? ' (capped)' : '') + '\n' + m.text;
}

export const TOOLS_REPOMAP = [{
  type: 'function',
  function: {
    name: 'repo_map',
    description: 'Outline a code tree before reading files: every source file with the top-level functions, classes and assignments it defines and the line each starts on. Skips node_modules, .git, dist, build and work, caps big files and the total size.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, max_chars: { type: 'number' } }, required: [] },
  },
}];
export const REPOMAP_NAMES = new Set(TOOLS_REPOMAP.map((t) => t.function.name));
