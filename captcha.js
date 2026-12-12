// Captcha handling: notice one, give it a real chance to clear itself, read the answer if it does not,
// and if nothing works say exactly what stopped the flow instead of clicking into the dark.
// No bypass and no solving service: the answer is read from the page Arow already has open.
import { withChrome } from './browser.js';

const MARK = [
  ['turnstile', /cf-turnstile|challenges\.cloudflare\.com\/turnstile|turnstile\.widget/i],
  ['recaptcha', /g-recaptcha|recaptcha\/api2|www\.google\.com\/recaptcha|grecaptcha/i],
  ['hcaptcha', /h-captcha|hcaptcha\.com\/1\/api\.js|data-hcaptcha/i],
  ['funcaptcha', /funcaptcha|arkoselabs|arkose/i],
];

// What kind of check is on this page, from its markup alone. Pure, so it can be tested without a browser.
export function detectCaptcha(html) {
  const s = String(html || '');
  for (const [kind, re] of MARK) if (re.test(s)) return kind;
  if (/captcha/i.test(s)) {
    if (/select all|grid|tile|click each|image challenge/i.test(s)) return 'image_grid';
    if (/<img[^>]+(captcha|challenge)[^>]*>/i.test(s)) return 'text_image';
    return 'unknown';
  }
  return null;
}

const SEL = {
  turnstile: '.cf-turnstile, [data-sitekey][class*="turnstile"], iframe[src*="challenges.cloudflare.com"]',
  recaptcha: '.g-recaptcha, iframe[src*="recaptcha"], textarea#g-recaptcha-response',
  hcaptcha: '.h-captcha, iframe[src*="hcaptcha.com"]',
  funcaptcha: '#arkose, iframe[src*="arkoselabs"], iframe[src*="funcaptcha"]',
  // the picture itself, not its wrapper: a wrapper crops the whole form into the shot and the readers
  // then get a page instead of characters. The plain wrapper selectors stay last as a fallback.
  image_grid: 'img[src*="captcha"], img[id*="captcha"], img[alt*="captcha" i], #captcha img, .captcha img, [id*="captcha"] img, #captcha, .captcha',
  text_image: 'img[src*="captcha"], img[alt*="captcha" i], #captcha img, [id*="captcha"] img, [id*="captcha"]',
  unknown: '[id*="captcha"], [class*="captcha"], iframe[src*="captcha"]',
};

// Live check on the page. Returns the kind still showing, or null when nothing is left on screen.
export async function pageCaptchaKind(page) {
  if (!page) return null;
  const found = await withChrome(() => page.evaluate((sels) => {
    const vis = (e) => { try { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 4 && r.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none'; } catch { return false; } };
    for (const kind of ['turnstile', 'recaptcha', 'hcaptcha', 'funcaptcha', 'image_grid', 'text_image']) {
      for (const sel of String(sels[kind] || '').split(',').map((x) => x.trim()).filter(Boolean)) {
        const el = document.querySelector(sel);
        if (el && vis(el)) return kind;
      }
    }
    return null;
  }, SEL)).catch(() => null);
  return found || null;
}

// Give the widget the time it needs to clear itself (Cloudflare and reCAPTCHA often do, with no click).
// Records how long it took, and when it did not, says so with the seconds it waited.
export async function waitClear(page, { kind, timeout_s = 25, poll_ms = 1500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!kind) kind = (await pageCaptchaKind(page)) || 'unknown';
  const limit = Math.max(1, Math.min(Number(timeout_s) || 25, 120));
  const t0 = Date.now(); let polls = 0;
  while (Date.now() - t0 < limit * 1000) {
    polls++;
    const left = await pageCaptchaKind(page);
    if (!left) return { cleared: true, kind, waited_s: Math.round((Date.now() - t0) / 100) / 10, polls };
    await sleep(Math.max(200, Number(poll_ms) || 1500));
  }
  return { cleared: false, kind, waited_s: limit, polls, reason: 'still present after ' + limit + 's' };
}

// Read the answer off the widget: the farm's tesseract first, a vision model second. Either way the text
// never comes from guessing; if both come back empty the caller gets null and has to give up by name.
export async function readAnswer(page, { kind = 'unknown', ocr, vision, ocr_ms = 30000, vision_ms = 45000 } = {}) {
  const sel = SEL[kind] || SEL.unknown;
  const cap0 = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' timed out after ' + Math.round(ms / 1000) + 's')), ms))]);
  // The widget box comes from a plain evaluate and the picture from a page screenshot with a clip.
  // elementHandle.screenshot() scrolls the element first through Runtime.callFunctionOn, and that call
  // is what hung for minutes on this box's Chrome, so it is not used here at all.
  // The picture often lands after the page's first paint, so wait for the selector before measuring it.
  try { await withChrome(() => cap0(page.waitForSelector(sel, { timeout: 6000, visible: true }), 8000, 'widget appear')); } catch { /* measured below either way */ }
  let box = null;
  try {
    box = await withChrome(() => cap0(page.evaluate((q) => { const e = document.querySelector(q); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: r.width, height: r.height }; }, sel), 10000, 'widget box'));
  } catch (e) { return { text: '', via: '', reason: 'could not measure the widget: ' + String(e.message || e).slice(0, 80) }; }
  if (!box) return { text: '', via: '', reason: 'nothing on the page matches ' + sel };
  if (!(box.width >= 5 && box.height >= 5)) return { text: '', via: '', reason: 'the widget has no visible box (' + Math.round(box.width) + 'x' + Math.round(box.height) + ')' };
  // A clipped capture can hang on this box's Chrome even when a plain one works, so the clip gets a
  // short deadline and the plain full frame is the fallback: a whole page is a worse picture for the
  // readers, but a picture they can actually get beats a perfect crop that never arrives.
  // Capture through CDP directly. page.screenshot() waits for fonts and runs its own callFunctionOn
  // before every capture, and both of those hang on this box's Chrome once the page has been up for a
  // while; Page.captureScreenshot is the same picture without either wait.
  const cdpShot = async (clip) => {
    if (!page.__cdp) page.__cdp = await page.createCDPSession();
    const r = await page.__cdp.send('Page.captureScreenshot', clip ? { format: 'png', clip: { ...clip, scale: 1 }, captureBeyondViewport: false } : { format: 'png', captureBeyondViewport: false });
    return Buffer.from(r.data, 'base64');
  };
  let buf = null, shot = 'cdp clip';
  try { buf = await withChrome(() => cap0(cdpShot(box), 8000, 'widget capture')); }
  catch (e) { buf = null; shot = 'cdp clip failed: ' + String(e.message || e).slice(0, 60); }
  if (!buf || !buf.length) {
    try { buf = await withChrome(() => cap0(cdpShot(null), 12000, 'page capture')); shot = 'cdp full frame (' + shot + ')'; }
    catch (e) {
      try { buf = await withChrome(() => cap0(page.screenshot({ type: 'png' }), 12000, 'page screenshot')); shot = 'puppeteer full frame'; }
      catch (e2) { return { text: '', via: '', reason: 'could not screenshot the page: ' + String(e2.message || e2).slice(0, 80) }; }
    }
  }
  if (!buf || !buf.length) return { text: '', via: '', reason: 'the widget screenshot came back empty' };
  // Each reader leg gets its own deadline. Without one, a farm job or a vision call that never answers
  // hangs the whole captcha call forever, which is exactly how a real attempt died silently.
  const cap = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' timed out after ' + Math.round(ms / 1000) + 's')), ms))]);
  const why = [];
  if (typeof ocr === 'function') {
    try { const t = String((await cap(ocr(buf), ocr_ms, 'farm ocr')) || '').trim(); if (t) return { text: t, via: 'ocr', bytes: buf.length }; why.push('farm ocr returned nothing'); } catch (e) { why.push(String(e.message || e).slice(0, 70)); }
  }
  if (typeof vision === 'function') {
    try { const t = String((await cap(vision(buf), vision_ms, 'vision')) || '').trim(); if (t) return { text: t, via: 'vision', bytes: buf.length }; why.push('vision returned nothing'); } catch (e) { why.push(String(e.message || e).slice(0, 70)); }
  }
  return { text: '', via: '', reason: 'neither reader gave text (' + why.join('; ') + ')', shot };
}

// Checkbox captchas (turnstile, reCAPTCHA, hCaptcha) are not read, they are clicked: the widget puts a
// token in a hidden field once a human taps it, and that token is the only proof the page accepts.
export async function clickCheckbox(page, kind) {
  const pat = kind === 'recaptcha' ? 'recaptcha' : kind === 'hcaptcha' ? 'hcaptcha' : 'challenges\\.cloudflare\\.com|turnstile';
  const tokenOf = () => page.evaluate(() => {
    const v = (e) => (e && (e.value || e.textContent) || '').trim();
    return v(document.querySelector('textarea#g-recaptcha-response, textarea[name="g-recaptcha-response"]'))
      || v(document.querySelector('[name="cf-turnstile-response"]'))
      || v(document.querySelector('[name="h-captcha-response"]'));
  }).catch(() => '');
  // The checkbox lives inside the provider iframe, so its own frame is asked where the box is and the
  // iframe offset is added: a blind click at the widget corner lands on the frame border, not the box.
  let target = null;
  for (const f of page.frames()) {
    if (!new RegExp(pat).test(f.url())) continue;
    const inner = await f.evaluate(() => {
      const a = document.querySelector('.recaptcha-checkbox, #checkbox, [role="checkbox"], input[type="checkbox"], .cb-lb, label');
      if (!a) return null;
      const r = a.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }).catch(() => null);
    if (!inner) continue;
    const outer = await page.evaluate((p2) => {
      const ifr = [...document.querySelectorAll('iframe')].find((i) => new RegExp(p2).test(i.src || ''));
      if (!ifr) return null;
      const r = ifr.getBoundingClientRect();
      return { x: r.left, y: r.top };
    }, pat).catch(() => null);
    target = { x: Math.round((outer ? outer.x : 0) + inner.x), y: Math.round((outer ? outer.y : 0) + inner.y), frame: true };
    break;
  }
  if (!target) {
    const box = await page.evaluate((q) => { const e = document.querySelector(q); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, SEL[kind] || 'iframe').catch(() => null);
    if (!box || box.w < 10 || box.h < 10) return { clicked: false, reason: 'the widget has no visible box' };
    target = { x: Math.round(box.x + Math.min(30, box.w / 3)), y: Math.round(box.y + Math.min(30, box.h / 2)), frame: false };
  }
  await page.mouse.click(target.x, target.y).catch(() => {});
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    if (await tokenOf()) return { clicked: true, token: true, after_s: (i + 1) * 1.5, at: [target.x, target.y], in_frame: target.frame };
  }
  return { clicked: true, token: false, at: [target.x, target.y], in_frame: target.frame, reason: 'no token appeared after 30s' };
}

// The whole thing in one call. status is 'none', 'clear', 'solved' or 'not read'.
export async function handle(page, opts = {}) {
  const kind = await pageCaptchaKind(page);
  if (!kind) return { status: 'none', kind: '', note: 'no captcha on the page' };
  // A grid or a text captcha never clears on its own, it has to be solved. Waiting for it to vanish
  // burned the whole budget and then reported "cleared itself", which is how the hub captcha test went
  // red: the demo page swaps the grid on a timer, and the swap read as a pass. Only a checkbox widget
  // can pass by itself.
  const checkboxKind = kind === 'turnstile' || kind === 'recaptcha' || kind === 'hcaptcha';
  const w = checkboxKind ? await waitClear(page, { kind, timeout_s: opts.timeout_s, poll_ms: opts.poll_ms }) : { cleared: false, waited_s: 0, polls: 0 };
  if (w.cleared) return { status: 'clear', kind, waited_s: w.waited_s, polls: w.polls, note: 'cleared itself after ' + w.waited_s + 's' };
  // a checkbox widget is clicked, not read
  if (kind === 'turnstile' || kind === 'recaptcha' || kind === 'hcaptcha') {
    const c = await clickCheckbox(page, kind);
    if (c.token) return { status: 'solved', kind, via: 'click', waited_s: w.waited_s, token: true, note: 'checkbox clicked, token appeared after ' + c.after_s + 's' };
  }
  const a = await readAnswer(page, { kind, ocr: opts.ocr, vision: opts.vision });
  if (a.text) return { status: 'solved', kind, text: a.text, via: a.via, waited_s: w.waited_s, note: 'read with ' + a.via };
  return { status: 'not read', kind, waited_s: w.waited_s, reason: w.reason + '; ' + (a.reason || 'no answer could be read'), note: 'captcha not read (' + kind + ')' };
}

export function describe(r) {
  if (!r) return 'captcha: no result';
  if (r.status === 'none') return 'no captcha on the page';
  if (r.status === 'clear') return 'captcha (' + r.kind + ') cleared itself after ' + r.waited_s + 's';
  if (r.status === 'solved') return 'captcha (' + r.kind + ') read with ' + r.via + ' after ' + r.waited_s + 's: ' + String(r.text).slice(0, 40);
  return 'captcha not read (' + r.kind + '): ' + String(r.reason || '').slice(0, 160);
}

// Reading a widget through the free farm: the image goes into the work dir, the farm job gets it over a
// one-time signed link (farmTask mints and revokes that itself), and the text comes back from the run's
// own output file. If the farm refuses (no token, workflows not pushed yet), the reason is kept, not hidden.
export async function ocrWithFarm(buf, { root = process.env.HUB_WORK || process.cwd(), farm, name = 'captcha-widget.png', langs = '' } = {}) {
  const fs = await import('node:fs'); const path = await import('node:path');
  if (!buf || !buf.length) return { text: '', reason: 'nothing to read: the widget image was empty' };
  if (typeof farm !== 'function') return { text: '', reason: 'no farm caller was given' };
  const rel = String(name).replace(/[^\w.-]/g, '_');
  const abs = path.join(root, rel);
  try { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(abs, buf); } catch (e) { return { text: '', reason: 'could not write the widget image: ' + String(e.message || e).slice(0, 80) }; }
  let out = '';
  try { out = String(await farm(root, { job: 'ocr', file: rel, ...(langs ? { langs } : {}) }) || ''); } catch (e) { return { text: '', reason: 'farm OCR failed: ' + String(e.message || e).slice(0, 120) }; }
  if (/^unavailable:/.test(out)) return { text: '', reason: 'farm OCR ' + out.replace(/^unavailable:\s*/, '').slice(0, 160) };
  if (/^error:/.test(out)) return { text: '', reason: 'farm OCR ' + out.slice(7, 180) };
  const at = out.indexOf('Files in ');
  if (at < 0) return { text: '', reason: 'farm OCR finished but said nothing about where its output went' };
  const tail = out.slice(at + 9);
  const cut = tail.indexOf(':');
  const dir = (cut >= 0 ? tail.slice(0, cut) : tail).trim().replace(/[.,]$/, '');
  const files = (cut >= 0 ? tail.slice(cut + 1) : '').split(',').map((x) => x.trim()).filter(Boolean);
  // The farm lists each file with its size ("text.txt (250 bytes)"), so the name is matched inside
  // the item and the size is dropped.
  const pickRaw = files.find((f) => /\.txt\b/i.test(f)) || files[0];
  const pick = (/([\w.-]+\.(txt|png|pdf|json|md))/i.exec(String(pickRaw || '')) || [, ''])[1];
  if (!pick) return { text: '', reason: 'farm OCR finished with no output file' };
  // The farm names its output dir relative to the work dir, so the read is anchored there (an
  // absolute path is used as it is).
  const tries = path.isAbsolute(dir) ? [path.join(dir, pick)] : [path.join(root, dir, pick), path.join(root, pick), path.join(root, path.basename(dir), pick)];
  let lastErr = null;
  for (const f of tries) {
    try {
      const txt = fs.readFileSync(f, 'utf8').trim();
      return txt ? { text: txt, reason: '' } : { text: '', reason: 'farm OCR output was empty' };
    } catch (e) { lastErr = e; }
  }
  return { text: '', reason: 'could not read the farm OCR output: ' + String((lastErr && lastErr.message) || '').slice(0, 90) + ' (looked in ' + tries.join(', ') + ')' };
}

// The second reader: the vision model Arow already has, asked for the characters only.
export async function ocrWithVision(buf, { describe } = {}) {
  if (!buf || !buf.length) return { text: '', reason: 'nothing to read: the widget image was empty' };
  if (typeof describe !== 'function') return { text: '', reason: 'no vision model is available here' };
  try {
    const raw = String(await describe(buf, 'image/png', 'Read the characters in this captcha image. Reply with the characters only, no words.') || '').trim();
    if (!raw) return { text: '', reason: 'the vision model returned nothing' };
    // The describe helper prefixes its answer with the model that produced it ("[model] ABCDE"). Keeping
    // that prefix made every read look like prose, so it is stripped before the characters are counted.
    const body = raw.replace(/^\s*\[[^\]]{1,80}\]\s*/, '').trim();
    let clean = body.replace(/[^A-Za-z0-9]/g, '');
    if (clean.length > 12) {
      const toks = body.split(/\s+/).map((x) => x.replace(/[^A-Za-z0-9]/g, '')).filter((x) => x.length >= 3 && x.length <= 12).sort((a, b) => b.length - a.length);
      clean = toks[0] || '';
    }
    if (!clean || clean.length > 12) return { text: '', reason: 'the vision model did not answer with captcha characters' };
    return { text: clean, reason: '' };
  } catch (e) { return { text: '', reason: 'the vision model failed: ' + String(e.message || e).slice(0, 120) }; }
}
