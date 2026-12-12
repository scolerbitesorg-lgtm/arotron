#!/usr/bin/env node
// Headless entry: one turn from the command line, reply on stdout, exit code 0 only when the turn
// finished. Built for CI and for scripts, so "does the agent still answer" can be a check instead of a
// person opening the web page.
//
//   node arow.mjs "what does this repo do?"
//   node arow.mjs --json "list the files in the work dir"
//   node arow.mjs --timeout 120 "run the tests and tell me what failed"
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const json = argv.includes('--json');
let timeoutS = 180;
const ti = argv.indexOf('--timeout');
if (ti >= 0 && argv[ti + 1]) timeoutS = Math.max(5, Number(argv[ti + 1]) || 180);
const task = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--timeout').join(' ').trim();
if (!task) {
  console.error('usage: node arow.mjs [--json] [--timeout seconds] "<one turn>"');
  process.exit(2);
}

// A headless run gets its own data and work dir unless the caller points at the real ones, so a CI run
// cannot write into the live hub's memory.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-headless-'));
process.env.HUB_DATA = process.env.HUB_DATA || path.join(scratch, 'data');
process.env.HUB_WORK = process.env.HUB_WORK || path.join(scratch, 'work');
fs.mkdirSync(process.env.HUB_DATA, { recursive: true });
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });

const started = Date.now();
const timer = setTimeout(() => {
  console.error('headless: no reply after ' + timeoutS + 's');
  process.exit(124);
}, timeoutS * 1000);

const agent = await import('./agent.js');
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;
const r = await agent.converse(session, task);
clearTimeout(timer);
const reply = String((r && r.reply) || '');
const steps = (r && r.steps) || 0;
const tools = (r && r.toolCalls) || [];
if (json) {
  process.stdout.write(JSON.stringify({ task, reply, steps, tools: tools.map((t) => ({ name: t.name, out: String(t.out || '').slice(0, 400) })), ms: Date.now() - started }) + '\n');
} else {
  process.stdout.write(reply + '\n');
}
process.exit(reply && !/^error:/i.test(reply) ? 0 : 1);
