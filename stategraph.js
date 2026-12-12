// A small state graph: named nodes, edges, shared state, and a checkpoint after every node so a flow that
// dies can resume where it stopped instead of starting over. The behaviour is a port of the state-graph
// pattern (MIT, see THIRD-PARTY-NOTICES.md); no package is vendored and the upstream name appears nowhere
// in the product.
//
// What a checkpoint guarantees: the last completed node and the state after it are on disk. A node that was
// running when the process died is re-run on resume, so nodes must be safe to run twice (that is stated in
// the tool description too, so the model knows).
import fs from 'node:fs';
import path from 'node:path';

const dirOf = (root, runId) => path.join(root, '.graphs', String(runId || '').replace(/[^\w.-]/g, '_'));
const statePath = (root, runId) => path.join(dirOf(root, runId), 'state.json');

export function saveCheckpoint(root, runId, cp) {
  fs.mkdirSync(dirOf(root, runId), { recursive: true });
  fs.writeFileSync(statePath(root, runId), JSON.stringify(cp, null, 2));
  return cp;
}

export function loadCheckpoint(root, runId) {
  try { return JSON.parse(fs.readFileSync(statePath(root, runId), 'utf8')); } catch { return null; }
}

const graphs = new Map();
export function defineGraph(name, def) {
  const nodes = def && def.nodes ? def.nodes : {};
  const names = Object.keys(nodes);
  if (!names.length) return { error: 'a graph needs at least one node' };
  if (def.entry && !nodes[def.entry]) return { error: 'entry node ' + def.entry + ' does not exist' };
  for (const [n, node] of Object.entries(nodes)) {
    if (node.graph && String(node.graph) === String(name)) return { error: 'node ' + n + ' points at its own graph, which would never end' };
    const next = node.next;
    if (next && typeof next === 'string' && !nodes[next] && next !== 'end') return { error: 'node ' + n + ' points at ' + next + ', which does not exist' };
    if (next && typeof next !== 'string' && typeof next !== 'function') return { error: 'node ' + n + ' has a next that is neither a node name nor a function' };
  }
  // ...def spreads after entry, so entry is set last: otherwise a flow defined without an explicit
  // entry got entry undefined and ran 0 nodes (found by running a defined flow, not by reading it).
  const g = { name, ...def, nodes, entry: def.entry || names[0] };
  graphs.set(name, g);
  return { graph: g, names };
}
export const listGraphs = () => [...graphs.keys()];
export const getGraph = (name) => graphs.get(String(name)) || null;

// One node, then decide where to go. The node gets (state, {node, runId, root}) and returns a partial state.
async function stepNode(g, name, state, ctx) {
  const node = g.nodes[name];
  // A node may be another graph: its state is the parent's state, and what it returns is merged back.
  // That is the nested-subgraph idea, kept to one rule so it cannot recurse into itself by accident.
  if (node && node.graph) {
    const inner = String(node.graph);
    if (inner === g.name) throw new Error('node ' + name + ' points at its own graph (' + inner + '), which would never end');
    if (!getGraph(inner)) throw new Error('node ' + name + ' points at graph ' + inner + ', which is not defined');
    const sub = await runGraph(inner, { input: state, root: ctx.root, maxNodes: Number(node.maxNodes) || 20, depth: (ctx.depth || 0) + 1 });
    if (!sub.ok) throw new Error('subgraph ' + inner + ' failed: ' + String(sub.error || '').slice(0, 200));
    let next = node.next;
    const nextState = { ...state, ...(sub.state || {}) };
    if (typeof next === 'function') next = await next(nextState, ctx);
    if (next === undefined || next === null) next = 'end';
    return { state: nextState, next, sub: sub.runId };
  }
  if (!node || typeof node.run !== 'function') throw new Error('node ' + name + ' has no run function');
  const partial = await node.run(state, ctx);
  const nextState = { ...state, ...(partial && typeof partial === 'object' ? partial : {}) };
  let next = node.next;
  if (typeof next === 'function') next = await next(nextState, ctx);
  if (next === undefined || next === null) next = 'end';
  return { state: nextState, next };
}

// Run (or resume) until the graph ends or a node throws. Every completed node is checkpointed first.
export async function runGraph(name, { input = {}, runId, root = process.cwd(), resume = false, maxNodes = 40, depth = 0 } = {}) {
  // Two flows that point at each other would otherwise recurse until the stack dies; the depth is
  // carried down instead, so a cycle is a named error rather than a crash.
  if (depth > 4) return { ok: false, error: 'subgraph nesting deeper than 5 levels (at ' + name + '), check for two flows that point at each other' };
  const g = getGraph(name);
  if (!g) return { ok: false, error: 'no graph called ' + name + ' (have: ' + (listGraphs().join(', ') || 'none') + ')' };
  const id = runId || (name + '-' + Date.now().toString(36));
  let cp = resume ? loadCheckpoint(root, id) : null;
  let state = cp ? cp.state : { ...input };
  let at = cp ? cp.next : g.entry;
  const trace = [];
  let guard = 0;
  while (at && at !== 'end') {
    if (++guard > maxNodes) { const e = { ok: false, error: 'stopped after ' + maxNodes + ' nodes', runId: id, state, at }; return e; }
    try {
      const { state: nextState, next } = await stepNode(g, at, state, { node: at, runId: id, root, depth });
      state = nextState;
      cp = saveCheckpoint(root, id, { runId: id, graph: name, done: next === 'end', at, next, state, at_time: new Date().toISOString(), trace: [...(cp ? cp.trace || [] : []), at].slice(-50) });
      trace.push(at);
      at = next;
    } catch (e) {
      // the checkpoint keeps the last completed node, so a resume does not repeat what already worked
      const err = String(e && e.message ? e.message : e).slice(0, 400);
      saveCheckpoint(root, id, { ...(cp || { runId: id, graph: name, state, trace }), at, error: err, at_time: new Date().toISOString() });
      return { ok: false, error: 'node ' + at + ' failed: ' + err, runId: id, state, at };
    }
  }
  saveCheckpoint(root, id, { runId: id, graph: name, done: true, next: 'end', state, at_time: new Date().toISOString(), trace });
  return { ok: true, runId: id, state, trace };
}

export function graphStatus(runId, { root = process.cwd() } = {}) {
  const cp = loadCheckpoint(root, runId);
  if (!cp) return 'error: no run called ' + String(runId).slice(0, 40);
  return 'run ' + cp.runId + ' (' + cp.graph + '): ' + (cp.done ? 'done' : cp.error ? 'stopped at ' + cp.at + ' with: ' + cp.error : 'at node ' + cp.at + ', next ' + cp.next) + '\ncompleted nodes: ' + (cp.trace || []).join(' -> ');
}

// ---- flows a live turn can define ----
// The model cannot hand us functions, so a defined flow is declarative: a node either changes state
// (set / from / inc / append) or points at another flow. Nothing from the model is executed as code.
const pick = (state, p) => {
  const parts = String(p || '').split('.').filter(Boolean);
  let v = state;
  for (const k of parts) { if (v && typeof v === 'object' && k in v) v = v[k]; else return undefined; }
  return v;
};

function compileNode(name, spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('node ' + name + ' must be an object');
  const ops = ['set', 'from', 'inc', 'append'].filter((k) => spec[k] !== undefined);
  if (spec.graph !== undefined) {
    if (ops.length) throw new Error('node ' + name + ' cannot both point at a flow and change state');
    return { graph: String(spec.graph), next: spec.next, maxNodes: spec.maxNodes };
  }
  if (!ops.length) throw new Error('node ' + name + ' does nothing: give it set, from, inc, append or graph');
  for (const k of ops) if (!spec[k] || typeof spec[k] !== 'object' || Array.isArray(spec[k])) throw new Error('node ' + name + ' has a ' + k + ' that is not an object of key -> value');
  return {
    next: spec.next,
    run: (state) => {
      const out = {};
      for (const [k, v] of Object.entries(spec.set || {})) out[k] = v;
      for (const [k, p] of Object.entries(spec.from || {})) out[k] = pick(state, p);
      for (const [k, n] of Object.entries(spec.inc || {})) out[k] = (Number(state[k]) || 0) + (Number(n) || 0);
      for (const [k, v] of Object.entries(spec.append || {})) {
        const cur = Array.isArray(state[k]) ? state[k] : [];
        out[k] = cur.concat([typeof v === 'string' && v.startsWith('$') ? pick(state, v.slice(1)) : v]);
      }
      return out;
    },
  };
}

const defsPath = (root) => path.join(root, '.graphs', 'defs.json');
const readDefs = (root) => { try { return JSON.parse(fs.readFileSync(defsPath(root), 'utf8')); } catch { return {}; } };

// A defined flow is written next to the run checkpoints, so it survives a restart of the hub.
export function defineFromSpec(name, spec, root) {
  const raw = spec && spec.nodes;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('nodes must be an object of node name -> node');
  const keys = Object.keys(raw);
  if (keys.length > 40) throw new Error('a flow can have at most 40 nodes');
  const nodes = {};
  for (const k of keys) nodes[k] = compileNode(k, raw[k]);
  const r = defineGraph(name, { entry: spec.entry, nodes });
  if (r.error) throw new Error(r.error);
  if (root) { const all = readDefs(root); all[name] = { entry: spec.entry, description: spec.description, nodes: raw }; fs.mkdirSync(path.dirname(defsPath(root)), { recursive: true }); fs.writeFileSync(defsPath(root), JSON.stringify(all, null, 2)); }
  return r;
}

// Called before any graph tool runs, so a flow defined in an earlier turn is there again after a restart.
export function loadDefs(root) {
  const loaded = [];
  for (const [name, spec] of Object.entries(readDefs(root))) {
    if (getGraph(name)) continue;
    try { defineFromSpec(name, spec, null); loaded.push(name); } catch {}
  }
  return loaded;
}

// ---- the tools ----
export async function graphTool(name, a = {}, ctx = {}) {
  const root = ctx.root || process.cwd();
  try {
    loadDefs(root);
    if (name === 'graph_define') {
      const nm = String(a.name || '').trim();
      if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(nm)) return 'error: flow name must be letters, digits, - or _ (1 to 40 chars)';
      const r = defineFromSpec(nm, { nodes: a.nodes, entry: a.entry, description: a.description }, root);
      return 'flow ' + nm + ' defined with nodes ' + r.names.join(', ') + ' (entry ' + r.graph.entry + '). Run it with graph_run.';
    }
    if (name === 'graph_run') {
      const r = await runGraph(String(a.flow || a.graph || ''), { input: a.input || {}, runId: a.run_id, root });
      return r.ok ? 'flow ' + String(a.flow) + ' finished (' + (r.trace || []).length + ' nodes, run ' + r.runId + ')\n' + JSON.stringify(r.state).slice(0, 1500) : 'error: ' + r.error + (r.runId ? ' (run ' + r.runId + ', resume with graph_resume)' : '');
    }
    if (name === 'graph_resume') {
      const cp = loadCheckpoint(root, a.run_id);
      if (!cp) return 'error: no run called ' + String(a.run_id).slice(0, 40);
      if (cp.done) return 'that run already finished at ' + (cp.trace || []).length + ' nodes; nothing to resume';
      const r = await runGraph(cp.graph, { runId: a.run_id, root, resume: true });
      return r.ok ? 'resumed and finished (' + (r.trace || []).length + ' nodes, run ' + r.runId + ')\n' + JSON.stringify(r.state).slice(0, 1500) : 'error: ' + r.error;
    }
    if (name === 'graph_status') return graphStatus(a.run_id, { root });
    if (name === 'graph_list') { const l = listGraphs(); return l.length ? 'flows: ' + l.join(', ') : 'no flows defined yet'; }
    return 'error: unknown tool ' + name;
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}

const g = (name, description, props = {}, required = []) => ({ name, description, parameters: { type: 'object', properties: props, required } });
export const TOOLS_GRAPH = [
  g('graph_define', 'Apna flow (nodes + edges) banao: har node state badalta hai (set / from / inc / append) ya doosre flow ko chalata hai (graph). Koi code nahi chalta, sirf ye paanch cheezein. Flow disk par save hota hai, restart ke baad bhi rehta hai.', { name: { type: 'string' }, nodes: { type: 'object' }, entry: { type: 'string' }, description: { type: 'string' } }, ['name', 'nodes']),
  g('graph_run', 'Ek defined flow (nodes + edges) chalao. Har node ke baad checkpoint banta hai, isliye beech me rukne par bhi kaam dobara shuru nahi hota.', { flow: { type: 'string' }, input: { type: 'object' }, run_id: { type: 'string' } }, ['flow']),
  g('graph_resume', 'Ruka hua flow wahin se chalao jahan ruka tha. Node dobara chal sakta hai, isliye flow ke nodes idempotent hone chahiye.', { run_id: { type: 'string' } }, ['run_id']),
  g('graph_status', 'Kisi run ka checkpoint: kaunsa node, kya error, kaunse node ho gaye.', { run_id: { type: 'string' } }, ['run_id']),
  g('graph_list', 'Defined flows ki list.', {}),
].map((t) => ({ type: 'function', function: t }));
export const GRAPHNAMES = new Set(TOOLS_GRAPH.map((t) => t.function.name));
