// A crew: roles with their own goal and tools, tasks with dependencies, a manager that hands the work
// out in dependency order and reports only what actually finished.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateCrew, planOrder, saveCrew, loadCrew, listCrews, runCrew, setCrewRunner, crewTool, crewStatus, readMemory, TOOLS_CREW, CREWNAMES } from '../crew.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hub-crew-'));

const CREW = {
  name: 'Invoice Desk',
  manager: 'lead',
  roles: [
    { name: 'lead', goal: 'You hand out the work and check what came back.' },
    { name: 'reader', goal: 'You read the inbox and list the invoices you found.', tools: ['read_file'] },
    { name: 'filer', goal: 'You file each invoice into the right folder.', tools: ['write_file'] },
  ],
  tasks: [
    { id: 'list', description: 'list the invoice emails in the inbox', role: 'reader' },
    { id: 'file', description: 'file each invoice the reader listed', role: 'filer', depends_on: ['list'] },
  ],
};

test('a crew is validated before anything runs', () => {
  assert.ok(validateCrew(CREW).crew, 'the good crew validates');
  assert.match(validateCrew({}).error, /needs a name/);
  assert.match(validateCrew({ name: 'x', roles: [], tasks: [] }).error, /at least one role/);
  assert.match(validateCrew({ name: 'x', roles: [{ name: 'a', goal: 'short' }], tasks: [{ description: 'do it', role: 'a' }] }).error, /goal that says something/);
  const dupRole = validateCrew({ name: 'x', roles: [{ name: 'a', goal: 'a real goal here' }, { name: 'A', goal: 'another real goal' }], tasks: [{ description: 'do it', role: 'a' }] });
  assert.match(dupRole.error, /two roles are called/);
  const noRole = validateCrew({ name: 'x', roles: [{ name: 'a', goal: 'a real goal here' }], tasks: [{ description: 'do it', role: 'ghost' }] });
  assert.match(noRole.error, /role "ghost", which this crew does not have \(it has: a\)/);
  const badDep = validateCrew({ name: 'x', roles: [{ name: 'a', goal: 'a real goal here' }], tasks: [{ id: 't1', description: 'do it', role: 'a', depends_on: ['nope'] }] });
  assert.match(badDep.error, /depends on "nope"/);
  const self = validateCrew({ name: 'x', roles: [{ name: 'a', goal: 'a real goal here' }], tasks: [{ id: 't1', description: 'do it', role: 'a', depends_on: ['t1'] }] });
  assert.match(self.error, /depends on itself/);
});

test('a loop is refused at define time, not discovered at run time', () => {
  const loop = {
    name: 'loop', roles: [{ name: 'a', goal: 'a real goal here' }],
    tasks: [{ id: 'one', description: 'first thing', role: 'a', depends_on: ['two'] }, { id: 'two', description: 'second thing', role: 'a', depends_on: ['one'] }],
  };
  const v = validateCrew(loop);
  assert.match(v.error, /depend on each other in a loop/);
  assert.deepEqual(planOrder([{ id: 'a', depends_on: [] }, { id: 'b', depends_on: ['a'] }, { id: 'c', depends_on: ['a', 'b'] }]).order, ['a', 'b', 'c']);
});

test('the manager role has to be one of the crew', () => {
  const v = validateCrew({ ...CREW, manager: 'outsider' });
  assert.match(v.error, /manager role "outsider" is not one of this crew's roles/);
});

test('a saved crew reads back, and the list names it', () => {
  const root = tmp();
  const v = saveCrew(root, CREW);
  assert.ok(!v.error, v.error);
  assert.equal(v.crew.order.join('>'), 'list>file');
  const back = loadCrew(root, 'invoice-desk');
  assert.equal(back.roles.length, 3);
  assert.equal(back.manager, 'lead');
  assert.deepEqual(listCrews(root), ['invoice-desk']);
});

test('the manager runs tasks in dependency order and passes earlier results forward', async () => {
  const root = tmp();
  saveCrew(root, CREW);
  const calls = [];
  setCrewRunner(async ({ role, task, brief }) => { calls.push({ role: role.name, task: task.id, brief }); return { agent: 'sub-' + task.id, result: task.id === 'list' ? 'found 2 invoices' : 'filed both' }; });
  const out = await runCrew(root, 'invoice-desk', { runId: 'r1' });
  assert.ok(!out.error, out.error);
  assert.deepEqual(calls.map((c) => c.task), ['list', 'file']);
  assert.equal(calls[0].role, 'reader');
  assert.equal(calls[1].role, 'filer');
  assert.match(calls[1].brief, /found 2 invoices/, 'the filer is told what the reader found');
  assert.equal(out.run.status, 'done');
  assert.match(out.report, /2\/2 tasks done \(done\)/);
  const st = crewStatus(root, 'invoice-desk', 'r1');
  assert.equal(st.tasks.find((t) => t.id === 'file').agent, 'sub-file');
});

test('a failed task stops what depended on it, and nothing is reported as done', async () => {
  const root = tmp();
  saveCrew(root, CREW);
  setCrewRunner(async ({ task }) => (task.id === 'list' ? { error: 'the inbox could not be opened' } : { result: 'filed both' }));
  const out = await runCrew(root, 'invoice-desk', { runId: 'r2' });
  assert.equal(out.run.status, 'failed');
  assert.match(out.report, /0\/2 tasks done \(failed\)/);
  assert.match(out.report, /Not done, so not reported as done: list, file/);
  assert.match(out.report, /not run: it needs list to finish first/);
});

test('a subordinate with an unproven claim leaves the task unproven, not done', async () => {
  const root = tmp();
  saveCrew(root, CREW);
  setCrewRunner(async ({ task }) => (task.id === 'list' ? { result: 'listed 2' } : { result: 'filed both', unproven: ['said it wrote /x/y.pdf but the file is not there'] }));
  const out = await runCrew(root, 'invoice-desk', { runId: 'r3' });
  assert.equal(out.run.status, 'unproven');
  assert.match(out.report, /done but unproven/);
});

test('a crew that does not exist, or a build with no runner, refuses by name', async () => {
  const root = tmp();
  assert.match((await runCrew(root, 'nope')).error, /no crew called "nope"/);
  saveCrew(root, CREW);
  setCrewRunner(null);
  assert.match((await runCrew(root, 'invoice-desk')).error, /no crew runner is wired/);
});

test('the tools report the crew and the run in plain words', async () => {
  const root = tmp();
  const def = await crewTool('crew_define', CREW, { root });
  assert.match(def, /saved crew "invoice-desk": 3 role\(s\) \(lead, reader, filer\), 2 task\(s\) in order: list -> file, manager: lead/);
  setCrewRunner(async ({ task }) => ({ agent: 'sub-' + task.id, result: 'did ' + task.id }));
  const ran = await crewTool('crew_run', { crew: 'invoice-desk' }, { root });
  assert.match(ran, /2\/2 tasks done \(done\)/);
  const runId = /\(run ([a-z0-9]+)\)/.exec(ran)[1];
  const st = await crewTool('crew_status', { crew: 'invoice-desk', run_id: runId }, { root });
  assert.match(st, /- list \[reader\] done \(sub-list\)/);
  assert.match(await crewTool('crew_list', {}, { root }), /invoice-desk \(3 roles, 2 tasks\)/);
  assert.match(await crewTool('crew_define', { name: 'bad' }, { root }), /^error: /);
});

test('the four crew tools are in the tool surface', () => {
  assert.deepEqual(TOOLS_CREW.map((t) => t.function.name), ['crew_define', 'crew_run', 'crew_status', 'crew_list']);
  for (const n of CREWNAMES) assert.ok(typeof n === 'string');
});

// Process types: sequential runs the plan as written; hierarchical puts the manager over each task and
// lets it send one back with a note before the task counts as done.
test('process types: sequential as written, hierarchical with a manager review', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-proc-'));
  const def = { name: 'proc', process: 'hierarchical', manager: 'boss', roles: [
    { name: 'boss', goal: 'review the work and say what is missing' },
    { name: 'worker', goal: 'write the thing that was asked for' },
  ], tasks: [{ id: 'write', description: 'write the note', role: 'worker' }] };
  const v = validateCrew(def);
  if (v.error) throw new Error('hierarchical crew refused: ' + v.error);
  if (v.crew.process !== 'hierarchical') throw new Error('process not stored');
  saveCrew(dir, def);

  const calls = [];
  setCrewRunner(async (job) => {
    calls.push(job.review ? 'review' : 'work');
    if (job.review) return calls.filter((c) => c === 'review').length === 1 ? { verdict: 'redo', note: 'add the date' } : { verdict: 'accept' };
    return { result: 'the note' + (calls.filter((c) => c === 'work').length > 1 ? ', with the date' : '') };
  });
  const out = await runCrew(dir, 'proc');
  if (out.error) throw new Error('run failed: ' + out.error);
  const task = out.run.tasks[0];
  if (task.status !== 'done') throw new Error('task ended ' + task.status);
  if (!/with the date/.test(task.result)) throw new Error('the redo did not use the note: ' + task.result);
  if (calls.filter((c) => c === 'work').length !== 2) throw new Error('expected one redo, got ' + calls.join(','));


  const seq = validateCrew({ ...def, name: 'seq', process: 'sequential' });
  if (seq.error || seq.crew.process !== 'sequential') throw new Error('sequential crew: ' + (seq.error || 'process wrong'));
  const bad = validateCrew({ ...def, name: 'bad', process: 'hierarchical', manager: undefined });
  if (!bad.error || !/needs a manager role/.test(bad.error)) throw new Error('a hierarchical crew without a manager was accepted');
});

test('crew_define accepts the process type from the tool call', () => {
  const t = TOOLS_CREW.find((x) => x.function.name === 'crew_define');
  assert.ok(t.function.parameters.properties.process, 'process is not in the crew_define schema');
});

test('a crew remembers what its last run actually finished', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-mem-'));
  const def = { name: 'mem', roles: [{ name: 'worker', goal: 'write the note properly' }], tasks: [{ id: 'write', description: 'write the note', role: 'worker' }] };
  saveCrew(dir, def);
  const briefs = [];
  setCrewRunner(async (job) => { briefs.push(job.brief); return { result: 'the note, second draft' }; });
  const first = await runCrew(dir, 'mem');
  assert.ok(!first.error, JSON.stringify(first.error));
  const mem = readMemory(dir, 'mem');
  assert.match(mem, /run .*: *\n?- write \(worker\): the note, second draft/, mem);
  await runCrew(dir, 'mem');
  assert.match(briefs[1], /What this crew learned on earlier runs/, 'the second run did not get the memory');
  assert.match(briefs[1], /the note, second draft/);
});
