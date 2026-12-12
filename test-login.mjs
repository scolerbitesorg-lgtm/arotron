import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createLogin } from './login.js';
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-')); fs.mkdirSync(path.join(ROOT,'data'));
const TOKEN = 'a'.repeat(64);
const L = createLogin({ ROOT, TOKEN });
function mkreq(url, ip='1.2.3.4'){ const u=new URL(url,'http://h:1'); return { u, req: { headers:{host:'h:25619','x-forwarded-for':ip}, socket:{remoteAddress:ip} } }; }
function call(fn, url, ip='1.2.3.4'){ const {u,req}=mkreq(url, ip); let out={}; const res={ writeHead:(c,h)=>{out.code=c;out.headers=h||{};}, end:(b)=>{out.body=b||''; return res;} }; fn(req,res,u); return out; }
let pass=0, fail=0; const chk=(name,cond,extra='')=>{ (cond?pass++:fail++); console.log((cond?'PASS':'FAIL')+' '+name+(cond?'':' :: '+JSON.stringify(extra))); };

// 1 mint
let m = call(L.mint, '/api/loginlink?next=/voice');
const j = JSON.parse(m.body);
chk('mint 200', m.code===200, m);
chk('mint url shape', /^http:\/\/h:25619\/login\?t=[0-9a-f]{64}&next=%2Fvoice$/.test(j.url), j.url);
chk('mint multi-use + 24h', j.single_use===false && j.expires_in===86400, j);
const tok = new URL(j.url).searchParams.get('t');
// 2 use once
let r1 = call(L.route, '/login?t='+tok+'&next=/voice');
chk('first use 302', r1.code===302, r1);
chk('first use cookie', String(r1.headers['Set-Cookie']||'').includes('hub='+TOKEN) && /HttpOnly/.test(r1.headers['Set-Cookie']||''), r1.headers);
chk('first use location', r1.headers.Location==='/voice', r1.headers);
// 3 a chat preview bot and then the person: three opens, all of them log in
let r2 = call(L.route, '/login?t='+tok+'&next=/voice');
chk('second use 302', r2.code===302 && r2.headers.Location==='/voice', r2);
let r2b = call(L.route, '/login?t='+tok+'&next=/voice', '5.6.7.8');
chk('third use 302 from another ip', r2b.code===302 && String(r2b.headers['Set-Cookie']||'').includes('hub='+TOKEN), r2b);
// 4 unknown token refused
let r3 = call(L.route, '/login?t='+'b'.repeat(64));
chk('unknown token 403', r3.code===403, r3);
// 5 malformed tokens refused
for (const bad of ['', 'abc', 'b'.repeat(63), 'b'.repeat(65), 'B'.repeat(64), '<script>']) {
  const r = call(L.route, '/login?t='+encodeURIComponent(bad)); chk('malformed '+JSON.stringify(bad).slice(0,14)+' 403', r.code===403, r);
}
// 6 next sanitising
let m2 = JSON.parse(call(L.mint,'/api/loginlink?next='+encodeURIComponent('//evil.example/x')).body);
chk('protocol-relative next -> /', m2.next==='/', m2);
let m3 = JSON.parse(call(L.mint,'/api/loginlink?next='+encodeURIComponent('/voice\r\nX-Evil: 1')).body);
chk('CRLF next -> /', m3.next==='/', m3);
let m4 = JSON.parse(call(L.mint,'/api/loginlink?next='+encodeURIComponent('http://evil.example')).body);
chk('absolute next -> /', m4.next==='/', m4);
// 7b snapshot the store before the expiry test overwrites it
const disk0 = fs.readFileSync(path.join(ROOT,'data','logins.json'),'utf8');
const st0 = fs.statSync(path.join(ROOT,'data','logins.json'));
// 7 expiry
const tok7 = 'c'.repeat(64);
fs.writeFileSync(path.join(ROOT,'data','logins.json'), JSON.stringify([{h:(await import('node:crypto')).createHash('sha256').update(tok7).digest('hex'), exp: Date.now()-1000, uses:0}]));
let r7 = call(L.route, '/login?t='+tok7);
chk('expired 403', r7.code===403, r7);
// 8 file is 0600 and stores hashes only
chk('logins.json mode 600', (st0.mode & 0o777)===0o600, (st0.mode&0o777).toString(8));
chk('no raw token on disk', !disk0.includes(tok), disk0.slice(0,120));
chk('opens counted with ip', /"uses":3/.test(disk0) && disk0.includes('"lastIp":"5.6.7.8"') && disk0.includes('"lastNext":"/voice"'), disk0.slice(0,300));
console.log('\n'+pass+' pass, '+fail+' fail');
process.exit(fail?1:0);
