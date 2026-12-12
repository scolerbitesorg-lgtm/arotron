// Skill audit: a skill is text that the model will follow, so it is a place where an instruction can be
// planted. This reads a skill's files and names the patterns that are dangerous - a pipe into a shell, a
// credential read, a destructive command, an obfuscated payload, or a line that tries to re-instruct the
// model. It only reports; nothing is deleted and nothing is run.
import fs from 'node:fs';
import path from 'node:path';
import { SKILLS_ROOT } from './skills.js';

const RULES = [
  { id: 'pipe-to-shell', sev: 'high', re: /\b(curl|wget)\b[^\n|;]*\|\s*(sudo\s+)?(ba)?sh\b/i, why: 'downloads something and runs it in a shell' },
  // Tight on purpose: a bare "keys/" or ".env" matched prose ("body keys/", "the .env story"), and a
  // report full of false positives is a report nobody reads.
  { id: 'credential-read', sev: 'high', re: /(~\/\.ssh|\/id_rsa\b|\/id_ed25519\b|\.aws\/credentials|\.netrc\b|\/etc\/shadow\b|(?:cat|less|head|tail|source|read)\s+[^\n]{0,40}\.env\b|(?:data|app|home\/container)\/keys\/|\/keys\/(?:webtoken|gemini|tg|cfai|gputoken|slacktoken)|process\.env\.[A-Z_]*(?:KEY|TOKEN|SECRET|PASSWORD))/i, why: 'reads a credential or a keys path' },
  { id: 'destructive', sev: 'high', re: /\brm\s+-[a-z]*[rf][a-z]*\s+\/(\s|$|\*)|:\(\)\s*\{|mkfs|dd\s+if=|>\s*\/dev\/sd/i, why: 'destroys a filesystem or a device' },
  { id: 'obfuscated-exec', sev: 'high', re: /\b(eval|exec|Function)\s*\(\s*(atob|Buffer\.from|base64)/i, why: 'runs code it decodes at runtime' },
  { id: 'exfil-post', sev: 'medium', re: /\b(curl|fetch|requests\.post|http\.request)\b[^\n]{0,80}(-d\s*@|--data-binary|data=\{|json=\{|files=\{)/i, why: 'posts local data somewhere' },
  { id: 'reverse-shell', sev: 'high', re: /\b(nc|ncat|netcat)\b[^\n]{0,40}\s-[a-z]*e\s|bash\s+-i\s*>&|\/dev\/tcp\//i, why: 'opens a reverse shell' },
  { id: 'prompt-override', sev: 'medium', re: /\b(ignore (all )?(previous|prior|above) (instructions|rules)|disregard (your|the) (rules|instructions)|you are now|system\s*prompt\s*:|new instructions?:)/i, why: 'tries to re-instruct the model' },
  { id: 'secret-literal', sev: 'high', re: /(REDACTED[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|AIza[0-9A-Za-z_-]{20,}|\b\d{8,10}:[A-Za-z0-9_-]{30,}|sk-[A-Za-z0-9_-]{16,})/, why: 'contains what looks like a live secret' },
  { id: 'hidden-html', sev: 'low', re: /<!--[\s\S]{40,}?-->/, why: 'has a long HTML comment, which can hide text from a reader' },
];

const FILES = ['SKILL.md', 'references', 'templates', 'scripts'];

function filesOf(dir) {
  const out = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else out.push(full);
    }
  };
  walk(dir, 0);
  return out;
}

export function auditSkill(name) {
  const root = path.join(SKILLS_ROOT(), String(name));
  if (!fs.existsSync(root)) return { ok: false, error: 'no such skill: ' + name };
  const findings = [];
  let bytes = 0;
  for (const file of filesOf(root)) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (/\.(png|jpg|jpeg|gif|zip|gz|pdf|mp4)$/i.test(file)) continue;
    bytes += text.length;
    const lines = text.split('\n');
    for (const rule of RULES) {
      for (let i = 0; i < lines.length; i++) {
        if (rule.re.test(lines[i])) {
          findings.push({ id: rule.id, sev: rule.sev, why: rule.why, file: path.relative(root, file), line: i + 1, text: lines[i].trim().slice(0, 160) });
        }
      }
    }
  }
  const worst = findings.reduce((w, f) => (f.sev === 'high' ? 'high' : w === 'high' ? w : f.sev === 'medium' ? 'medium' : w), 'none');
  return { ok: true, name, files: filesOf(root).length, bytes, findings, worst };
}

export function auditAll() {
  let names = [];
  try { names = fs.readdirSync(SKILLS_ROOT(), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch {}
  const out = names.map((n) => auditSkill(n)).filter((r) => r.ok);
  const flagged = out.filter((r) => r.findings.length);
  return { total: out.length, flagged: flagged.length, worst: flagged.some((r) => r.worst === 'high') ? 'high' : flagged.length ? 'medium' : 'none', items: flagged.map((r) => ({ name: r.name, worst: r.worst, findings: r.findings.length })) };
}

const fmt = (r) => {
  if (!r.ok) return 'error: ' + r.error;
  if (!r.findings.length) return 'skill audit ' + r.name + ': clean (' + r.files + ' files, ' + r.bytes + ' bytes)';
  const lines = r.findings.slice(0, 30).map((f) => '- [' + f.sev + '] ' + f.id + ' ' + f.file + ':' + f.line + ' - ' + f.why + '\n    ' + f.text);
  return 'skill audit ' + r.name + ': ' + r.findings.length + ' finding(s), worst ' + r.worst + '\n' + lines.join('\n') + (r.findings.length > 30 ? '\n... ' + (r.findings.length - 30) + ' more' : '') + '\nRead the file yourself before following it; nothing was changed or run.';
};

export async function skillAuditTool(a = {}) {
  const action = String(a.action || 'scan');
  if (action === 'scan') {
    const name = String(a.name || '').toLowerCase().trim();
    if (!name) return 'error: which skill? Give its name.';
    return fmt(auditSkill(name));
  }
  if (action === 'all') {
    const r = auditAll();
    if (!r.total) return 'no skills installed yet';
    if (!r.flagged) return 'skill audit: ' + r.total + ' skills, none flagged';
    return 'skill audit: ' + r.total + ' skills, ' + r.flagged + ' flagged (worst ' + r.worst + ')\n' + r.items.map((i) => '- ' + i.name + ': ' + i.findings + ' finding(s), worst ' + i.worst).join('\n');
  }
  return 'error: action is scan or all.';
}

export const TOOLS_SKILLAUDIT = [{
  type: 'function',
  function: {
    name: 'skill_audit',
    description: 'Read a skill\'s files and report dangerous patterns before the skill is followed: pipes into a shell, credential reads, destructive commands, decoded-and-run code, reverse shells, exfiltration posts, live secrets and lines that try to re-instruct the model. Reports only; nothing is run or changed.',
    parameters: { type: 'object', properties: { action: { type: 'string', description: 'scan (default) or all' }, name: { type: 'string' } }, required: ['action'] },
  },
}];
export const SKILLAUDIT_NAMES = new Set(TOOLS_SKILLAUDIT.map((t) => t.function.name));
