// Retrieval with a rerank step. A plain grep returns lines in file order; this splits the tree into
// chunks, scores every chunk with BM25 over the query terms, then reranks the top of that list with
// signals a bag of words cannot see: an exact phrase hit, the query terms sitting close together, and a
// filename that matches. The answer is a short list with the reason each chunk is there.
import fs from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['node_modules', '.git', '.cache', '.next', 'dist', 'build', 'coverage', '.venv', 'venv', '__pycache__', 'work', 'tmp']);
const TEXT = /\.(md|txt|js|mjs|cjs|ts|tsx|jsx|py|go|rs|rb|java|kt|json|yml|yaml|toml|sh|css|html|sql)$/i;
const MAX_FILE = 512 * 1024;
const CHUNK_LINES = 14;

const terms = (q) => String(q || '').toLowerCase().match(/[a-z0-9_]{2,}/g) || [];

function collect(root, sub, glob) {
  const base = path.resolve(root, String(sub || '.'));
  if (base !== path.resolve(root) && !base.startsWith(path.resolve(root) + path.sep)) throw new Error('path outside work dir');
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 8 || out.length > 3000) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      if (!TEXT.test(e.name)) continue;
      if (glob && !full.includes(String(glob).replace(/\*/g, ''))) continue;
      out.push(full);
    }
  };
  const st = fs.existsSync(base) ? fs.statSync(base) : null;
  if (st && st.isFile()) out.push(base);
  else walk(base, 0);
  return out;
}

export function chunkFile(full) {
  let text = '';
  try { const s = fs.statSync(full); if (s.size > MAX_FILE) return []; text = fs.readFileSync(full, 'utf8'); } catch { return []; }
  if (text.includes('\u0000')) return [];
  const lines = text.split('\n');
  const chunks = [];
  for (let i = 0; i < lines.length; i += CHUNK_LINES) {
    const body = lines.slice(i, i + CHUNK_LINES).join('\n').trim();
    if (!body) continue;
    chunks.push({ start: i + 1, body });
  }
  return chunks;
}

export function rank(root, query, opts = {}) {
  const q = String(query || '').trim();
  if (!q) return { error: 'give a query' };
  const qTerms = [...new Set(terms(q))];
  if (!qTerms.length) return { error: 'the query has no searchable words' };
  const files = collect(root, opts.path, opts.glob);
  const chunks = [];
  for (const f of files) {
    const rel = path.relative(path.resolve(root), f).split(path.sep).join('/');
    for (const c of chunkFile(f)) chunks.push({ file: rel, start: c.start, body: c.body });
  }
  if (!chunks.length) return { hits: [], scanned: 0, files: files.length };
  const N = chunks.length;
  const df = new Map();
  const toks = chunks.map((c) => c.body.toLowerCase().match(/[a-z0-9_]{2,}/g) || []);
  const avgLen = toks.reduce((a, t) => a + t.length, 0) / N || 1;
  for (const t of qTerms) df.set(t, chunks.reduce((n, _c, i) => n + (toks[i].includes(t) ? 1 : 0), 0));
  const k1 = 1.5, b = 0.75;
  const scored = chunks.map((c, i) => {
    const tf = new Map();
    for (const w of toks[i]) tf.set(w, (tf.get(w) || 0) + 1);
    let bm25 = 0;
    for (const t of qTerms) {
      const f = tf.get(t) || 0;
      if (!f) continue;
      const idf = Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
      bm25 += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (toks[i].length / avgLen))));
    }
    return { ...c, bm25 };
  });
  const top = scored.sort((x, y) => y.bm25 - x.bm25).slice(0, Math.max(20, Number(opts.candidates) || 40));
  // rerank: phrase, proximity, filename
  const phrase = q.toLowerCase().replace(/\s+/g, ' ');
  const reranked = top.map((c) => {
    const low = c.body.toLowerCase();
    const hits = qTerms.filter((t) => low.includes(t));
    const exact = low.includes(phrase) ? 1 : 0;
    let best = Infinity;
    const pos = qTerms.map((t) => low.indexOf(t)).filter((i) => i >= 0).sort((a, b2) => a - b2);
    for (let i = 1; i < pos.length; i++) best = Math.min(best, pos[i] - pos[i - 1]);
    const near = qTerms.length > 1 && pos.length > 1 && best <= 80 ? 1 / Math.max(best, 1) : 0;
    const nameHit = qTerms.filter((t) => c.file.toLowerCase().includes(t)).length / qTerms.length;
    const score = c.bm25 + exact * 2.5 + near * 1.5 + nameHit * 1.2;
    const why = [hits.length + '/' + qTerms.length + ' terms'];
    if (exact) why.push('exact phrase');
    if (near) why.push('terms close together');
    if (nameHit) why.push('filename match');
    return { ...c, score, why: why.join(', ') };
  }).sort((a, b2) => b2.score - a.score);
  const limit = Math.max(1, Math.min(Number(opts.limit) || 8, 25));
  return { hits: reranked.filter((h) => h.score > 0).slice(0, limit), scanned: N, files: files.length };
}

export async function rerankTool(a = {}, ctx = {}) {
  const root = ctx.root || '.';
  let r;
  try { r = rank(root, a.query || a.q, { path: a.path, glob: a.glob, limit: a.limit, candidates: a.candidates }); } catch (e) { return 'error: ' + e.message; }
  if (r.error) return 'error: ' + r.error;
  if (!r.hits.length) return 'no chunk scored above zero for ' + JSON.stringify(String(a.query || '')) + ' (' + r.scanned + ' chunks in ' + r.files + ' files)';
  const lines = r.hits.map((h, i) => (i + 1) + '. ' + h.file + ':' + h.start + '  [' + h.why + ', score ' + h.score.toFixed(2) + ']\n' + h.body.split('\n').slice(0, 6).map((l) => '   ' + l.slice(0, 180)).join('\n'));
  return 'top ' + r.hits.length + ' of ' + r.scanned + ' chunks (' + r.files + ' files):\n' + lines.join('\n');
}

export const TOOLS_RERANK = [{
  type: 'function',
  function: {
    name: 'search_ranked',
    description: 'Retrieval with reranking: split the work dir into chunks, score them with BM25 for the query, then rerank by exact phrase, term proximity and filename match. Returns the best chunks with file, line and the reason each one is there. Use it instead of grep when the question is "where is this explained".',
    parameters: { type: 'object', properties: { query: { type: 'string' }, path: { type: 'string' }, glob: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
  },
}];
export const RERANK_NAMES = new Set(TOOLS_RERANK.map((t) => t.function.name));
