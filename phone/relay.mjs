// Runs on the phone (Termux, node). Only dials OUT; keeps idle tunnels open; each request is a plain TCP hop from this phone. No browser, no inbound ports.
import crypto from 'node:crypto'; import http from 'node:http';
import https from 'node:https'; import { EventEmitter } from 'node:events'; import net from 'node:net'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const HOST = process.env.RELAY_HOST || 'sg-sgp06.altare.global', PORT = +(process.env.RELAY_PORT || 25619), N = +(process.env.RELAY_POOL || 6);
const TLS = process.env.RELAY_TLS === '1' || PORT === 443;
const SF = path.join(os.homedir(), '.relay-secret'); let secret = ''; try { secret = fs.readFileSync(SF, 'utf8').trim(); } catch {}
let open = 0, served = 0, bad = 0;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function wsWrite(sock, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
  const len = b.length; let head;
  if (len < 126) head = Buffer.from([0x82, 0x80 | len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x82; head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x82; head[1] = 0x80 | 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(len, 6); }
  const mask = crypto.randomBytes(4); const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) out[i] = b[i] ^ mask[i % 4];
  try { sock.write(Buffer.concat([head, mask, out])); } catch {}
}
function wsReader(sock, onData, onClose) {
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0; let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload;
      if (masked) { const m = buf.slice(off, off + 4); off += 4; payload = Buffer.alloc(len); for (let i = 0; i < len; i++) payload[i] = buf[off + i] ^ m[i % 4]; }
      else payload = buf.slice(off, off + len);
      buf = buf.slice(need);
      if (op === 8) { try { sock.end(); } catch {} onClose && onClose(); return; }
      if (op === 9) { try { sock.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); } catch {} continue; }
      if (op === 10) continue;
      if (payload.length) onData(payload);
    }
  });
}
function park() {
  if (open >= N) return; open++;
  const key = crypto.randomBytes(16).toString('base64');
  const req = (TLS ? https : http).request({ host: HOST, port: PORT, path: '/relay/pool',
    headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13', 'X-Relay-Secret': secret }, timeout: 0 });
  let counted = true; const gone = () => { if (counted) { counted = false; open--; } setTimeout(park, 1500); };
  req.on('response', (r) => { if (r.statusCode === 403) { bad++; if (bad === 1 && secret) console.log('relay refused (already paired to another phone, ask for a reset)'); if (bad === 8 && !secret) console.log('not paired yet: pairing window is closed, ask for it to be opened'); } r.resume(); gone(); });
  req.on('error', gone);
  req.on('upgrade', (res, sock, head) => {
    const s = res.headers['x-relay-secret']; if (s && s !== secret) { secret = s; try { fs.writeFileSync(SF, s, { mode: 0o600 }); } catch {} console.log('paired'); }
    const ch = new EventEmitter();
    ch.write = (b) => { wsWrite(sock, b); return true; };
    ch.destroy = () => { try { sock.destroy(); } catch {} };
    ch.setKeepAlive = () => {}; ch.end = () => { try { sock.end(); } catch {} };
    const hb = setInterval(() => { try { ch.write('.'); } catch {} }, 20000);
    let phase = 'line', buf = Buffer.alloc(0), t = null;
    const next = () => { if (counted) { counted = false; open--; } park(); };
    // One reader for the whole connection: the CONNECT line arrives first, everything after it is
    // tunnel payload. Re-installing the reader after the line (the old code) dropped buffered bytes,
    // which is why a proxied request stalled.
    wsReader(sock, (payload) => {
      if (phase === 'line') {
        buf = Buffer.concat([buf, payload]);
        const i = buf.indexOf(10); if (i < 0) return;
        phase = 'data'; clearInterval(hb);
        const m = /^CONNECT (\S+):(\d+)$/.exec(buf.slice(0, i).toString().trim()); const rest = buf.slice(i + 1);
        next();
        if (!m) return ch.destroy();
        t = net.connect(+m[2], m[1]);
        t.on('error', () => ch.destroy());
        t.on('data', (x) => ch.write(x));
        t.on('connect', () => { served++; ch.write('OK\n'); if (rest.length) t.write(rest); });
        return;
      }
      if (t) t.write(payload);
    }, () => { if (t) t.destroy(); clearInterval(hb); gone(); });
    sock.on('close', () => { clearInterval(hb); if (t) t.destroy(); gone(); });
    sock.on('error', () => {});
  });
  req.end();
}
for (let i = 0; i < N; i++) setTimeout(park, i * 300);
setInterval(() => console.log(new Date().toISOString().slice(11, 19), 'idle', open, 'served', served), 300000);
console.log('relay client started ->', HOST + ':' + PORT);
