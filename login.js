// Login links. 32 random bytes, kept only as a sha256 hash, 24 hour expiry, and NOT single use:
// a chat app fetches a link itself to build a preview before the person ever taps it, and a
// single-use token would be spent by that fetch (that is exactly what happened with the first
// WhatsApp link). So one token opens as many times as needed until it expires, and every open is
// counted. It mints the same owner cookie as the ?k= login, so a link is minted only from an
// already-authenticated request (/api/loginlink).
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';

export function createLogin({ ROOT, TOKEN }) {
  const FILE = path.join(ROOT, 'data', 'logins.json');
  const ttl = () => Math.max(60, Number(process.env.HUB_SESSION_TTL || 43200) || 43200);
  const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 60);
  // Only a plain in-site path may be a redirect target: no scheme, no host, no control characters
  // (a newline in a header is a header injection), nothing that leaves the hub.
  const safeNext = (n) => { const s = String(n || '/'); return /^\/(?!\/)[\x21-\x7e]*$/.test(s) && s.length <= 200 ? s : '/'; };
  const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

  function store(fn) {
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      const raw = fs.existsSync(FILE) ? (fs.readFileSync(FILE, 'utf8') || '[]') : '[]';
      let all; try { all = JSON.parse(raw); } catch { all = []; }
      const out = fn(Array.isArray(all) ? all : []);
      if (out) fs.writeFileSync(FILE, JSON.stringify(out.slice(-200)), { mode: 0o600 });
      return out;
    } catch (e) { console.log('logins store err', String(e.message).slice(0, 120)); return null; }
  }

  // GET /login?t=<token>&next=/voice
  function route(req, res, u) {
    const raw = String(u.searchParams.get('t') || '');
    const wellFormed = /^[0-9a-f]{64}$/.test(raw);
    const next = safeNext(u.searchParams.get('next'));
    const who = ipOf(req);
    let ok = null;
    if (wellFormed) store((all) => {
      const keep = all.filter((x) => x && Number(x.exp) > Date.now() - 86400000);
      const rec = keep.find((x) => x.h === hash(raw));
      if (rec && Number(rec.exp) > Date.now()) {
        rec.uses = Number(rec.uses || 0) + 1;
        rec.lastUsed = Date.now(); rec.lastIp = who; rec.lastNext = next;
        ok = rec;
      } else if (rec) console.log('login link refused (expired)', who);
      return keep;
    });
    if (!ok) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Link expired</title><body style="margin:0;background:#0f1115;color:#e6e6e6;font:17px system-ui;padding:28px;line-height:1.5"><h2 style="margin:0 0 10px">Ye link expire ho gaya</h2><p>Link 24 ghante ke liye hota hai. Arow se naya link mangwao.</p></body>');
    }
    console.log('login link opened', who, 'next=' + next, 'use #' + (ok.uses || 1));
    res.writeHead(302, { 'Set-Cookie': `hub=${TOKEN}; Path=/; HttpOnly; Max-Age=${ttl()}; SameSite=Lax; Secure`, Location: next, 'Cache-Control': 'no-store' });
    return res.end();
  }

  // GET /api/loginlink?next=/voice  (authenticated: it mints an owner session)
  function mint(req, res, u) {
    const next = safeNext(u.searchParams.get('next'));
    const tok = crypto.randomBytes(32).toString('hex');
    const exp = Date.now() + 86400_000;
    const saved = store((all) => [...all.filter((x) => x && Number(x.exp) > Date.now() - 86400000), { h: hash(tok), exp, uses: 0, at: Date.now(), by: ipOf(req) }]);
    if (!saved) { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"error":"could not store the link"}'); }
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    // Through the Cloudflare Worker the request is https end to end, but Cloudflare rewrites
    // x-forwarded-proto on the subrequest to the plain-http origin, so the workers.dev host is the tell.
    const proto = (/\.workers\.dev$/i.test(host) || String(req.headers['x-forwarded-proto'] || '') === 'https') ? 'https' : 'http';
    const url = proto + '://' + host + '/login?t=' + tok + (next !== '/' ? '&next=' + encodeURIComponent(next) : '');
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ url, next, expires_in: 86400, single_use: false }));
  }

  return { route, mint, FILE };
}
