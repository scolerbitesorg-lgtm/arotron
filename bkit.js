// The browser engine, at the CDP level.
//
// Why this file exists: Puppeteer's high level helpers (page.$, elementHandle.type,
// elementHandle.screenshot, Runtime.callFunctionOn) can stall forever on a real page - a JS
// dialog, a wedged main thread or a destroyed execution context leaves the call pending with no
// error, and the whole turn dies on a timeout that names nothing. Everything here talks to
// Runtime.evaluate / DOM / Input / Page directly, and every single call has a hard deadline and
// one retry, so a stuck call becomes a named error instead of a silent hang.
//
// It also carries the parts a form actually needs: find an element through shadow roots and
// same-origin frames, click it with real mouse events at its own centre, fill it by clearing,
// focusing, inserting text, blurring and reading the value back, drive ARIA comboboxes with the
// keyboard when their option list ignores synthetic clicks, and wait on a DOM condition instead
// of network idle.
import fs from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CALL_MS = () => Number(process.env.HUB_CDP_MS || 8000);
const ACTION_MS = () => Number(process.env.HUB_ACT_MS || 30000);

// helpers available inside every evaluated body: shadow-piercing query, frame offset, visibility,
// a readable label for an element, and the native value setter React actually listens to.
const PRE = `
const __all = (root, out=[]) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) __all(el.shadowRoot, out); } return out; };
const __deep = (sel, root) => { root = root || document; try { const e = root.querySelector(sel); if (e) return e; } catch (e) {} for (const el of __all(root)) { if (el.shadowRoot) { try { const e = el.shadowRoot.querySelector(sel); if (e) return e; } catch (e) {} } } return null; };
const __hit = (t) => { let el = __deep(t); if (el) return el; for (const fr of document.querySelectorAll('iframe,frame')) { let d = null; try { d = fr.contentDocument; } catch (e) { continue; } if (!d) continue; let e2 = null; try { e2 = d.querySelector(t); } catch (e) {} if (!e2) e2 = __deep(t, d); if (e2) return e2; } return null; };
const __vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0' && r.bottom > -4000 && r.top < 4000; };
const __lab = (e) => e ? ((e.innerText || e.value || e.getAttribute('aria-label') || e.placeholder || e.title || '').trim().replace(/\\s+/g, ' ').slice(0, 80)) : '';
const __name = (e) => e ? (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.getAttribute('name') ? '[' + e.getAttribute('name') + ']' : '') + (e.getAttribute('aria-label') ? '{' + e.getAttribute('aria-label') + '}' : '')) : 'none';
// the frame offset: an element inside an iframe reports coordinates relative to that frame
const __off = (e) => { let x = 0, y = 0, d = e.ownerDocument; while (d) { const w = d.defaultView; const fe = w && w.frameElement; if (!fe) break; const r = fe.getBoundingClientRect(); x += r.left; y += r.top; d = fe.ownerDocument; } return { x, y }; };
const __box = (e, scroll) => { if (scroll) { try { e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (x) { try { e.scrollIntoView(); } catch (y) {} } } const r = e.getBoundingClientRect(); const o = __off(e); return { x: Math.round(o.x + r.left + r.width / 2), y: Math.round(o.y + r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(o.y + r.top), left: Math.round(o.x + r.left) }; };
const __setVal = (el, v) => { const proto = Object.getPrototypeOf(el); const d = Object.getOwnPropertyDescriptor(proto, 'value'); if (d && d.set) d.set.call(el, v); else el.value = v; el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: v })); el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: v })); el.dispatchEvent(new Event('change', { bubbles: true })); };
`;

const aliveError = (m) => /Target closed|Session closed|Target crashed|Protocol error|Inspector\.detached|detached from target|Cannot find context|Execution context was destroyed|No target with given id/i.test(String(m));

// One kit per page: a CDP session, the dialog handler, the context map and a navigation counter.
export async function kit(page) {
  if (!page) throw new Error('bkit: no page');
  if (page.__kit && !page.__kit.closed) return page.__kit;
  const s = await page.createCDPSession();
  const K = { page, s, dead: '', wedged: 0, nav: 0, ctxs: new Map(), t0: Date.now(), calls: 0, slow: 0 };
  K.send = (method, params = {}, ms) => {
    if (K.dead) return Promise.reject(new Error('page is gone: ' + K.dead));
    K.calls++;
    const limit = ms || CALL_MS();
    const t0 = Date.now();
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(method + ' got no answer in ' + limit + 'ms')), limit); });
    return Promise.race([s.send(method, params).then((r) => { const dt = Date.now() - t0; if (dt > limit / 2) K.slow++; return r; }, (e) => { if (aliveError(e.message)) { K.dead = String(e.message).slice(0, 120); } throw e; }), timeout]).finally(() => clearTimeout(timer));
  };
  // A JS dialog blocks every evaluate on the page until it is answered. Answer it instead of
  // letting the next call hang.
  try {
    await K.send('Page.enable', {}, 4000);
    await K.send('Runtime.enable', {}, 4000);
  } catch (e) { K.dead = String(e.message).slice(0, 120); }
  s.on('Page.javascriptDialogOpening', (ev) => { K.lastDialog = ev; K.send('Page.handleJavaScriptDialog', { accept: true, promptText: '' }, 4000).catch(() => {}); });
  s.on('Page.frameNavigated', () => { K.nav++; });
  s.on('Runtime.executionContextCreated', (ev) => { const c = ev.context; if (c && c.auxData && c.auxData.frameId) K.ctxs.set(c.auxData.frameId, { id: c.id, origin: c.origin, name: c.name, frameId: c.auxData.frameId, main: !!c.auxData.isDefault }); });
  s.on('Runtime.executionContextDestroyed', (ev) => { for (const [k, v] of K.ctxs) if (v.id === ev.executionContextId) K.ctxs.delete(k); });
  s.on('Runtime.executionContextsCleared', () => K.ctxs.clear());
  s.on('Inspector.targetCrashed', () => { K.dead = 'the page crashed'; });
  page.__kit = K;
  return K;
}

// Runtime.evaluate with a deadline, one retry after terminating a runaway script, and by-value
// results. This is the replacement for page.evaluate / callFunctionOn everywhere.
export async function evaluate(K, body, args = [], { ms, contextId } = {}) {
  const expr = `(async () => { ${PRE}\nconst __a = ${JSON.stringify(args || [])};\n${body} })()`;
  const params = { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true, timeout: ms || Math.min(CALL_MS() * 2, 12000) };
  if (contextId) params.contextId = contextId;
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await K.send('Runtime.evaluate', params, (ms || 12000) + 3000);
      if (r.exceptionDetails) {
        const d = r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'page error';
        if (/Execution context was destroyed|Cannot find context|Inspector\.detached/i.test(d) && attempt < 2) { await sleep(120); continue; }
        throw new Error(String(d).split('\n')[0].slice(0, 200));
      }
      return r.result?.value;
    } catch (e) {
      last = e;
      const m = String(e.message);
      if (/no answer in/.test(m)) { K.wedged++; await K.send('Runtime.terminateExecution', {}, 3000).catch(() => {}); await sleep(150); continue; }
      if (/context was destroyed|Cannot find context/i.test(m) && attempt < 2) { await sleep(200); continue; }
      break;
    }
  }
  throw last;
}

// Is the page still answering? Cheap and bounded: anything else is treated as gone.
export async function alive(K) {
  if (!K || K.dead) return false;
  try { const v = await evaluate(K, 'return 1', [], { ms: 2500 }); return v === 1; } catch { return false; }
}

// Find an element by CSS selector, visible text or a numbered [data-hubid], through shadow roots.
// Returns the box, the frame context, and what sits at its centre (so an overlay is named, not guessed).
export async function find(K, target, { kind = 'any', scroll = true, mustBeVisible = true } = {}) {
  const t = String(target ?? '');
  const isNum = /^\d+$/.test(t);
  const body = `
    const t = __a[0], isNum = __a[1], kind = __a[2], scroll = __a[3], mustBe = __a[4];
    const pick = (el) => ({ ok: true, box: __box(el, scroll), name: __name(el), label: __lab(el), tag: el.tagName.toLowerCase(), type: (el.type || ''), disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true', editable: !!(el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName)) });
    if (isNum) { const el = document.querySelector('[data-hubid="' + t + '"]'); if (el) return pick(el); }
    if (!isNum) {
      try { const el = __hit(t); if (el && (!mustBe || __vis(el))) return pick(el); } catch (e) {}
      // visible text, exact match first, then the shortest containing match
      const low = t.toLowerCase();
      if (low) {
        const cands = __all(document).filter((e) => __vis(e) && /^(a|button|input|label|summary|li|div|span|td|h1|h2|h3|p|img|svg|use|select|option)$/i.test(e.tagName) && __lab(e).toLowerCase().includes(low));
        const exact = cands.filter((e) => __lab(e).toLowerCase() === low);
        const pool = (exact.length ? exact : cands).sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
        if (pool[0]) return pick(pool[0]);
      }
    }
    return { ok: false };
  `;
  const r = await evaluate(K, body, [t, isNum, kind, scroll, mustBeVisible]);
  if (!r || !r.ok) return { ok: false };
  return r;
}

// Real mouse events at the element's own centre. Hover, then press, then release, with the small
// delays a person's hand has; a synthetic .click() is not the same event and React widgets know it.
export async function clickAt(K, x, y, { settleMs = 120 } = {}) {
  await K.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 3, y: y - 3, button: 'none', buttons: 0 }, 4000).catch(() => {});
  await K.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 }, 4000).catch(() => {});
  await sleep(25);
  await K.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }, 4000);
  await sleep(45);
  await K.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 }, 4000);
  if (settleMs) await sleep(settleMs);
}

export async function click(K, target, { waitNav = true, settleMs = 150 } = {}) {
  const f = await find(K, target);
  if (!f.ok) return { ok: false, why: 'nothing on the page matches ' + String(target).slice(0, 80) };
  if (f.disabled) return { ok: false, why: f.name + ' is DISABLED (the form has not accepted the input yet)', found: f };
  const nav0 = K.nav;
  await clickAt(K, f.box.x, f.box.y, { settleMs });
  // did it navigate? wait for the counter, not for network idle
  if (waitNav) {
    for (let i = 0; i < 40 && K.nav === nav0; i++) await sleep(100);
  }
  return { ok: true, found: f, navigated: K.nav !== nav0 };
}

// Fill a field the way a person does, then prove it took: clear, focus, insert, blur, read back.
// Three escalating methods, and the answer always says which one worked.
export async function fill(K, target, text, { submit = false, verify = true, blur = true } = {}) {
  const want = String(text ?? '');
  let f = await find(K, target);
  if (!f.ok) {
    // the field may mount a beat after the page: wait for it, bounded
    for (let i = 0; i < 20 && !f.ok; i++) { await sleep(250); f = await find(K, target); }
  }
  if (!f.ok) return { ok: false, why: 'field not found: ' + String(target).slice(0, 80) };
  const sel = String(target);
  const readBack = async () => evaluate(K, `
    const el = __hit(__a[0]); if (!el) return null;
    if (el.isContentEditable) return String(el.innerText || '');
    return el.value === undefined ? String(el.innerText || '') : String(el.value);
  `, [sel]).catch(() => null);
  const focusField = async () => evaluate(K, `
    const el = __hit(__a[0]); if (!el) return false;
    try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) {}
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (x) {} }
    const a = el.ownerDocument.activeElement;
    return a === el || (a && a.contains && a.contains(el));
  `, [sel]).catch(() => false);

  const clear = async () => {
    await K.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 65, code: 'KeyA', key: 'a', modifiers: 2 }, 3000).catch(() => {});
    await K.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 65, code: 'KeyA', key: 'a', modifiers: 2 }, 3000).catch(() => {});
    await K.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 8, code: 'Backspace', key: 'Backspace' }, 3000).catch(() => {});
    await K.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 8, code: 'Backspace', key: 'Backspace' }, 3000).catch(() => {});
  };
  const insert = (s) => K.send('Input.insertText', { text: s }, 6000).catch(() => {});
  const keys = (s) => keysTyped(K, s);
  const setNative = (s) => evaluate(K, `const el = __hit(__a[0]); if (!el) return false; __setVal(el, __a[1]); return true;`, [sel, s]).catch(() => false);

  const methods = ['insert', 'keys', 'native'];
  const tried = [];
  for (const how of methods) {
    // a real click first: it is what dismisses an autofill dropdown and lands focus where a person's would
    const box = await find(K, sel);
    if (box.ok) await clickAt(K, box.box.x, box.box.y, { settleMs: 60 });
    await focusField();
    await clear();
    await sleep(50);
    if (how === 'insert') await insert(want);
    else if (how === 'keys') await keys(want);
    else await setNative(want);
    await sleep(120);
    let now = await readBack();
    // some widgets format or truncate as you type; only an empty read is a failure
    if (verify && (now === null || String(now).length === 0) && want.length) {
      tried.push(how + ': empty');
      continue;
    }
    // a password field that swallowed characters looks fine masked, so compare lengths there
    if (verify && f.type === 'password' && String(now || '').length !== want.length) {
      tried.push(how + ': ' + String(now || '').length + '/' + want.length + ' chars');
      continue;
    }
    if (blur) await evaluate(K, `const el = __hit(__a[0]); if (el) { try { el.blur(); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); } catch (e) {} } return 1;`, [sel]).catch(() => {});
    let submitted = false;
    if (submit) {
      await sleep(150);
      const nav0 = K.nav;
      await K.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 13, code: 'Enter', key: 'Enter' }, 3000).catch(() => {});
      await K.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 13, code: 'Enter', key: 'Enter' }, 3000).catch(() => {});
      for (let i = 0; i < 25 && K.nav === nav0; i++) await sleep(100);
      submitted = K.nav !== nav0;
      if (!submitted) {
        // Enter did nothing (a div-based form), so submit through the element's own form
        submitted = await evaluate(K, `const el = __hit(__a[0]); if (!el) return false; const fm = el.form || el.closest('form'); if (fm && fm.requestSubmit) { fm.requestSubmit(); return true; } if (fm && fm.submit) { fm.submit(); return true; } return false;`, [sel]).catch(() => false);
        await sleep(400);
      }
    }
    return { ok: true, how, value: now, found: f, submitted, tried };
  }
  const at = await evaluate(K, `const a = document.activeElement; return __name(a) + ' | ' + __name(document.elementFromPoint(window.innerWidth/2, window.innerHeight/2));`, []).catch(() => 'unknown');
  return { ok: false, why: 'the field "' + String(target).slice(0, 60) + '" stayed empty after 3 methods (' + tried.join('; ') + '). Focus was on ' + at + '.', found: f };
}

// Real per-character key events. Input.insertText is ignored by some controlled inputs.
export async function keysTyped(K, text) {
  for (const ch of String(text)) {
    const code = /[0-9]/.test(ch) ? 48 + Number(ch) : /[a-zA-Z]/.test(ch) ? ch.toUpperCase().charCodeAt(0) : ch.charCodeAt(0);
    const codeName = /[0-9]/.test(ch) ? 'Digit' + ch : /[a-zA-Z]/.test(ch) ? 'Key' + ch.toUpperCase() : '';
    await K.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch, code: codeName, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }, 3000).catch(() => {});
    await K.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: codeName, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }, 3000).catch(() => {});
    await sleep(12);
  }
}

const key = async (K, code, vk, name) => {
  await K.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: vk, code, key: name }, 3000).catch(() => {});
  await K.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: vk, code, key: name }, 3000).catch(() => {});
  await sleep(60);
};

// Native <select>: set the value the way React reads it, then confirm the widget agrees.
export async function selectNative(K, target, value) {
  const r = await evaluate(K, `
    const el = __hit(__a[0]); if (!el) return { ok: false, why: 'no element' };
    const want = String(__a[1]).trim().toLowerCase();
    const opts = [...(el.options || [])].map((o, i) => ({ i, v: String(o.value), t: String(o.textContent || '').trim() }));
    const hit = opts.find((o) => o.v.toLowerCase() === want) || opts.find((o) => o.t.toLowerCase() === want) || opts.find((o) => o.t.toLowerCase().includes(want) || o.v.toLowerCase().includes(want));
    if (!hit) return { ok: false, why: 'no option matches ' + __a[1], opts: opts.slice(0, 12).map((o) => o.t || o.v) };
    el.selectedIndex = hit.i;
    __setVal(el, hit.v);
    return { ok: true, picked: hit.t || hit.v, now: String(el.value) };
  `, [String(target), String(value)]).catch((e) => ({ ok: false, why: String(e.message).slice(0, 160) }));
  return r;
}

// An ARIA combobox (Instagram's birthday, most design systems' date pickers): click it open, find the
// option by its text, and click that option's own centre. Synthetic .click() is ignored by React, so
// if the option click does not take, the keyboard drives it: arrows to the index, then Enter.
export async function pick(K, target, value) {
  const want = String(value).trim();
  const f = await find(K, target);
  if (!f.ok) return { ok: false, why: 'combobox not found: ' + String(target).slice(0, 80) };
  const readText = async () => evaluate(K, `
    const el = __hit(__a[0]); if (!el) return '';
    const own = String(el.value || el.textContent || el.getAttribute('aria-label') || '').trim();
    const act = el.getAttribute('aria-activedescendant');
    const sel = act ? document.getElementById(act) : null;
    return (sel ? String(sel.textContent || '').trim() : '') + '|' + own;
  `, [String(target)]).catch(() => '');
  const optionsNow = async () => evaluate(K, `
    const boxes = [...document.querySelectorAll('[role=listbox],[role=menu],ul[role=listbox]')];
    const out = [];
    for (const b of boxes) { for (const o of b.querySelectorAll('[role=option],[role=menuitem],li')) { if (!__vis(o)) continue; out.push({ box: __box(o, false), text: String(o.textContent || '').trim().slice(0, 60), value: o.getAttribute('data-value') || o.getAttribute('value') || '' }); } }
    // some widgets render options straight onto the body with no listbox role
    if (!out.length) for (const o of document.querySelectorAll('[role=option]')) { if (__vis(o)) out.push({ box: __box(o, false), text: String(o.textContent || '').trim().slice(0, 60), value: o.getAttribute('data-value') || o.getAttribute('value') || '' }); }
    return out;
  `, []).catch(() => []);

  for (let attempt = 1; attempt <= 2; attempt++) {
    const box = await find(K, target);
    if (box.ok) await clickAt(K, box.box.x, box.box.y, { settleMs: 250 });
    let opts = [];
    for (let i = 0; i < 16; i++) { opts = await optionsNow(); if (opts.length) break; await sleep(150); }
    if (!opts.length) return { ok: false, why: 'clicking the combobox did not open a list of options', found: f };
    const low = want.toLowerCase();
    let idx = opts.findIndex((o) => o.text.toLowerCase() === low);
    if (idx < 0) idx = opts.findIndex((o) => o.text.toLowerCase().startsWith(low));
    if (idx < 0) idx = opts.findIndex((o) => String(o.value) === want);
    if (idx < 0) idx = opts.findIndex((o) => o.text.toLowerCase().includes(low));
    if (idx < 0) return { ok: false, why: 'no option matches "' + want + '"', saw: opts.map((o) => o.text).slice(0, 14) };
    // the option's own centre, with real mouse events
    await clickAt(K, opts[idx].box.x, opts[idx].box.y, { settleMs: 300 });
    let now = await readText();
    if (now.toLowerCase().includes(low)) return { ok: true, how: 'mouse', picked: opts[idx].text, now, attempt };
    // keyboard: arrows from the top of the list to the wanted index, then Enter
    await evaluate(K, `const el = __hit(__a[0]); if (el) { try { el.focus(); } catch (e) {} } return 1;`, [String(target)]).catch(() => {});
    await key(K, 'Home', 36, 'Home').catch(() => {});
    for (let i = 0; i <= idx; i++) await key(K, 'ArrowDown', 40, 'ArrowDown');
    await key(K, 'Enter', 13, 'Enter');
    await sleep(250);
    now = await readText();
    if (now.toLowerCase().includes(low)) return { ok: true, how: 'keyboard', picked: opts[idx].text, now, attempt };
  }
  return { ok: false, why: 'the combobox would not take "' + want + '" by mouse or keyboard', found: f };
}

// Wait on a DOM condition. This is what replaces "wait for network idle": a page is ready when the
// thing you need is there, not when every beacon has gone quiet.
export async function waitFor(K, cond, { timeoutMs = 15000, pollMs = 150 } = {}) {
  const until = Date.now() + timeoutMs;
  const c = typeof cond === 'string' ? { text: cond } : cond || {};
  let last = '';
  while (Date.now() < until) {
    try {
      const r = await evaluate(K, `
        const c = __a[0];
        if (c.selector) { const el = __deep(c.selector); if (c.gone) { if (!el || !__vis(el)) return 'gone'; } else if (el && (!c.visible || __vis(el))) return 'here'; }
        if (c.text) { const t = (document.body ? document.body.innerText : '').toLowerCase(); if (t.includes(String(c.text).toLowerCase())) return 'text'; }
        if (c.ready) { if (document.readyState === 'complete') return 'ready'; }
        if (!c.selector && !c.text && !c.ready) return 'none';
        return '';
      `, [c], { ms: 4000 }).catch(() => '');
      last = r || last;
      if (r) return { ok: true, how: r };
    } catch (e) { last = String(e.message).slice(0, 80); }
    await sleep(pollMs);
  }
  return { ok: false, why: 'waited ' + Math.round(timeoutMs / 1000) + 's for ' + JSON.stringify(c).slice(0, 120) + (last ? ' (last: ' + last + ')' : '') };
}

// A screenshot straight from the compositor, optionally clipped to one element. No element handle.
export async function shot(K, { full = false, selector = '', quality } = {}) {
  let clip;
  if (selector) {
    const f = await find(K, selector, { scroll: true });
    if (!f.ok) return { ok: false, why: 'nothing matches ' + String(selector).slice(0, 80) };
    clip = { x: Math.max(0, f.box.left - 4), y: Math.max(0, f.box.top - 4), width: Math.max(8, f.box.w + 8), height: Math.max(8, f.box.h + 8), scale: 1 };
  }
  const params = { format: quality ? 'jpeg' : 'png', captureBeyondViewport: !!full };
  if (quality) params.quality = quality;
  if (full) {
    const m = await K.send('Page.getLayoutMetrics', {}, 6000).catch(() => null);
    const w = Math.ceil(m?.cssContentSize?.width || m?.contentSize?.width || 0);
    const h = Math.ceil(m?.cssContentSize?.height || m?.contentSize?.height || 0);
    if (w && h) params.clip = { x: 0, y: 0, width: w, height: Math.min(h, 12000), scale: 1 };
  } else if (clip) params.clip = clip;
  const r = await K.send('Page.captureScreenshot', params, 20000);
  return { ok: true, buf: Buffer.from(r.data, 'base64') };
}

// Upload a file into a page's file input without an OS dialog: DOM.setFileInputFiles wants the
// backend node id, which is the one path that works even when the input is hidden behind a label.
export async function upload(K, selector, absPath) {
  const doc = await K.send('DOM.getDocument', { depth: -1, pierce: true }, 8000);
  const q = await K.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: String(selector) }, 6000);
  if (!q || !q.nodeId) return { ok: false, why: 'no file input matches ' + String(selector).slice(0, 60) };
  await K.send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [absPath] }, 8000);
  return { ok: true, nodeId: q.nodeId };
}

// What the page is right now: url, title, text and the numbered interactive elements. The numbered
// list is how a model picks its next click, so it is built the same way every time.
export async function view(K, { chars = 3500 } = {}) {
  const d = await evaluate(K, `
    document.querySelectorAll('[data-hubid]').forEach((e) => e.removeAttribute('data-hubid'));
    const els = __all(document).filter((e) => e.matches && e.matches('a[href],button,input,select,textarea,[role=button],[role=link],[role=tab],[role=combobox],[role=checkbox],[role=switch],[contenteditable=true],[onclick]') && e.type !== 'hidden' && __vis(e)).slice(0, 80);
    const items = els.map((e, i) => { e.setAttribute('data-hubid', String(i + 1)); const t = __lab(e); const href = e.tagName === 'A' ? (e.getAttribute('href') || '').slice(0, 70) : ''; return '[' + (i + 1) + '] ' + __name(e) + ' "' + t + '"' + (href ? ' -> ' + href : ''); });
    const text = (document.body ? (document.body.innerText || document.body.textContent || '') : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, __a[0]);
    return { url: location.href, title: document.title, text, items, ready: document.readyState };
  `, [chars]).catch((e) => ({ err: String(e.message).slice(0, 200) }));
  if (d.err) return { err: d.err };
  return d;
}

export const describeFill = (r, target) => r.ok
  ? 'filled ' + String(target).slice(0, 40) + ' (' + r.how + '), value now ' + (String(r.value).length > 60 ? String(r.value).slice(0, 60) + '…' : JSON.stringify(String(r.value))) + (r.submitted ? ', form submitted' : '')
  : 'error: ' + r.why;
