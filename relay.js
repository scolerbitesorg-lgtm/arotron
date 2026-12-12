// Outbound-only phone relay: a phone dials OUT and parks idle tunnels here; HTTPS CONNECT requests (hub Chrome via loopback, Actions Chrome via the public port with a token) are sent through one idle tunnel and exit from the phone's own IP.
import crypto from 'node:crypto'; import net from 'node:net'; import { Duplex } from 'node:stream';
const pool = []; let phoneSecret = null, pairUntil = 0, lastSeen = 0, used = 0, failed = 0, bytes = 0;
export const relayStats = () => ({ paired: !!phoneSecret, idle: pool.length, lastSeenAgoS: lastSeen ? Math.round((Date.now() - lastSeen) / 1000) : null, used, failed, pairOpen: Date.now() < pairUntil });
export const openPair = (min = 15) => { pairUntil = Date.now() + min * 60000; return min; };
export const resetPair = () => { phoneSecret = null; pool.splice(0).forEach((s) => s.destroy()); };

// ---- websocket framing (Cloudflare only forwards a standard Upgrade: websocket, not a custom one) ----
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function wsAccept(key) { return crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64'); }
// server -> client: one unmasked binary frame per write
function wsWrite(sock, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
  const len = b.length; let head;
  if (len < 126) head = Buffer.from([0x82, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x82; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x82; head[1] = 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(len, 6); }
  try { sock.write(Buffer.concat([head, b])); } catch {}
}
// parse incoming frames (client frames are masked) and hand payloads to onData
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

const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function tunnel(target, client, head, tries = 0) {
  let ph = null; while (pool.length) { const c = pool.pop(); if (c.destroyed || Date.now() - (c.__seen || 0) > 60000) { try { c.destroy(); } catch {} continue; } ph = c; break; }
  if (!ph) { failed++; client.end('HTTP/1.1 503 No phone tunnel\r\n\r\n'); return; }
  let buf = Buffer.alloc(0); let done = false;
  const bail = () => { if (done) return; done = true; try { ph.destroy(); } catch {} if (tries < 3 && !client.destroyed) return tunnel(target, client, head, tries + 1); failed++; try { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch {} };
  const t = setTimeout(bail, 5000);
  ph.removeAllListeners('close'); ph.removeAllListeners('error'); ph.removeAllListeners('data'); ph.on('error', bail); ph.on('close', () => { if (!done) bail(); else client.destroy(); });
  ph.on('data', function first(d) {
    if (done) return; buf = Buffer.concat([buf, d]); const i = buf.indexOf(10); if (i < 0) return;
    ph.removeListener('data', first); clearTimeout(t); const line = buf.slice(0, i).toString().trim().replace(/^\.+/, ''); const rest = buf.slice(i + 1);
    if (line !== 'OK') return bail();
    done = true; used++; client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (rest.length) client.write(rest); if (head && head.length) ph.write(head);
    ph.on('data', (x) => { bytes += x.length; }); client.on('data', (x) => { bytes += x.length; });
    ph.pipe(client); client.pipe(ph); client.on('error', () => ph.destroy()); client.on('close', () => ph.destroy());
  });
  ph.write('CONNECT ' + target + '\n');
}
export function attach(server, getToken) {
  server.on('upgrade', (req, socket) => {
    if (!req.url.startsWith('/relay/pool')) return socket.destroy();
    // Standard websocket handshake only: Cloudflare drops a custom "Upgrade: tcpool", so the phone
    // never reached the pool through the tunnel. Frames are decoded here and the payload is handed to
    // the same raw-tunnel code below.
    const up = String(req.headers.upgrade || '').toLowerCase();
    if (up !== 'websocket') return socket.destroy();
    const given = String(req.headers['x-relay-secret'] || '');
    if (!phoneSecret) { if (Date.now() > pairUntil) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; } phoneSecret = crypto.randomBytes(24).toString('hex'); }
    else if (!eq(given, phoneSecret)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const key = String(req.headers['sec-websocket-key'] || '');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + wsAccept(key) + '\r\nX-Relay-Secret: ' + phoneSecret + '\r\n\r\n');
    socket.setNoDelay(true); socket.setKeepAlive(true, 20000); lastSeen = Date.now();
    // A real Duplex, not an EventEmitter: tunnel() calls ph.pipe(client), and an EventEmitter has no
    // pipe - that is why the CONNECT was accepted (used:1) but no byte ever came back.
    const fake = new Duplex({
      write(chunk, enc, cb) { try { wsWrite(socket, chunk); } catch (e) {} cb(); },
      read() {},
      destroy(err, cb) { try { socket.destroy(); } catch (e) {} cb(err); },
    });
    fake.__seen = Date.now();
    fake.setNoDelay = () => {}; fake.setKeepAlive = () => {};
    wsReader(socket, (payload) => { lastSeen = Date.now(); fake.__seen = Date.now(); if (!fake.destroyed) { try { fake.push(payload); } catch (e) {} } }, () => { if (!fake.destroyed) { try { fake.push(null); } catch (e) {} } });
    socket.on('close', () => { if (!fake.destroyed) { try { fake.push(null); } catch (e) {} } });
    socket.on('error', () => { try { fake.destroy(); } catch (e) {} });
    pool.push(fake);
    const rm = () => { const i = pool.indexOf(fake); if (i >= 0) pool.splice(i, 1); }; fake.on('close', rm); fake.on('error', rm);
  });
  server.on('connect', (req, client, head) => {
    const m = /^Basic (.+)$/.exec(req.headers['proxy-authorization'] || ''); const pw = m ? Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':') : '';
    const tk = getToken(); if (!tk || !eq(pw, tk)) { client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="relay"\r\n\r\n'); return; }
    client.on('error', () => {}); tunnel(req.url, client, head);
  });
}
// loopback-only plain proxy for the hub's own Chrome (no auth, 127.0.0.1 only)
export function localProxy(port) {
  const s = net.createServer((c) => { c.on('error', () => {}); let b = Buffer.alloc(0); c.on('data', function h(d) { b = Buffer.concat([b, d]); const i = b.indexOf('\r\n\r\n'); if (i < 0) return; c.removeListener('data', h); c.pause(); const first = b.slice(0, b.indexOf('\r\n')).toString(); const m = /^CONNECT (\S+) HTTP/.exec(first); if (!m) return c.end('HTTP/1.1 405 CONNECT only\r\n\r\n'); const head = b.slice(i + 4); tunnel(m[1], c, head); c.resume(); }); });
  s.listen(port, '127.0.0.1'); return s;
}
