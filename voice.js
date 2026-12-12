// Live voice page: the browser hears you (Web Speech API), the hub answers, the hub speaks back (its own
// Edge TTS). Nothing is recorded to disk and no audio leaves the box except the model call the turn
// already makes.
//
// Gemini Live is wired but OFF by default: HUB_VOICE_LIVE=on turns it on. It is off because the key this
// hub holds closes the Live socket with 1008 "Permission denied on the service", a service-account token
// is refused by Google for this API, and the hub's IP is location-blocked, so Live cannot work until a
// Live-capable key exists. The fallback path below needs no key at all and works today.
import fs from 'node:fs';
import path from 'node:path';

export const liveEnabled = () => String(process.env.HUB_VOICE_LIVE || 'off').toLowerCase() === 'on';

// A voice page can be tapped repeatedly by accident; one turn per few seconds is plenty and keeps a
// stuck mic from turning into a hundred model calls.
const hits = new Map();
export function allow(key, perMin = 10) {
  const now = Date.now();
  const arr = (hits.get(String(key)) || []).filter((t) => now - t < 60000);
  if (arr.length >= perMin) { hits.set(String(key), arr); return false; }
  arr.push(now); hits.set(String(key), arr); return true;
}

export async function ttsMp3(text) {
  const say = String(text || '').trim();
  if (!say) return null;
  const { createRequire } = await import('node:module');
  let EdgeTTS;
  try { EdgeTTS = createRequire((process.env.HUB_BR || '/home/container/br') + '/')('node-edge-tts').EdgeTTS; } catch { return null; }
  const hi = /[\u0900-\u097F]/.test(say);
  const f = path.join('/tmp', 'voice_' + Math.random().toString(36).slice(2) + '.mp3');
  try {
    await new EdgeTTS({ voice: hi ? 'hi-IN-MadhurNeural' : 'en-IN-PrabhatNeural', lang: hi ? 'hi-IN' : 'en-IN', outputFormat: 'audio-24khz-48kbitrate-mono-mp3', timeout: 25000 }).ttsPromise(say.slice(0, 900), f);
    const b = fs.readFileSync(f);
    try { fs.unlinkSync(f); } catch {}
    return b.length > 1000 ? b : null;
  } catch { try { fs.unlinkSync(f); } catch {} return null; }
}

export const voicePage = () => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Aurotrone voice</title>
<style>
 :root { color-scheme: dark; }
 body { margin:0; background:#0f1115; color:#e6e6e6; font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif; }
 header { display:flex; align-items:center; gap:12px; padding:16px 20px; border-bottom:1px solid #23262d; }
 h1 { font-size:16px; margin:0; font-weight:600; letter-spacing:.02em; }
 .tag { font-size:12px; padding:2px 8px; border-radius:999px; background:#1d2027; color:#9aa3b2; }
 main { max-width:720px; margin:0 auto; padding:24px 20px 120px; }
 #log { display:flex; flex-direction:column; gap:14px; min-height:220px; }
 .b { padding:10px 14px; border-radius:14px; max-width:88%; white-space:pre-wrap; }
 .you { align-self:flex-end; background:#1f6feb22; border:1px solid #1f6feb55; }
 .aro { align-self:flex-start; background:#161a20; border:1px solid #23262d; }
 .meta { font-size:11px; color:#7d8798; margin-top:4px; }
 footer { position:fixed; inset:auto 0 0 0; background:#0f1115ee; border-top:1px solid #23262d; padding:14px 20px; backdrop-filter:blur(6px); }
 .row { max-width:720px; margin:0 auto; display:flex; gap:10px; align-items:center; }
 button { font:inherit; border-radius:999px; border:1px solid #2c313a; background:#1b1f26; color:#e6e6e6; padding:10px 18px; cursor:pointer; }
 button:hover { background:#232833; }
 #mic.on { background:#e5484d; border-color:#e5484d; color:#fff; }
 #txt { flex:1; background:#12151a; border:1px solid #23262d; color:#e6e6e6; border-radius:12px; padding:10px 12px; font:inherit; }
 .hint { font-size:12px; color:#7d8798; max-width:720px; margin:8px auto 0; }
</style></head><body>
<header><h1>Aurotrone voice</h1><span class="tag" id="mode">checking</span><span class="tag" id="st">idle</span></header>
<main><div id="log"></div></main>
<footer>
 <div class="row">
  <button id="mic">🎙 Start talking</button>
  <input id="txt" placeholder="or type here and press Enter" autocomplete="off">
  <button id="send">Send</button>
 </div>
 <div class="hint" id="hint">Barge-in: start talking while it is speaking and the audio stops. <a href="?stt=hub" style="color:#7ae08c">Mic not working? Use the hub's speech</a>.</div>
</footer>
<script>
const log = document.getElementById('log'), mic = document.getElementById('mic'), st = document.getElementById('st'),
      mode = document.getElementById('mode'), txt = document.getElementById('txt'), send = document.getElementById('send');
let audio = null, rec = null, wantMic = false, mrec = null, media = null, mchunks = [];
const add = (cls, text, meta) => { const d = document.createElement('div'); d.className = 'b ' + cls; d.textContent = text;
  if (meta) { const m = document.createElement('div'); m.className = 'meta'; m.textContent = meta; d.appendChild(m); } log.appendChild(d);
  d.scrollIntoView({ block: 'end', behavior: 'smooth' }); return d; };
const setSt = (s) => { st.textContent = s; };
const stopAudio = () => { if (audio) { try { audio.pause(); } catch {} audio = null; } };

async function turn(text) {
  const t0 = performance.now();
  add('you', text);
  setSt('thinking');
  let j;
  try {
    const r = await fetch('/api/voice/turn', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    j = await r.json();
  } catch (e) { add('aro', 'network error: ' + e.message); setSt('idle'); return; }
  if (!j || !j.reply) { add('aro', 'error: ' + ((j && j.error) || 'no reply')); setSt('idle'); return; }
  const ms = Math.round(performance.now() - t0);
  add('aro', j.reply, ms + ' ms' + (j.steps ? ' · ' + j.steps + ' steps' : ''));
  setSt('speaking');
  try {
    const r = await fetch('/api/voice/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: j.reply }) });
    if (r.ok) {
      const b = await r.blob();
      audio = new Audio(URL.createObjectURL(b));
      audio.onended = () => setSt(wantMic ? 'listening' : 'idle');
      await audio.play();
    } else { setSt(wantMic ? 'listening' : 'idle'); }
  } catch { setSt(wantMic ? 'listening' : 'idle'); }
}

// No Web Speech API in this browser (Chrome on Android has it, Chromium and some webviews do not):
// record the turn and let the hub transcribe it with whisper, then answer the same way.
async function startFallback() {
  try { media = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { mode.textContent = 'no mic'; document.getElementById('hint').textContent = 'Mic nahi mila (' + e.message + ') - text box use karo.'; return false; }
  if (audio) stopAudio();   // barge-in
  mrec = new MediaRecorder(media); mchunks = [];
  mrec.ondataavailable = (e) => { if (e.data && e.data.size) mchunks.push(e.data); };
  mrec.onstop = async () => {
    try { media.getTracks().forEach((t) => t.stop()); } catch {}
    const blob = new Blob(mchunks, { type: (mrec && mrec.mimeType) || 'audio/webm' });
    if (blob.size < 800) { setSt('idle'); return; }
    setSt('transcribing');
    try {
      const r = await fetch('/api/voice/stt', { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
      const j = await r.json();
      if (j.text) turn(j.text); else { add('aro', 'could not hear that: ' + (j.error || 'empty')); setSt('idle'); }
    } catch (e) { add('aro', 'stt error: ' + e.message); setSt('idle'); }
  };
  mrec.start(); setSt('listening');
  setTimeout(() => { if (mrec && mrec.state === 'recording' && wantMic) { try { mrec.stop(); } catch {} } }, 12000);
  return true;
}

// ?stt=hub forces the hub's whisper path even when the browser has Web Speech: a browser can have
// the API and still fail (no Google speech backend, a blocked network, a headless run), and then the
// page would sit on "listening" forever. An error also switches over by itself.
const forceHub = new URLSearchParams(location.search).get('stt') === 'hub';

function startRec() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR || forceHub) return false;
  rec = new SR(); rec.lang = (navigator.language || 'en-IN'); rec.interimResults = true; rec.continuous = true;
  let buf = '';
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) buf += r[0].transcript + ' '; else interim += r[0].transcript;
    }
    if (interim) { setSt('hearing'); if (audio) stopAudio(); }   // barge-in: any speech stops the reply
    if (buf.trim()) { const t = buf.trim(); buf = ''; turn(t); }
  };
  rec.onerror = async (e) => {
    const err = String(e.error || '');
    if (/network|service-not-allowed|audio-capture|not-allowed/i.test(err)) {
      setSt('switching to hub speech');
      try { rec.stop(); } catch {}
      wantMic = false;
      await startFallback();
      wantMic = true;
      return;
    }
    setSt('mic error: ' + err);
  };
  rec.onend = () => { if (wantMic) { try { rec.start(); } catch {} } };
  try { rec.start(); } catch {}
  return true;
}

mic.onclick = async () => {
  wantMic = !wantMic;
  mic.classList.toggle('on', wantMic);
  mic.textContent = wantMic ? '⏹ Stop' : '🎙 Start talking';
  if (!wantMic) {
    stopAudio();
    if (rec) { try { rec.stop(); } catch {} }
    if (mrec && mrec.state === 'recording') { try { mrec.stop(); } catch {} }
    setSt('idle'); return;
  }
  stopAudio();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR && !forceHub) { if (startRec()) setSt('listening'); }
  else { mode.textContent = 'hub whisper'; await startFallback(); }
};
const sendText = () => { const v = txt.value.trim(); if (!v) return; txt.value = ''; turn(v); };
send.onclick = sendText;
txt.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendText(); });
fetch('/api/voice/info').then((r) => r.json()).then((j) => {
  mode.textContent = j.live ? 'gemini live' : 'web speech + hub tts';
}).catch(() => { mode.textContent = 'fallback'; });
</script></body></html>`;
