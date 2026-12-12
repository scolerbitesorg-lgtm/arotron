// PII and secret redaction. The point is that a text can leave the box (a log line, a shared file, a
// message to someone else) without carrying his phone number, a card, an Aadhaar number or a key.
// Rules run in a fixed order and every replacement is a token with no digits in it, so a later rule
// cannot re-match what an earlier one already masked.

const luhn = (digits) => {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return digits.length >= 13 && sum % 10 === 0;
};

const RULES = [
  ['key', /\b(sk-[A-Za-z0-9_-]{16,}|REDACTED[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})\b/g, '[key]'],
  ['aws', /\bAKIA[0-9A-Z]{16}\b/g, '[aws-key]'],
  ['secret', /\b(api[_-]?key|token|secret|password|passwd|pwd)\b(\s*[:=]\s*)["']?([A-Za-z0-9_\-\.]{8,})["']?/gi, (_m, k, sep) => k + sep + '[secret]'],
  ['card', /\b(?:\d[ -]?){13,19}\b/g, (m) => (luhn(String(m).replace(/\D/g, '')) ? '[card]' : m)],
  ['aadhaar', /\b[2-9]\d{3}\s?\d{4}\s?\d{4}\b/g, '[aadhaar]'],
  ['pan', /\b[A-Z]{5}\d{4}[A-Z]\b/g, '[pan]'],
  ['ifsc', /\b[A-Z]{4}0[A-Z0-9]{6}\b/g, '[ifsc]'],
  ['upi', /\b[\w.\-]{2,}@(?:okhdfcbank|okicici|okaxis|oksbi|ybl|paytm|upi|axl)\b/gi, '[upi]'],
  ['email', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]'],
  ['phone', /(?:\+\d{1,3}[\s-]?)?(?:\d[\s-]?){9,13}\d\b/g, (m) => (String(m).replace(/\D/g, '').length >= 10 ? '[phone]' : m)],
];

export function redact(input) {
  let text = String(input == null ? '' : input);
  const hits = {};
  for (const [kind, re, rep] of RULES) {
    text = text.replace(re, (...m) => {
      const out = typeof rep === 'function' ? rep(...m) : rep;
      if (out !== m[0]) hits[kind] = (hits[kind] || 0) + 1;
      return out;
    });
  }
  return { text, hits, total: Object.values(hits).reduce((a, b) => a + b, 0) };
}

export const summary = (hits) => {
  const parts = Object.entries(hits || {}).map(([k, n]) => n + ' ' + k);
  return parts.length ? parts.join(', ') : 'nothing to redact';
};

export async function redactTool(a = {}) {
  const text = a.text != null ? a.text : (a.body != null ? a.body : '');
  if (!String(text).trim()) return 'error: give the text to redact in "text".';
  const r = redact(text);
  return 'redacted ' + r.total + ' item(s): ' + summary(r.hits) + '\n---\n' + r.text;
}

export const TOOLS_PRIVACY = [{
  type: 'function',
  function: {
    name: 'redact_text',
    description: 'Mask personal and secret data in a text before it leaves the box: emails, phone numbers, card numbers (Luhn-checked), Aadhaar, PAN, IFSC, UPI ids, API keys, tokens and passwords. Returns the masked text and a count per kind.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
}];
export const PRIVACY_NAMES = new Set(TOOLS_PRIVACY.map((t) => t.function.name));
