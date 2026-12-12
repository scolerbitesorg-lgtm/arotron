// Structured extraction: the answer has to fit the named fields, and a wrong shape is retried once with
// the reason rather than passed on as if it were data.
import assert from 'node:assert';
import { extract, setChat, validate } from '../extract.js';

const t = async (name, fn) => { try { await fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };
const FIELDS = { invoice_no: 'string', total: 'number' };

await t('a clean JSON answer is returned as an object', async () => {
  setChat(async () => ({ message: { content: '{"invoice_no":"INV-9","total":1250}' } }));
  const out = await extract({ text: 'Invoice INV-9 for Rs 1250', fields: FIELDS });
  assert.match(out, /^extracted \(2 field\(s\), attempt 1\)/);
  assert.match(out, /"total": 1250/);
});
await t('a code fence or chatty answer is still parsed', async () => {
  setChat(async () => ({ message: { content: '```json\n{"invoice_no":"INV-9","total":"1250"}\n```' } }));
  const out = await extract({ text: 'x', fields: FIELDS });
  assert.match(out, /^extracted/, out);
});
await t('a non-JSON first answer is retried once and then accepted', async () => {
  let n = 0;
  setChat(async (msgs) => { n++; return { message: { content: n === 1 ? 'Sure! here it is' : '{"invoice_no":"INV-9","total":1250}' } }; });
  const out = await extract({ text: 'x', fields: FIELDS });
  assert.match(out, /attempt 2/, out);
  assert.equal(n, 2);
});
await t('a missing required field fails with the field named', async () => {
  setChat(async () => ({ message: { content: '{"invoice_no":"INV-9"}' } }));
  const out = await extract({ text: 'x', fields: FIELDS });
  assert.match(out, /^error: could not get a valid object after 2 attempts: "total" is missing/);
});
await t('the validator names every wrong type', () => {
  const p = validate({ a: 1, b: 'no', c: 'x' }, { a: 'string', b: 'boolean', c: 'number' });
  assert.equal(p.length, 3, p.join('; '));
});
await t('an empty text or empty field list is refused before any model call', async () => {
  let called = 0;
  setChat(async () => { called++; return { message: { content: '{}' } }; });
  assert.match(await extract({ text: '', fields: FIELDS }), /^error: give the text/);
  assert.match(await extract({ text: 'x', fields: {} }), /^error: give the fields/);
  assert.equal(called, 0);
});
