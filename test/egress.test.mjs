// Egress policy: in strict mode a host that is not on the allow list is refused before any connection,
// and the fetch tools ask this same gate.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-egress-'));
const egress = await import('../egress.js');
const netguard = await import('../netguard.js');
const publicLookup = async () => [{ address: '93.184.216.34' }];

const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

await t('open mode allows a public host', () => {
  assert.equal(egress.gate('example.com'), null);
});
await t('strict mode refuses a host that is not listed', async () => {
  await egress.egressTool({ action: 'mode', value: 'strict' });
  assert.match(String(egress.gate('example.com')), /refused: egress policy/);
});
await t('an allow entry covers its subdomains but not a lookalike', async () => {
  await egress.egressTool({ action: 'allow', host: 'example.com' });
  assert.equal(egress.gate('api.example.com'), null);
  assert.match(String(egress.gate('notexample.com')), /refused/);
});
await t('the deny list wins in open mode too', async () => {
  await egress.egressTool({ action: 'mode', value: 'open' });
  await egress.egressTool({ action: 'deny', host: 'bad.example' });
  assert.match(String(egress.gate('bad.example')), /deny list/);
});
await t('the fetch guard refuses through the same policy', async () => {
  await egress.egressTool({ action: 'mode', value: 'strict' });
  const r = await netguard.checkUrl('https://unlisted.example.net/x', { lookup: publicLookup });
  assert.equal(r.ok, false);
  assert.match(r.reason, /egress policy/);
});
await t('a listed host still resolves and passes', async () => {
  await egress.egressTool({ action: 'allow', host: 'ok.example.net' });
  const r = await netguard.checkUrl('https://ok.example.net/x', { lookup: publicLookup });
  assert.equal(r.ok, true, JSON.stringify(r));
});
