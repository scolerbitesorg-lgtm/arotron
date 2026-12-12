// Structured extraction: text in, a validated object out. This is the pydantic-ai idea that matters most
// in daily use - the model's answer has to fit a shape, and a wrong shape is retried once with the reason
// instead of being passed along as if it were data.
import { chat as routerChat } from './router.js';

let chatFn = (messages, opts) => routerChat(messages, opts);
export const setChat = (fn) => { chatFn = typeof fn === 'function' ? fn : (m, o) => routerChat(m, o); };

const TYPES = { string: 'a string', number: 'a number', boolean: 'true or false', array: 'an array', object: 'an object' };

export function validate(value, fields) {
  const problems = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['the answer is not a JSON object'];
  for (const [name, spec] of Object.entries(fields || {})) {
    const want = typeof spec === 'string' ? spec : (spec && spec.type) || 'string';
    const required = typeof spec === 'object' && spec ? spec.required !== false : true;
    const v = value[name];
    if (v === undefined || v === null || v === '') { if (required) problems.push('"' + name + '" is missing'); continue; }
    if (want === 'number' && typeof v !== 'number' && !(typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)))) problems.push('"' + name + '" should be a number, got ' + JSON.stringify(v).slice(0, 40));
    else if (want === 'boolean' && typeof v !== 'boolean') problems.push('"' + name + '" should be true or false');
    else if (want === 'array' && !Array.isArray(v)) problems.push('"' + name + '" should be an array');
    else if (want === 'object' && (typeof v !== 'object' || Array.isArray(v))) problems.push('"' + name + '" should be an object');
    else if (want === 'string' && typeof v !== 'string') problems.push('"' + name + '" should be a string');
  }
  return problems;
}

const shape = (fields) => Object.entries(fields || {}).map(([k, s]) => {
  const want = typeof s === 'string' ? s : (s && s.type) || 'string';
  const desc = (typeof s === 'object' && s && s.description) ? ' - ' + s.description : '';
  return '- ' + k + ': ' + (TYPES[want] || want) + desc;
}).join('\n');

const parse = (text) => {
  const s = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = s.indexOf('{'); const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
};

export async function extract(a = {}) {
  const text = String(a.text || '').trim();
  const fields = a.fields && typeof a.fields === 'object' ? a.fields : null;
  if (!text) return 'error: give the text to extract from.';
  if (!fields || !Object.keys(fields).length) return 'error: give the fields you want as an object, e.g. {"invoice_no":"string","total":"number"}.';
  const base = [
    { role: 'system', content: 'You extract data from text. Answer with one JSON object and nothing else - no prose, no code fence. If a field is not in the text, leave it out rather than inventing it.' },
    { role: 'user', content: 'Fields to extract:\n' + shape(fields) + (a.instructions ? '\n\nExtra rules: ' + String(a.instructions).slice(0, 500) : '') + '\n\nText:\n' + text.slice(0, 12000) },
  ];
  let value = null; let problems = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    let raw = '';
    try {
      const r = await chatFn(attempt === 1 ? base : [...base, { role: 'user', content: 'That answer was not usable: ' + problems.join('; ') + '. Answer again with only the JSON object.' }], { role: 'chat' });
      raw = String((r && r.message && r.message.content) || r || '');
    } catch (e) { return 'error: the model call failed (' + String(e.message || e).slice(0, 120) + ')'; }
    value = parse(raw);
    if (!value) { problems = ['the answer was not JSON: ' + raw.slice(0, 120).replace(/\s+/g, ' ')]; continue; }
    problems = validate(value, fields);
    if (!problems.length) return 'extracted (' + Object.keys(value).length + ' field(s), attempt ' + attempt + '):\n' + JSON.stringify(value, null, 2);
  }
  return 'error: could not get a valid object after 2 attempts: ' + problems.join('; ');
}

export const TOOLS_EXTRACT = [{
  type: 'function',
  function: {
    name: 'extract',
    description: 'Extract structured data from text into the fields you name ({"name":"string","total":"number",...}), validated and retried once if the shape is wrong. Use it when a page, mail or document has to become data.',
    parameters: { type: 'object', properties: { text: { type: 'string' }, fields: { type: 'object' }, instructions: { type: 'string' } }, required: ['text', 'fields'] },
  },
}];
export const EXTRACT_NAMES = new Set(TOOLS_EXTRACT.map((t) => t.function.name));
