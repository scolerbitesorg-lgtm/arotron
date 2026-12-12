// PII redaction: what leaves the box must not carry his phone number, a card, an Aadhaar number or a key.
import assert from 'node:assert';
import { redact, summary, redactTool } from '../privacy.js';

const t = (name, fn) => { try { fn(); console.log('ok - ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

t('a phone number, an email, a card, an aadhaar, a PAN and a UPI id are all masked', () => {
  const r = redact('call +91 89369 59608 or mail aarav.malik@example.com, card 4111 1111 1111 1111, aadhaar 2345 6789 0123, PAN ABCDE1234F, UPI aarav@okhdfcbank');
  for (const token of ['[phone]', '[email]', '[card]', '[aadhaar]', '[pan]', '[upi]']) assert.ok(r.text.includes(token), 'missing ' + token + ' in: ' + r.text);
  assert.ok(!/89369/.test(r.text) && !/4111/.test(r.text) && !/ABCDE1234F/.test(r.text), 'something survived: ' + r.text);
  assert.equal(r.hits.phone, 1); assert.equal(r.hits.card, 1);
});
t('a card number that fails Luhn is not called a card', () => {
  const r = redact('order 4111 1111 1111 1112 shipped');
  assert.ok(!r.text.includes('[card]'), r.text);
});
t('keys and tokens are masked', () => {
  const r = redact('token REDACTED and AIzaSyA1234567890abcdefghijklmnopqrstuv and sk-live-abcdefghijklmnop');
  assert.ok(!/REDACTED|AIzaSy|sk-live/.test(r.text), r.text);
  assert.ok(r.text.includes('[key]'));
});
t('a password assignment is masked but the field name stays readable', () => {
  const r = redact('password: hunter2hunter2 and api_key = abcd1234efgh5678');
  assert.ok(!/hunter2|abcd1234/.test(r.text), r.text);
  assert.ok(/password/.test(r.text) && /api_key/.test(r.text));
});
t('a normal sentence is left alone', () => {
  const r = redact('Kal subah 9 baje meeting hai, report bhej dena.');
  assert.equal(r.total, 0); assert.equal(r.text, 'Kal subah 9 baje meeting hai, report bhej dena.');
});
t('the tool answers with the masked text and a count', async () => {
  const out = await redactTool({ text: 'mail me at a@b.co' });
  assert.ok(/redacted 1 item/.test(out) && out.includes('[email]'), out);
});
