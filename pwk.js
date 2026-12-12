// The form engine: real Chrome (Chrome for Testing) driven by Playwright.
//
// The split the owner asked for: Obscura stays the fast reader for scraping, and anything that fills,
// clicks, logs in, signs up, walks a multi-step form or reaches inside an iframe / shadow root runs
// here. Playwright's locators already pierce shadow DOM, handle frames with frameLocator, wait for
// actionability instead of sleeping, and set files without a dialog - and every action carries a hard
// timeout, so a wedged page becomes a named error instead of a hang.
//
// One persistent context per name, each with its own user data dir (never two instances on one dir),
// so a login survives across runs through the profile itself.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const BRD = () => process.env.HUB_BR || '/home/container/br';
const rq = () => createRequire(BRD() + '/');
const pw = () => { const m = rq()('playwright-core'); const c = m.chromium ? m.chromium : (m.default?.chromium || m.default || m); return c; };
const FULLCHROME = () => process.env.HUB_CHROME || '/home/container/chrome/chrome-linux64/chrome';
const CHROMELIBS = () => process.env.HUB_CHROMELIBS || '/home/container/chrome/libs/root/usr/lib/x86_64-linux-gnu';
const PROFDIR = (name) => path.join(process.env.HUB_PWPROF || path.join(path.dirname(BRD()), 'profile', 'pw'), String(name || 'forms').replace(/[^a-z0-9_-]/gi, '_'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = () => Number(process.env.HUB_PW_TIMEOUT || 15000);
let shared = null;   // one browser, one profile, many pages: a person's browser, not one per task
// One queue for all browser work on this box. A form flow is serialised behind it, so a second job
// waits its turn instead of opening a second Chrome on a 4 GB machine.
let chain = Promise.resolve();
export function exclusive(fn, what = 'browser') {
  const run = async () => {
    const t0 = Date.now();
    const out = await fn();
    const dt = Date.now() - t0;
    if (dt > 5000) console.log('browser queue: ' + what + ' took ' + Math.round(dt / 1000) + 's');
    return out;
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

// How much room is left before another browser would push the box over: the cgroup limit first,
// then MemAvailable.
export function memFreeMB() {
  try {
    const max = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
    const cur = fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8').trim();
    if (max !== 'max' && Number(max) > 0) return Math.round((Number(max) - Number(cur)) / 1048576);
  } catch {}
  try { const t = fs.readFileSync('/proc/meminfo', 'utf8'); const a = Number((/MemAvailable:\s+(\d+)/.exec(t) || [])[1] || 0); if (a) return Math.round(a / 1024); } catch {}
  return 9999;
}
const MIN_FREE = () => Number(process.env.HUB_MIN_FREE_MB || 700);

// Wait for room instead of opening a browser the box cannot hold. Bounded, and it says so when it gives up.
async function waitForRoom(need = MIN_FREE(), ms = 60000) {
  const until = Date.now() + ms;
  for (;;) {
    const free = memFreeMB();
    if (free >= need) return free;
    // close the pages nobody is using before asking for more memory
    for (const [k, page] of [...(shared ? shared.pages : [])]) { if (k !== (globalThis.__LIVESID || '')) { try { await page.close(); } catch {} (shared.pages).delete(k); } }
    if (Date.now() >= until) throw new Error('not enough memory for a browser: ' + memFreeMB() + 'MB free, ' + need + 'MB needed. Close other work and try again.');
    await sleep(1500);
  }
}

// Every Playwright call goes through this: a hard ceiling per action, so nothing waits forever.
async function cap(promise, ms, what) {
  let t;
  try { return await Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ' got no answer in ' + ms + 'ms')), ms); })]); }
  finally { clearTimeout(t); }
}


const procCount = () => { let n = 0; try { for (const d of fs.readdirSync('/proc')) if (/^\d+$/.test(d)) n++; } catch {} return n; };

async function launch(display = '') {
  if (!fs.existsSync(FULLCHROME())) throw new Error('Chrome for Testing is not installed at ' + FULLCHROME());
  const freeMB = await waitForRoom();
  const dir = PROFDIR('main'); fs.mkdirSync(dir, { recursive: true });
  // A run that was killed leaves its Chrome behind, reparented to init. Those orphans hold the
  // profile lock and every inotify instance the box has (the kernel allows 24), so the next launch
  // dies with "Too many open files". Reap them before starting a new one.
  try {
    const mine = process.pid;
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const cmd = fs.readFileSync('/proc/' + d + '/cmdline', 'utf8');
        if (!cmd.includes('chrome-linux64/chrome') && !cmd.includes('Xvfb')) continue;
        const stat = fs.readFileSync('/proc/' + d + '/stat', 'utf8');
        const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
        if (ppid === 1) { try { process.kill(Number(d), 'SIGKILL'); console.log('reaped orphan chrome ' + d); } catch {} }
      } catch {}
    }
  } catch {}
  // a browser that was killed leaves SingletonLock behind and the next launch refuses the profile.
  // The lock names a pid, but pids get reused, so the test is whether any live process is actually
  // using this profile directory, not whether the number in the lock exists.
  try {
    let users = 0;
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      try { if (fs.readFileSync('/proc/' + d + '/cmdline', 'utf8').includes(dir)) users++; } catch {}
    }
    if (!users) {
      fs.unlinkSync(path.join(dir, 'SingletonLock'));
      for (const f of ['SingletonSocket', 'SingletonCookie']) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
      console.log('cleared a stale profile lock in ' + dir);
    }
  } catch (e) { console.log('lock check err ' + e.message); }
  const disp = display || process.env.DISPLAY || '';
  const headful = !!disp && !/^(0|false|off)$/i.test(String(process.env.HUB_HEADFUL || ''));
  const env = { ...process.env, LD_LIBRARY_PATH: CHROMELIBS() + ':' + (process.env.LD_LIBRARY_PATH || '') };
  if (disp) env.DISPLAY = disp;
  if (process.env.HUB_FONTS_CONF) env.FONTCONFIG_FILE = process.env.HUB_FONTS_CONF;
  const before = procCount();
  const ctx = await pw().launchPersistentContext(dir, {
    executablePath: FULLCHROME(),
    headless: !headful,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check', '--lang=en-US', '--window-size=1366,900', '--enable-unsafe-swiftshader', '--renderer-process-limit=3', '--disable-blink-features=AutomationControlled'],
    ignoreDefaultArgs: ['--enable-automation', '--disable-extensions'],
    env,
    viewport: { width: 1280, height: 900 },
    locale: 'en-US',
    timezoneId: process.env.HUB_TZ || 'Asia/Singapore',
    acceptDownloads: true,
    timeout: 30000,
  });
  ctx.setDefaultTimeout(T());
  ctx.setDefaultNavigationTimeout(45000);
  shared = { ctx, pages: new Map(), dir, headful, used: Date.now(), launchedAt: Date.now() };
  console.log('playwright browser up (' + (headful ? 'headful ' + disp : 'headless') + ') in ' + dir + '; box had ' + before + ' processes, ' + freeMB + 'MB free');
  return shared;
}

// One browser for all form work, one page per session name. A page that is gone is replaced; a browser
// that died is relaunched. Nothing here ever opens a second browser on the same profile dir.
export async function open(name = 'main', { display = '' } = {}) {
  const key = String(name || 'main');
  if (!shared) await launch(display);
  else {
    try { await cap(shared.ctx.pages(), 3000, 'pages'); } catch { try { await shared.ctx.close(); } catch {} shared = null; await launch(display); }
  }
  let page = shared.pages.get(key);
  if (page && !page.isClosed()) { shared.used = Date.now(); return { key, ctx: shared.ctx, page, dir: shared.dir, headful: shared.headful }; }
  const free = memFreeMB();
  if (free < Number(process.env.HUB_MIN_FREE_MB || 400)) console.log('browser page opened with only ' + free + 'MB free');
  page = await shared.ctx.newPage();
  page.setDefaultTimeout(T());
  shared.pages.set(key, page);
  shared.used = Date.now();
  return { key, ctx: shared.ctx, page, dir: shared.dir, headful: shared.headful };
}

export const session = (name = 'main') => (shared && shared.pages.get(String(name || 'main'))) || null;
export const sessions = () => (shared ? [...shared.pages.keys()] : []);

export async function close(name) {
  const key = String(name || 'main');
  const page = shared && shared.pages.get(key);
  if (!page) return false;
  shared.pages.delete(key);
  try { await cap(page.close(), 8000, 'page close'); } catch {}
  return true;
}

export async function closeAll() {
  if (!shared) return;
  try { await cap(shared.ctx.close(), 15000, 'browser close'); } catch {}
  shared = null;
}

// Idle contexts go, and a profile dir is never reused by two instances: the recycle is what keeps a
// long run from turning into one browser holding every page it ever opened.
export async function recycle({ idleMs = Number(process.env.HUB_PW_IDLE_MS || 20 * 60 * 1000), keep = [] } = {}) {
  if (!shared) return [];
  const now = Date.now(); const closed = [];
  for (const [k, page] of [...shared.pages]) {
    if (keep.includes(k) || k === (globalThis.__LIVESID || '')) continue;
    if (now - shared.used > idleMs) { await close(k); closed.push(k); }
  }
  return closed;
}

// Resolve a target the way a person would describe it: an element number, CSS, visible text, a role
// name, a label or a placeholder. Playwright's own locators do the work, so shadow DOM and frames are
// handled by the driver instead of by hand.
async function tryLocate(page, t) {
  if (/^\d+$/.test(t)) { const l = page.locator(`[data-hubid="${t}"]`).first(); if (await cap(l.count(), 4000, 'count').catch(() => 0) > 0) return l; }
  const looksCss = /^[#.\[]/.test(t) || /[#>\[]/.test(t) || /^[a-z][a-z0-9]*(\.[\w-]+|#[\w-]+|\[[^\]]+\])+$/i.test(t) || /^[a-z]+$/i.test(t);
  const tries = [];
  if (looksCss) tries.push(() => page.locator(t).first());
  tries.push(() => page.getByRole('button', { name: t, exact: false }).first());
  tries.push(() => page.getByRole('link', { name: t, exact: false }).first());
  tries.push(() => page.getByRole('option', { name: t, exact: true }).first());
  tries.push(() => page.getByLabel(t, { exact: false }).first());
  tries.push(() => page.getByPlaceholder(t, { exact: false }).first());
  tries.push(() => page.getByRole('textbox', { name: t, exact: false }).first());
  tries.push(() => page.getByText(t, { exact: false }).first());
  for (const make of tries) {
    try { const l = make(); if (await cap(l.count(), 4000, 'count').catch(() => 0) > 0) return l; } catch {}
  }
  // page.locator does not reach inside an iframe; each frame has to be asked itself
  for (const fr of page.frames()) {
    if (fr === page.mainFrame()) continue;
    try { const l = fr.locator(t).first(); if (await cap(l.count(), 4000, 'frame count').catch(() => 0) > 0) return l; } catch {}
  }
  return null;
}

// A target is resolved the way a person would describe it: an element number, CSS, visible text, a
// role name, a label or a placeholder - in the page, through shadow roots (Playwright does that
// itself), and inside frames. It waits for the thing to exist, because a form that renders a beat
// after its page is normal and not a failure.
export async function locate(page, target, { timeout = 8000 } = {}) {
  const t = String(target ?? '').trim();
  if (!t) throw new Error('no target given');
  const until = Date.now() + timeout;
  for (;;) {
    const l = await tryLocate(page, t).catch(() => null);
    if (l) return l;
    if (Date.now() >= until) break;
    await sleep(200);
  }
  throw new Error('nothing on the page matches "' + t.slice(0, 70) + '" after ' + Math.round(timeout / 1000) + 's');
}

export async function goto(page, url, { waitFor = 'domcontentloaded' } = {}) {
  const r = await cap(page.goto(url, { waitUntil: waitFor, timeout: 45000 }), 50000, 'goto ' + url);
  await cap(page.waitForLoadState('load', { timeout: 12000 }).catch(() => {}), 13000, 'load state');
  return r ? r.status() : 0;
}

export async function fill(page, target, text, { submit = false } = {}) {
  const want = String(text ?? '');
  const l = await locate(page, target);
  await cap(l.waitFor({ state: 'visible', timeout: 12000 }), 13000, 'waiting for ' + String(target).slice(0, 40));
  await cap(l.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {}), 6000, 'scroll');
  const tried = [];
  for (const how of ['fill', 'type', 'js']) {
    try {
      if (how === 'fill') {
        await cap(l.fill('', { timeout: 8000 }), 9000, 'clear');
        await cap(l.fill(want, { timeout: 8000 }), 9000, 'fill');
      } else if (how === 'type') {
        await cap(l.click({ timeout: 8000 }), 9000, 'focus click');
        await cap(l.press('Control+A').catch(() => {}), 4000, 'select all');
        await cap(l.press('Backspace').catch(() => {}), 4000, 'clear');
        await cap(l.pressSequentially(want, { delay: 18, timeout: 20000 }), 22000, 'typing');
      } else {
        await cap(l.evaluate((el, v) => { const proto = Object.getPrototypeOf(el); const d = Object.getOwnPropertyDescriptor(proto, 'value'); if (d && d.set) d.set.call(el, v); else el.value = v; el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: v })); el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: v })); el.dispatchEvent(new Event('change', { bubbles: true })); }, want), 8000, 'js set');
      }
      const now = await cap(l.evaluate((el) => (el.isContentEditable ? String(el.innerText || '') : String(el.value !== undefined ? el.value : el.innerText || ''))), 6000, 'read back').catch(() => null);
      const isPass = await cap(l.evaluate((el) => String(el.type || '')), 4000, 'type').catch(() => '');
      if (now === null || (String(now).length === 0 && want.length)) { tried.push(how + ': empty'); continue; }
      if (isPass === 'password' && String(now).length !== want.length) { tried.push(how + ': ' + String(now).length + '/' + want.length + ' chars'); continue; }
      await cap(l.evaluate((el) => { try { el.blur(); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); } catch (e) {} }), 4000, 'blur').catch(() => {});
      let submitted = false;
      if (submit) {
        await sleep(150);
        await cap(l.press('Enter').catch(() => {}), 5000, 'enter');
        await cap(page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {}), 9000, 'submit nav');
        submitted = true;
        // a div-based form ignores Enter: submit the element's own form instead
        const moved = await cap(page.evaluate(() => location.href), 4000, 'url').catch(() => '');
        if (moved === S_url(page)) {
          await cap(l.evaluate((el) => { const fm = el.form || el.closest('form'); if (fm && fm.requestSubmit) { fm.requestSubmit(); return 1; } if (fm && fm.submit) { fm.submit(); return 1; } return 0; }), 6000, 'requestSubmit').catch(() => {});
          await sleep(600);
        }
      }
      return { ok: true, how, value: now, submitted, tried };
    } catch (e) { tried.push(how + ': ' + String(e.message).split('\n')[0].slice(0, 120)); }
  }
  return { ok: false, why: 'field "' + String(target).slice(0, 50) + '" stayed empty: ' + tried.join('; '), tried };
}
const S_url = (page) => { try { return page.url(); } catch { return ''; } };

export async function click(page, target, { timeout = T() } = {}) {
  let l;
  try { l = await locate(page, target); } catch (e) { return { ok: false, why: e.message }; }
  const url0 = S_url(page);
  try { await cap(l.click({ timeout }), timeout + 3000, 'click ' + String(target).slice(0, 40)); }
  catch (e) {
    // an overlay or an animation in the way: force the click at the element, then its own DOM handler
    try { await cap(l.click({ timeout: 8000, force: true }), 10000, 'forced click'); }
    catch (e2) { try { await cap(l.dispatchEvent('click'), 6000, 'dispatch click'); } catch (e3) { return { ok: false, why: 'could not click "' + String(target).slice(0, 50) + '": ' + String(e.message).split('\n')[0].slice(0, 140) }; } }
  }
  await cap(page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {}), 11000, 'after click');
  await sleep(200);
  return { ok: true, navigated: S_url(page) !== url0 };
}

// Native <select> and the ARIA comboboxes that ignore synthetic clicks. selectOption covers the first;
// for the second the listbox is opened and its option clicked by role and name, with the keyboard as
// the fallback - which is exactly what a person does.
export async function select(page, target, value) {
  const l = await locate(page, target);
  const tag = await cap(l.evaluate((el) => el.tagName), 5000, 'tag').catch(() => '');
  const want = String(value);
  if (String(tag).toUpperCase() === 'SELECT') {
    try {
      await cap(l.selectOption({ label: want }, { timeout: 8000 }), 9000, 'selectOption label');
    } catch (e) {
      try { await cap(l.selectOption(want, { timeout: 8000 }), 9000, 'selectOption value'); }
      catch (e2) {
        const opts = await cap(l.evaluate((el) => [...el.options].map((o) => o.textContent.trim()).slice(0, 15)), 5000, 'options').catch(() => []);
        return { ok: false, why: 'no option "' + want + '"', saw: opts };
      }
    }
    const now = await cap(l.evaluate((el) => el.value), 5000, 'value').catch(() => '');
    return { ok: true, how: 'native', picked: want, now };
  }
  // combobox: open it, then take the option by its accessible name
  await cap(l.click({ timeout: 10000 }), 11000, 'open combobox');
  const opt = page.getByRole('option', { name: want, exact: true }).first();
  try {
    await cap(opt.waitFor({ state: 'visible', timeout: 6000 }), 7000, 'option');
    await cap(opt.click({ timeout: 8000 }), 9000, 'option click');
  } catch (e) {
    const loose = page.getByRole('option', { name: want, exact: false }).first();
    try { await cap(loose.click({ timeout: 6000 }), 7000, 'loose option'); }
    catch (e2) {
      // keyboard: focus, then type the value and press Enter
      await cap(l.focus().catch(() => {}), 4000, 'focus');
      await cap(page.keyboard.type(want, { delay: 25 }).catch(() => {}), 8000, 'type value');
      await cap(page.keyboard.press('Enter').catch(() => {}), 4000, 'enter');
    }
  }
  await sleep(250);
  const now = await cap(l.evaluate((el) => String(el.value || el.textContent || '').trim()), 5000, 'read').catch(() => '');
  return { ok: now.toLowerCase().includes(want.toLowerCase()) || !now, how: 'combobox', picked: want, now };
}

export async function upload(page, target, absPath) {
  const l = await locate(page, target);
  await cap(l.setInputFiles(absPath, { timeout: 15000 }), 17000, 'setInputFiles');
  return { ok: true };
}

export async function waitFor(page, cond, { timeoutMs = 20000 } = {}) {
  const c = typeof cond === 'string' ? { text: cond } : cond || {};
  try {
    if (c.selector) {
      const l = page.locator(c.selector).first();
      if (c.gone) await cap(l.waitFor({ state: 'hidden', timeout: timeoutMs }), timeoutMs + 2000, 'wait hidden');
      else await cap(l.waitFor({ state: 'visible', timeout: timeoutMs }), timeoutMs + 2000, 'wait visible');
      return { ok: true };
    }
    if (c.text) { await cap(page.getByText(c.text, { exact: false }).first().waitFor({ state: 'visible', timeout: timeoutMs }), timeoutMs + 2000, 'wait text'); return { ok: true }; }
    if (c.ready) { await cap(page.waitForLoadState('load', { timeout: timeoutMs }), timeoutMs + 2000, 'wait load'); return { ok: true }; }
    await sleep(200); return { ok: true };
  } catch (e) { return { ok: false, why: String(e.message).split('\n')[0].slice(0, 160) }; }
}

export async function view(page, { chars = 3500 } = {}) {
  return await cap(page.evaluate((max) => {
    document.querySelectorAll('[data-hubid]').forEach((e) => e.removeAttribute('data-hubid'));
    const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const sel = 'a[href],button,input,select,textarea,[role=button],[role=link],[role=tab],[role=combobox],[role=checkbox],[role=switch],[contenteditable=true],[onclick]';
    const all = [];
    const walk = (root) => { for (const el of root.querySelectorAll(sel)) all.push(el); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot); };
    walk(document);
    const items = all.filter((e) => e.type !== 'hidden' && vis(e)).slice(0, 80).map((e, i) => {
      e.setAttribute('data-hubid', String(i + 1));
      const t = (e.innerText || e.value || e.getAttribute('aria-label') || e.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 70);
      return '[' + (i + 1) + '] ' + e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.type ? ':' + e.type : '') + ' "' + t + '"';
    });
    return { url: location.href, title: document.title, text: (document.body ? document.body.innerText : '').replace(/\n{3,}/g, '\n\n').slice(0, max), items };
  }, chars), 12000, 'view');
}

export async function shot(page, { full = false, selector = '' } = {}) {
  if (selector) {
    const l = await locate(page, selector);
    const buf = await cap(l.screenshot({ timeout: 20000 }), 22000, 'element screenshot');
    return { ok: true, buf };
  }
  const buf = await cap(page.screenshot({ fullPage: !!full, timeout: 25000 }), 27000, 'screenshot');
  return { ok: true, buf };
}

// Cookies and storage for reuse, written next to the profile: a login can be restored without the
// password, and a run that starts later picks up where the last one stopped.
export async function saveState(page, name = 'main') {
  const dir = PROFDIR('main'); fs.mkdirSync(dir, { recursive: true });
  const st = await cap(page.context().storageState(), 15000, 'storageState');
  const f = path.join(dir, 'storage.json');
  fs.writeFileSync(f, JSON.stringify(st), { mode: 0o600 });
  return { file: f, cookies: st.cookies.length, origins: st.origins.length };
}

export const info = () => (shared ? [...shared.pages.entries()].map(([name, page]) => ({ name, dir: shared.dir, headful: shared.headful, url: (() => { try { return page.url(); } catch { return ''; } })() })) : []);

// ---- human-like input ----
// A person does not move a mouse in a straight line at a constant speed, and a captcha that sees one
// does not believe the click. These helpers are used for every click that matters, on any site.
let lastX = 640, lastY = 400;
const rnd = (a, b) => a + Math.random() * (b - a);
export async function humanMove(page, x, y, { steps } = {}) {
  const n = steps || Math.round(rnd(20, 40));
  const cx = (lastX + x) / 2 + rnd(-60, 60), cy = (lastY + y) / 2 + rnd(-40, 40);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    // ease-in-out along a quadratic curve, with a little hand tremor
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const px = (1 - e) * (1 - e) * lastX + 2 * (1 - e) * e * cx + e * e * x;
    const py = (1 - e) * (1 - e) * lastY + 2 * (1 - e) * e * cy + e * e * y;
    await page.mouse.move(px + rnd(-1.5, 1.5), py + rnd(-1.5, 1.5)).catch(() => {});
    await sleep(rnd(4, 14) * (Math.random() < 0.15 ? 3 : 1));
  }
  lastX = x; lastY = y;
}
export async function humanClick(page, x, y, { dwell = [150, 600], after = [200, 800], jitter = 2 } = {}) {
  await humanMove(page, x + rnd(-jitter, jitter), y + rnd(-jitter, jitter));
  await sleep(rnd(dwell[0], dwell[1]));
  await page.mouse.down().catch(() => {});
  await sleep(rnd(40, 110));
  await page.mouse.up().catch(() => {});
  await sleep(rnd(after[0], after[1]));
}
export async function humanScroll(page, times = 2) {
  for (let i = 0; i < times; i++) {
    await page.mouse.wheel(0, Math.round(rnd(120, 380))).catch(() => {});
    await sleep(rnd(250, 700));
  }
}
export async function humanPause(min = 800, max = 2200) { await sleep(rnd(min, max)); }

// A human click on an element: bring it into view first (a coordinate below the fold goes nowhere,
// which is exactly why a submit button at y=983 in a 900px window never fired), then move like a hand.
export async function humanClickLocator(page, locator, opts = {}) {
  await locator.scrollIntoViewIfNeeded({ timeout: 6000 }).catch(() => {});
  const b = await locator.boundingBox().catch(() => null);
  if (!b) throw new Error('no box for that element');
  const vp = page.viewportSize();
  let x = b.x + b.width / 2, y = b.y + b.height / 2;
  if (vp) { x = Math.max(4, Math.min(vp.width - 4, x)); y = Math.max(4, Math.min(vp.height - 4, y)); }
  await humanClick(page, x, y, opts);
  return { x, y, box: b, inView: !vp || (b.y >= -2 && b.y + b.height <= vp.height + 2) };
}

// The picture challenge renders a beat after its frame appears, and the frame is recreated between
// rounds. Wait for the grid itself instead of assuming it is there.
export async function waitChallenge(page, { timeoutMs = 20000 } = {}) {
  const until = Date.now() + timeoutMs;
  let last = 0;
  while (Date.now() < until) {
    const fr = page.frames().find((f) => /recaptcha.*bframe/i.test(f.url()));
    if (fr) { const n = await fr.locator('td').count().catch(() => 0); last = n; if (n) return { frame: fr, cells: n }; }
    await sleep(400);
  }
  return { frame: null, cells: last };
}

// ---- verified interaction: do the thing, then prove the page changed ----
// These are the helpers every flow uses (signup, login, checkout, captcha). Each one brings the
// element into view, acts like a person, and then reads the page back to see whether it worked,
// retrying by a different route instead of reporting success on a click that did nothing.
export async function stateOf(page) {
  try {
    return await page.evaluate(() => {
      const t = document.body ? String(document.body.innerText || '') : '';
      let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
      return { url: location.href, len: t.length, hash: h.toString(16), text: t.slice(0, 300) };
    });
  } catch { return { url: '', len: 0, hash: '', text: '' }; }
}
export const changed = (a, b) => !a || !b || a.url !== b.url || a.hash !== b.hash;

export async function clickVerified(page, target, { expect, timeoutMs = 12000, tries = 3 } = {}) {
  const before = await stateOf(page);
  let last = 'no attempt';
  for (let i = 0; i < tries; i++) {
    try {
      const l = await locate(page, target, { timeout: 6000 });
      if (i === 0) await humanClickLocator(page, l, { dwell: [150, 600] });
      else if (i === 1) await l.click({ timeout: 8000 });            // the driver's own hit-tested click
      else { await l.scrollIntoViewIfNeeded({ timeout: 4000 }).catch(() => {}); await l.dispatchEvent('click'); }
      await sleep(600);
      const after = await stateOf(page);
      if (expect ? expect(after, before) : changed(before, after)) return { ok: true, how: ['hand', 'driver', 'dispatch'][i], after };
      last = 'nothing changed after ' + ['a hand click', 'a driver click', 'a dispatched click'][i];
    } catch (e) { last = e.message.split('\n')[0].slice(0, 120); }
    await sleep(400);
  }
  return { ok: false, why: last, before };
}

export async function typeVerified(page, target, text, { timeoutMs = 12000 } = {}) {
  const want = String(text ?? '');
  const l = await locate(page, target);
  await l.waitFor({ state: 'visible', timeout: timeoutMs }).catch(() => {});
  const read = () => l.evaluate((el) => (el.isContentEditable ? String(el.innerText || '') : String(el.value ?? ''))).catch(() => null);
  for (const how of ['keys', 'fill', 'native']) {
    try {
      await humanClickLocator(page, l, { dwell: [120, 400] }).catch(() => {});
      await l.press('Control+A').catch(() => {});
      await l.press('Backspace').catch(() => {});
      if (how === 'keys') await l.pressSequentially(want, { delay: 110 });
      else if (how === 'fill') await l.fill(want, { timeout: 8000 });
      else await l.evaluate((el, v) => { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value'); if (d && d.set) d.set.call(el, v); else el.value = v; el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: v })); el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: v })); el.dispatchEvent(new Event('change', { bubbles: true })); }, want);
      await sleep(200);
      const now = await read();
      const type = await l.evaluate((el) => String(el.type || '')).catch(() => '');
      const okLen = type === 'password' ? String(now || '').length === want.length : String(now || '').length > 0;
      if (okLen) { await l.evaluate((el) => { try { el.blur(); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); } catch {} }).catch(() => {}); return { ok: true, how, value: now }; }
    } catch (e) { /* try the next method */ }
  }
  return { ok: false, why: 'the field would not take the text by keystrokes, fill or the native setter' };
}

// Submit and make sure the page actually moved: click, wait, check; then Enter; then click again.
export async function submitVerified(page, target = 'Submit', { timeoutMs = 15000 } = {}) {
  const before = await stateOf(page);
  const r1 = await clickVerified(page, target, { timeoutMs });
  if (r1.ok) return { ok: true, how: 'click', after: r1.after };
  await page.keyboard.press('Enter').catch(() => {});
  await sleep(1200);
  const afterEnter = await stateOf(page);
  if (changed(before, afterEnter)) return { ok: true, how: 'enter', after: afterEnter };
  const r2 = await clickVerified(page, target, { timeoutMs });
  if (r2.ok) return { ok: true, how: 'second click', after: r2.after };
  return { ok: false, why: 'the submit did not change the page (click, Enter, click again all failed)', before };
}
