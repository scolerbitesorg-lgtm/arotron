// Outbound egress policy. The netguard already refuses private addresses; this is the other half: which
// public hosts may be contacted at all. Two modes - open (today's behaviour, deny list only) and strict
// (only the allow list) - so a hub that is being tested can be locked down without editing code.
// Every fetch tool asks this before it connects, and the refusal names the policy, not the network.
import fs from 'node:fs';
import path from 'node:path';

const FILE = () => path.join(String(process.env.HUB_DATA || '/home/container/data'), 'egress.json');
const DEFAULTS = {
  mode: 'open',
  allow: ['github.com', '*.githubusercontent.com', '*.googleapis.com', 'api.telegram.org', '*.cloudflare.com', '*.workers.dev', '*.open-meteo.com', '*.wikipedia.org', '*.duckduckgo.com', '*.bing.com'],
  deny: [],
};

export function read() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return { mode: j.mode === 'strict' ? 'strict' : 'open', allow: Array.isArray(j.allow) ? j.allow : [], deny: Array.isArray(j.deny) ? j.deny : [] };
  } catch { return { ...DEFAULTS }; }
}

export function write(next) {
  const cur = read();
  const j = { mode: next.mode || cur.mode, allow: next.allow || cur.allow, deny: next.deny || cur.deny };
  try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(j, null, 2)); } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true, policy: j };
}

const hit = (list, host) => (list || []).find((e) => {
  const pat = String(e || '').toLowerCase().trim();
  if (!pat) return false;
  if (pat.startsWith('*.')) return host === pat.slice(2) || host.endsWith(pat.slice(1));
  return host === pat || host.endsWith('.' + pat);
});

// egressGate(host) -> null when allowed, or a refusal string.
export function gate(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return 'refused: egress policy: no host';
  const p = read();
  const denied = hit(p.deny, h);
  if (denied) return 'refused: egress policy: ' + h + ' is on the deny list (' + denied + ')';
  if (p.mode === 'strict') {
    const allowed = hit(p.allow, h);
    if (!allowed) return 'refused: egress policy: ' + h + ' is not on the allow list and the hub is in strict mode';
    return null;
  }
  return null;
}

const hostOf = (u) => { try { return new URL(String(u).includes('://') ? String(u) : 'https://' + String(u)).hostname.toLowerCase(); } catch { return ''; } };

export async function egressTool(a = {}) {
  const action = String(a.action || 'check');
  if (action === 'check') {
    const h = hostOf(a.url || a.host);
    if (!h) return 'error: give a url or a host.';
    const why = gate(h);
    const p = read();
    return why ? why + ' (mode ' + p.mode + ', allow ' + p.allow.length + ', deny ' + p.deny.length + ')'
      : 'allowed: ' + h + ' (mode ' + p.mode + ', allow ' + p.allow.length + ', deny ' + p.deny.length + ')';
  }
  if (action === 'list') { const p = read(); return 'egress mode ' + p.mode + '\nallow: ' + (p.allow.join(', ') || '(none)') + '\ndeny: ' + (p.deny.join(', ') || '(none)'); }
  if (action === 'mode') {
    const m = String(a.value || a.mode || '').toLowerCase();
    if (!['open', 'strict'].includes(m)) return 'error: mode is open or strict.';
    const r = write({ mode: m });
    return r.ok ? 'egress mode is now ' + m + (m === 'strict' ? ' - only the allow list can be reached' : ' - the deny list still applies') : 'error: ' + r.error;
  }
  if (action === 'allow' || action === 'deny') {
    const h = hostOf(a.host || a.url);
    if (!h) return 'error: give a host to ' + action + '.';
    const p = read();
    const list = action === 'allow' ? [...new Set([...p.allow, h])] : [...new Set([...p.deny, h])];
    const other = action === 'allow' ? p.deny.filter((x) => x !== h) : p.allow.filter((x) => x !== h);
    const r = write(action === 'allow' ? { allow: list, deny: other } : { deny: list, allow: other });
    return r.ok ? h + ' ' + (action === 'allow' ? 'added to the allow list' : 'added to the deny list') + ' (mode ' + r.policy.mode + ')' : 'error: ' + r.error;
  }
  if (action === 'remove') {
    const h = hostOf(a.host || a.url);
    if (!h) return 'error: give a host to remove.';
    const p = read();
    const r = write({ allow: p.allow.filter((x) => x !== h), deny: p.deny.filter((x) => x !== h) });
    return r.ok ? h + ' removed from both lists' : 'error: ' + r.error;
  }
  return 'error: action is check, list, allow, deny, remove or mode.';
}

export const TOOLS_EGRESS = [{
  type: 'function',
  function: {
    name: 'egress',
    description: 'Outbound egress policy: check whether a host may be contacted, list the allow and deny lists, add or remove a host, and switch between open (deny list only) and strict (allow list only) mode. Every fetch tool consults this before it connects.',
    parameters: { type: 'object', properties: { action: { type: 'string' }, url: { type: 'string' }, host: { type: 'string' }, mode: { type: 'string' }, value: { type: 'string' } }, required: ['action'] },
  },
}];
export const EGRESS_NAMES = new Set(TOOLS_EGRESS.map((t) => t.function.name));
