// Issue to patch, the first step: given a bug report and a tree, say where the work is before anyone edits
// anything. It ranks the chunks that match the report, lists the files that matter, and runs the project's
// own tests to get a baseline - so "fixed" later has something to be compared against.
import path from 'node:path';
import { rank } from './rerank.js';
import { detect, testLoop } from './quality.js';

export async function issueScan(a = {}, ctx = {}) {
  const issue = String(a.issue || a.text || '').trim();
  if (!issue) return 'error: give the issue text (what is wrong, and where it was seen).';
  const root = ctx.root || '.';
  let r;
  try { r = rank(root, issue, { path: a.path, limit: Math.max(1, Math.min(Number(a.limit) || 8, 15)) }); } catch (e) { return 'error: ' + e.message; }
  if (r.error) return 'error: ' + r.error;
  const lines = [];
  lines.push('issue scan: "' + issue.slice(0, 160) + '"');
  lines.push(r.hits.length ? 'most likely places (' + r.hits.length + ' of ' + r.scanned + ' chunks):' : 'nothing in the tree matched the report (' + r.scanned + ' chunks in ' + r.files + ' files)');
  for (const h of r.hits) lines.push('- ' + h.file + ':' + h.start + '  [' + h.why + ', score ' + h.score.toFixed(2) + ']');
  const files = [...new Set(r.hits.map((h) => h.file))].slice(0, 6);
  if (files.length) lines.push('\nfiles to read first: ' + files.join(', '));
  // Baseline: the project's own tests, so a later "fixed" has something to compare against.
  const cmd = detect(path.resolve(root, a.path || '.'), 'test');
  if (cmd) {
    const out = await testLoop({ path: a.path }, ctx);
    lines.push('\nbaseline tests (' + cmd + '): ' + String(out).split('\n')[0]);
    const fails = String(out).split('\n').filter((l) => /error|fail|✗|✖/i.test(l)).slice(0, 6);
    if (fails.length) lines.push('failing lines:\n  ' + fails.join('\n  '));
  } else {
    lines.push('\nbaseline tests: no test command found in this tree, so there is nothing to compare against later');
  }
  lines.push('\nnext: read the files above, write the failing case as a test first if there is no baseline, then patch the smallest thing that turns it green, then run test_run again.');
  return lines.join('\n');
}

export const TOOLS_ISSUE = [{
  type: 'function',
  function: {
    name: 'issue_scan',
    description: 'Start an issue-to-patch flow: rank the places in the tree that match a bug report, name the files to read first, and run the project\'s tests for a baseline. Nothing is edited.',
    parameters: { type: 'object', properties: { issue: { type: 'string' }, path: { type: 'string' }, limit: { type: 'number' } }, required: ['issue'] },
  },
}];
export const ISSUE_NAMES = new Set(TOOLS_ISSUE.map((t) => t.function.name));
