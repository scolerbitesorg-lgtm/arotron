// A voice exchange in one call: transcribe, answer in a fresh session, speak the reply. The pieces are
// checked here without a provider: the wiring, the failure path, and that a bad audio path stops at the
// transcription instead of pretending to have answered.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-voice-'));
process.env.HUB_DATA = path.join(tmp, 'data');
fs.mkdirSync(path.join(tmp, 'data', 'plugins'), { recursive: true });
process.env.HUB_KEYDIR = '/nonexistent-keys';

const agent = await import('../agent.js');
const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

await t('the tool is offered with a path argument', () => {
  const tool = agent.TOOLS.find((x) => x.function.name === 'voice_turn');
  assert.ok(tool, 'voice_turn is not in the registry');
  assert.ok(tool.function.parameters.required.includes('path'));
  assert.match(tool.function.description, /recorded turn, not a live stream/);
});
await t('the transcription step fails loudly on a missing file (no model needed)', async () => {
  const { tool3 } = await import('../tools3.js');
  const out = String(await tool3('transcribe_audio', { path: 'nope.ogg' }, { root: tmp }));
  assert.match(out, /^error/i, out.slice(0, 160));
});

// The branch must exist in BOTH tool chains: the first version was only in the job chain, so a chat turn
// answered "unknown tool".
await t('both dispatch chains route voice_turn', async () => {
  const fs2 = await import('node:fs');
  const src = fs2.readFileSync(new URL('../agent.js', import.meta.url), 'utf8');
  assert.equal(src.split("else if (name === 'voice_turn')").length - 1, 2, 'expected one branch in each chain');
});

// And they must be in different chains: two adjacent branches in the same chain left the chat path with
// none, which is exactly the "unknown tool" the live turn got.
await t('the two branches are not adjacent in one chain', async () => {
  const fs2 = await import('node:fs');
  const src = fs2.readFileSync(new URL('../agent.js', import.meta.url), 'utf8').split('\n');
  const at = src.map((l, i) => (l.includes("name === 'voice_turn'") ? i : -1)).filter((i) => i >= 0);
  assert.equal(at.length, 2);
  assert.ok(at[1] - at[0] > 5, 'the two voice_turn branches are adjacent (lines ' + at.join(',') + ')');
});
