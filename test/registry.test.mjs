// One registry, one dispatch: every tool the model is offered must be reachable, and every route must
// point at a tool that is really offered. The tool list is assembled from the module tables in agent.js;
// the dispatcher is a chain of name-set branches. Nothing used to check that the two agree, so a tool
// could be listed and answer "unknown tool", or a branch could sit there routing a name nobody sees.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// a clean data dir, because agent.js loads plugins from <data>/plugins at import time
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-registry-'));
fs.mkdirSync(path.join(tmp, 'plugins'), { recursive: true });
process.env.HUB_DATA = tmp;
const { TOOLS } = await import('../agent.js');

const TABLES = [
  ['tools2', 'T2NAMES'], ['tools3', 'T3NAMES'], ['tools4', 'T4NAMES'], ['devtools', 'T5NAMES'],
  ['quick', 'QUICKNAMES'], ['codeloop', 'CODENAMES'], ['subagents', 'SUBNAMES'], ['stategraph', 'GRAPHNAMES'],
  ['actlayer', 'ACTNAMES'], ['crew', 'CREWNAMES'], ['clitools', 'CLINAMES'], ['tempmail', 'TMNAMES'],
  ['skills', 'SKILL_TOOL_NAMES'], ['memory', 'MEMORY_TOOL_NAMES'], ['scheduler', 'SCHEDULE_TOOL_NAMES'],
  ['editfile', 'PATCH_TOOL_NAMES'], ['args', 'ARGS_TOOL_NAMES'], ['searchfiles', 'SEARCH_TOOL_NAMES'],
  ['clarify', 'CLARIFY_TOOL_NAMES'], ['catalog', 'CATALOG_TOOL_NAMES'], ['deferral', 'DEFER_TOOL_NAMES'],
  ['kanban', 'KANBAN_TOOL_NAMES'], ['capabilities', 'CAPABILITY_TOOL_NAMES'], ['vaultfill', 'VAULT_TOOL_NAMES'],
  ['discord', 'DISCORD_TOOL_NAMES'], ['officefiles', 'OFFICE_TOOL_NAMES'], ['mediaedit', 'MEDIA_EDIT_TOOL_NAMES'],
  ['farm', 'FARM_TOOL_NAMES'], ['privacy', 'PRIVACY_NAMES'], ['repomap', 'REPOMAP_NAMES'], ['quality', 'QUALITY_NAMES'], ['egress', 'EGRESS_NAMES'], ['skillaudit', 'SKILLAUDIT_NAMES'], ['evals', 'EVALS_NAMES'], ['rerank', 'RERANK_NAMES'], ['planmode', 'PLANMODE_NAMES'], ['extract', 'EXTRACT_NAMES'], ['issueflow', 'ISSUE_NAMES'], ['mail', 'MAIL_TOOL_NAMES'], ['whatsapp', 'WHATSAPP_TOOL_NAMES'],
  ['users', 'USER_TOOL_NAMES'], ['extend', 'EXT_NAMES'],
];
// The branches in the dispatcher that are written out by name instead of coming from a table.
const BUILTIN = ['list_dir', 'read_file', 'write_file', 'run_shell', 'read_page', 'submit_form', 'http_get',
  'delegate', 'finish', 'tabs', 'upload_file_to_page', 'live_view', 'obscura_fetch', 'browse_look', 'ask_expert', 'voice_turn'];
const PREFIX = ['browser_']; // name.startsWith('browser_') -> browserTool

const names = TOOLS.map((t) => t.function.name);
const routed = new Set(BUILTIN);
for (const [file, exp] of TABLES) {
  const M = await import('../' + file + '.js');
  const set = M[exp];
  assert.ok(set, file + ' does not export ' + exp);
  for (const n of set) routed.add(n);
}
const isRouted = (n) => routed.has(n) || PREFIX.some((p) => n.startsWith(p));
const t = (name, fn) => { try { fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

t('no tool is offered without a route', () => {
  const dead = names.filter((n) => !isRouted(n));
  assert.deepEqual(dead, [], 'offered but unroutable: ' + dead.join(', '));
});
t('no route points at a tool that is not offered', () => {
  const offered = new Set(names);
  const ghosts = [...routed].filter((n) => !offered.has(n) && !PREFIX.some((p) => n.startsWith(p)));
  assert.deepEqual(ghosts, [], 'routed but never offered: ' + ghosts.join(', '));
});
t('no name is listed twice', () => {
  const seen = new Map();
  const dup = [];
  for (const n of names) { if (seen.has(n)) dup.push(n); seen.set(n, 1); }
  assert.deepEqual(dup, [], 'listed twice: ' + dup.join(', '));
});
t('every tool carries a usable schema', () => {
  for (const t2 of TOOLS) {
    const f = t2.function;
    assert.equal(t2.type, 'function', f.name + ' is not a function tool');
    assert.ok(f.name && /^[a-z0-9_]+$/.test(f.name), 'bad name: ' + f.name);
    assert.ok(f.description && f.description.length > 8, f.name + ' has no real description');
    assert.equal(f.parameters.type, 'object', f.name + ' has no object schema');
  }
});
console.log('\nregistry: ' + names.length + ' tools, ' + routed.size + ' named routes');
