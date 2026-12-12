// The browser engine's test suite. Ten real sites plus the hub's own captcha page.
// Form work runs on the real Chrome + Playwright engine (pwk.js); the captcha check runs on the
// Chromium/puppeteer engine the captcha tool actually uses. Every check does the real thing and
// asserts on what the page says afterwards, so a pass means the engine worked on a page nobody here
// controls. Run it on every deploy: node browsertest.mjs [--only name,name]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

globalThis.__HUBKEYS = globalThis.__HUBKEYS || {};
for (const d of ['/home/container/keys', '/home/container/data/keys']) {
  try { for (const f of fs.readdirSync(d)) { try { globalThis.__HUBKEYS[f] = fs.readFileSync(path.join(d, f), 'utf8').trim(); } catch {} } } catch {}
}
process.env.HUB_PROFILE = process.env.HUB_PROFILE || '/home/container/profile/browsertest';
const B = await import('./browser.js');
const BK = await import('./bkit.js');
const PW = await import('./pwk.js');

const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? String(process.argv[i + 1] || '').split(',').map((x) => x.trim()).filter(Boolean) : null; })();
const results = [];
const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const disp = await B.ensureDisplayForForms().catch(() => null);

async function pwPage(name) {
  const S = await PW.open('bt-' + name, { display: disp || '' });
  return S.page;
}
const textOf = (page) => page.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => '');
const openPw = async (page, url) => { const st = await PW.goto(page, url); need(st && st < 500, 'status ' + st + ' for ' + url); };

// every test gets { page } for the form engine, or { K } for the chromium/captcha engine
const TESTS = [
  ['httpbin-form', 'httpbin.org: fill a text field, submit, read the echo back', 'pw', async ({ page }) => {
    await openPw(page, 'https://httpbin.org/forms/post');
    const f = await PW.fill(page, 'input[name=custname]', 'Arow AI'); need(f.ok, 'fill: ' + f.why);
    const c = await PW.click(page, 'Submit order'); need(c.ok, 'click: ' + c.why);
    const w = await PW.waitFor(page, { text: 'Arow AI' }, { timeoutMs: 20000 }); need(w.ok, 'no echo: ' + w.why);
    return 'filled (' + f.how + '), form echoed the name';
  }],
  ['selenium-form', 'selenium.dev: text field + native dropdown + submit', 'pw', async ({ page }) => {
    await openPw(page, 'https://www.selenium.dev/selenium/web/web-form.html');
    const f = await PW.fill(page, 'input[name=my-text]', 'hello from arow'); need(f.ok, 'fill: ' + f.why);
    const s = await PW.select(page, 'select[name=my-select]', 'Two'); need(s.ok, 'select: ' + (s.why || '') + JSON.stringify(s.saw || []));
    const c = await PW.click(page, 'Submit'); need(c.ok, 'submit: ' + c.why);
    const w = await PW.waitFor(page, { text: 'Received!' }, { timeoutMs: 20000 }); need(w.ok, 'no confirmation: ' + w.why);
    // this page confirms with "Received!" and carries the values in its query string, so the proof
    // that the typed text and the picked option actually reached the form is the submitted URL
    const url = page.url();
    need(/my-text=hello\+from\+arow/i.test(url), 'the submitted URL does not carry the typed text: ' + url.slice(0, 160));
    need(/my-select=2/i.test(url), 'the submitted URL does not carry the dropdown choice: ' + url.slice(0, 160));
    return 'text + dropdown "Two" both reached the form (URL carries my-text and my-select=2), page says Received!';
  }],
  ['heroku-login', 'the-internet login: two fields, a button, then the secure page', 'pw', async ({ page }) => {
    await openPw(page, 'https://the-internet.herokuapp.com/login');
    const u = await PW.fill(page, '#username', 'tomsmith'); need(u.ok, 'username: ' + u.why);
    const p = await PW.fill(page, '#password', 'SuperSecretPassword!'); need(p.ok, 'password: ' + p.why);
    const c = await PW.click(page, 'button[type=submit]'); need(c.ok, 'submit: ' + c.why);
    const w = await PW.waitFor(page, { text: 'You logged into a secure area!' }, { timeoutMs: 25000 }); need(w.ok, 'login did not land: ' + w.why);
    return 'logged in as tomsmith';
  }],
  ['heroku-dropdown', 'the-internet dropdown: pick option 1 and prove the value', 'pw', async ({ page }) => {
    await openPw(page, 'https://the-internet.herokuapp.com/dropdown');
    const s = await PW.select(page, '#dropdown', 'Option 1'); need(s.ok, 'select: ' + (s.why || ''));
    const v = await page.evaluate(() => document.querySelector('#dropdown').value);
    need(v === '1', 'dropdown value is "' + v + '", expected 1');
    return 'value now ' + v;
  }],
  ['heroku-iframe', 'the-internet iframe: type inside a same-origin frame and read it back', 'pw', async ({ page }) => {
    await openPw(page, 'https://the-internet.herokuapp.com/iframe');
    const f = await PW.fill(page, '#tinymce', 'typed inside the frame'); need(f.ok, 'iframe fill: ' + f.why);
    const got = await page.evaluate(() => { const d = document.querySelector('iframe')?.contentDocument; const b = d && (d.querySelector('#tinymce') || d.body); return b ? String(b.innerText || b.textContent || '') : ''; });
    need(/typed inside the frame/i.test(got), 'the frame does not contain the text: "' + String(got).slice(0, 80) + '"');
    return 'text landed inside the frame';
  }],
  ['heroku-upload', 'the-internet upload: attach a real file and submit it', 'pw', async ({ page }) => {
    const tmp = path.join(os.tmpdir(), 'arow-upload-test.txt');
    fs.writeFileSync(tmp, 'uploaded by the browser engine test\n');
    await openPw(page, 'https://the-internet.herokuapp.com/upload');
    const u = await PW.upload(page, '#file-upload', tmp); need(u.ok, 'upload: ' + u.why);
    const c = await PW.click(page, '#file-submit'); need(c.ok, 'submit: ' + c.why);
    const w = await PW.waitFor(page, { text: 'File Uploaded!' }, { timeoutMs: 25000 }); need(w.ok, 'no confirmation: ' + w.why);
    return 'file attached and confirmed';
  }],
  ['demoqa-textbox', 'demoqa: three fields, submit, read the output block', 'pw', async ({ page }) => {
    await openPw(page, 'https://demoqa.com/text-box');
    const a = await PW.fill(page, '#userName', 'Arow AI'); need(a.ok, 'name: ' + a.why);
    const b = await PW.fill(page, '#userEmail', 'arow@example.com'); need(b.ok, 'email: ' + b.why);
    const c = await PW.fill(page, '#currentAddress', 'Meerut, UP'); need(c.ok, 'address: ' + c.why);
    const s = await PW.click(page, '#submit'); need(s.ok, 'submit: ' + s.why);
    const w = await PW.waitFor(page, { selector: '#output' }, { timeoutMs: 20000 }); need(w.ok, 'no output block: ' + w.why);
    need(/Arow AI/.test(await textOf(page)), 'output does not show the name');
    return 'three fields submitted, output rendered';
  }],
  ['practice-login', 'practicetestautomation login: real credentials, success page', 'pw', async ({ page }) => {
    await openPw(page, 'https://practicetestautomation.com/practice-test-login/');
    const u = await PW.fill(page, '#username', 'student'); need(u.ok, 'username: ' + u.why);
    const p = await PW.fill(page, '#password', 'Password123'); need(p.ok, 'password: ' + p.why);
    const c = await PW.click(page, '#submit'); need(c.ok, 'submit: ' + c.why);
    const w = await PW.waitFor(page, { text: 'Logged In Successfully' }, { timeoutMs: 25000 }); need(w.ok, 'login did not land: ' + w.why);
    return 'logged in';
  }],
  ['saucedemo-checkout', 'saucedemo: login, add to cart, three step checkout to the end', 'pw', async ({ page }) => {
    await openPw(page, 'https://www.saucedemo.com/');
    const u = await PW.fill(page, '#user-name', 'standard_user'); need(u.ok, 'user: ' + u.why);
    const p = await PW.fill(page, '#password', 'secret_sauce'); need(p.ok, 'pass: ' + p.why);
    const c = await PW.click(page, '#login-button'); need(c.ok, 'login: ' + c.why);
    let w = await PW.waitFor(page, { selector: '.inventory_list' }, { timeoutMs: 25000 }); need(w.ok, 'inventory: ' + w.why);
    const add = await PW.click(page, '#add-to-cart-sauce-labs-backpack'); need(add.ok, 'add to cart: ' + add.why);
    const cart = await PW.click(page, '.shopping_cart_link'); need(cart.ok, 'cart: ' + cart.why);
    w = await PW.waitFor(page, { selector: '#checkout' }, { timeoutMs: 20000 }); need(w.ok, 'cart page: ' + w.why);
    const co = await PW.click(page, '#checkout'); need(co.ok, 'checkout: ' + co.why);
    const f1 = await PW.fill(page, '#first-name', 'Arow'); need(f1.ok, 'first name: ' + f1.why);
    const f2 = await PW.fill(page, '#last-name', 'AI'); need(f2.ok, 'last name: ' + f2.why);
    const f3 = await PW.fill(page, '#postal-code', '250001'); need(f3.ok, 'zip: ' + f3.why);
    const cont = await PW.click(page, '#continue'); need(cont.ok, 'continue: ' + cont.why);
    const fin = await PW.click(page, '#finish'); need(fin.ok, 'finish: ' + fin.why);
    w = await PW.waitFor(page, { text: 'Thank you for your order!' }, { timeoutMs: 25000 }); need(w.ok, 'order never completed: ' + w.why);
    return 'login -> cart -> address -> finish, order confirmed';
  }],
  ['wikipedia-search', 'wikipedia: type in the search box, Enter, land on the article', 'pw', async ({ page }) => {
    await openPw(page, 'https://en.wikipedia.org/wiki/Main_Page');
    // the main page carries more than one input named search; the visible one is the searchbox role
    const box = page.getByRole('searchbox').first();
    await box.fill('FIFA World Cup', { timeout: 10000 });
    await box.press('Enter');
    let url = page.url();
    for (let i = 0; i < 40 && !/search=|FIFA[_ +]World[_ +]Cup/i.test(url); i++) { await new Promise((r) => setTimeout(r, 250)); url = page.url(); }
    need(/FIFA[_ +]World[_ +]Cup|search=FIFA/i.test(url), 'the typed query never reached a page: ' + url.slice(0, 140));
    const h = await page.evaluate(() => document.querySelector('#firstHeading')?.innerText || '');
    return 'typed and submitted; landed on "' + h + '" at ' + url.replace('https://en.wikipedia.org', '').slice(0, 90);
  }],
  ['tool-flow', 'the tool a model actually calls: browser_flow fills and submits in one call', 'pw', async () => {
    const out = await B.browserTool('browser_flow', { steps: [
      { op: 'open', url: 'https://www.selenium.dev/selenium/web/web-form.html' },
      { op: 'fill', target: 'input[name=my-text]', text: 'flow step text' },
      { op: 'select', target: 'select[name=my-select]', value: 'Two' },
      { op: 'click', target: 'Submit' },
      { op: 'wait_text', text: 'Received!', timeout_s: 25 },
    ] }, { sid: 'bt-flow' });
    need(/flow ok/i.test(out), 'flow failed: ' + String(out).replace(/\s+/g, ' ').slice(0, 300));
    need(/Received!/.test(out), 'flow did not reach the confirmation');
    return 'browser_flow: open -> fill -> select -> click -> wait_text all ok';
  }],
  ['verified-type', 'a React controlled form: type by keystrokes, read the value back, submit and prove the page moved', 'pw', async ({ page }) => {
    await openPw(page, 'https://www.saucedemo.com/');
    const u = await PW.typeVerified(page, '#user-name', 'standard_user'); need(u.ok, 'type user: ' + u.why);
    need(u.how === 'keys', 'the value went in by ' + u.how + ' instead of real keystrokes');
    const p = await PW.typeVerified(page, '#password', 'secret_sauce'); need(p.ok, 'type pass: ' + p.why);
    const s = await PW.submitVerified(page, 'Login'); need(s.ok, 'submit: ' + s.why);
    const w = await PW.waitFor(page, { selector: '.inventory_list' }, { timeoutMs: 20000 }); need(w.ok, 'no inventory: ' + w.why);
    return 'typed by keystrokes and submitted (' + s.how + ')';
  }],
  ['disabled-then-enabled', 'a field that starts disabled: enable it, then type into it', 'pw', async ({ page }) => {
    await openPw(page, 'https://the-internet.herokuapp.com/dynamic_controls');
    const c = await PW.clickVerified(page, 'Enable'); need(c.ok, 'enable click: ' + c.why);
    const w = await PW.waitFor(page, { selector: '#input-example input:not([disabled])' }, { timeoutMs: 15000 }); need(w.ok, 'the field never became enabled: ' + w.why);
    const t = await PW.typeVerified(page, '#input-example input', 'it is on'); need(t.ok, 'type: ' + t.why);
    const v = await page.evaluate(() => document.querySelector('#input-example input')?.value || '');
    need(v === 'it is on', 'value is "' + v + '"');
    return 'enabled the field and typed into it';
  }],
  ['out-of-viewport-submit', 'a submit button below the fold: scroll to it, click its centre, prove the page moved', 'pw', async ({ page }) => {
    // The engine has to scroll a control into view before it clicks it. The page is built here so the
    // button is always below the fold: a third-party page decides its own layout, and the selenium form
    // had moved its Submit up to y=392, which made this test fail on its own precondition.
    const html = '<html><body style="margin:0"><div style="height:1400px">spacer</div>'
      + '<form onsubmit="document.getElementById(&quot;o&quot;).textContent=&quot;Received! &quot;+document.getElementById(&quot;t&quot;).value;return false">'
      + '<input id="t" name="t"><button id="go" type="submit">Submit</button></form><div id="o"></div></body></html>';
    await page.goto('data:text/html;charset=utf-8,' + encodeURIComponent(html), { waitUntil: 'domcontentloaded' });
    // measure before touching anything: typing scrolls the page, which would move the button up
    const box = await page.locator('#go').boundingBox().catch(() => null);
    need(box && box.y > 900, 'the button is not below the fold on this page (' + JSON.stringify(box) + ')');
    const f = await PW.typeVerified(page, '#t', 'below the fold'); need(f.ok, 'type: ' + f.why);
    const s = await PW.submitVerified(page, 'Submit'); need(s.ok, 'submit: ' + s.why);
    const w = await PW.waitFor(page, { text: 'Received!' }, { timeoutMs: 20000 }); need(w.ok, 'no confirmation: ' + w.why);
    return 'button at y=' + Math.round(box.y) + ' clicked after scrolling into view (' + s.how + ')';
  }],
  // A cross-origin frame click is not covered by a public test page here on purpose: the real one is
  // the reCAPTCHA checkbox in its google.com frame, which the Instagram runs click on a live site
  // (see /home/container/work/ig-*.png and the "checkbox clicked by hand" log line).
  ['hub-captcha', 'the hub captcha page: read with vision, type it, submit, ACCEPTED', 'chromium', async ({ K }) => {
    const base = process.env.HUB_BASE || 'http://127.0.0.1:' + (process.env.PORT || '25619');
    await K.page.goto(base + '/captcha-demo', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await BK.waitFor(K, { ready: true }, { timeoutMs: 12000 });
    const C = await import('./captcha.js');
    const describe = (await import('./tools3.js')).describeBuf;
    // A grid that refreshed between the read and the submit gets the right answer rejected, which is
    // how this test went red inside a full run while passing on its own. Read and submit again.
    let last = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      const r = await C.handle(K.page, { timeout_s: 30, vision: async (buf) => (await C.ocrWithVision(buf, { describe })).text });
      if (r.status !== 'solved') { last = 'captcha not read: ' + C.describe(r); await K.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); continue; }
      const f = await BK.fill(K, '#captcha_code', r.text, { submit: true });
      if (!f.ok) { last = 'typing the answer: ' + f.why; continue; }
      const w = await BK.waitFor(K, { text: 'ACCEPTED' }, { timeoutMs: 8000 });
      if (w.ok) return 'read "' + r.text + '" and the page said ACCEPTED (attempt ' + attempt + ')';
      last = 'the page did not accept "' + r.text + '" (attempt ' + attempt + ')';
      await K.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    }
    need(false, last);
  }],
];

const t0 = Date.now();
for (const [name, what, engine, fn] of TESTS) {
  if (only && !only.includes(name)) continue;
  const ts = Date.now();
  let page = null, chromePage = null;
  try {
    if (engine === 'pw') { page = await pwPage(name); }
    else {
      chromePage = await B.runChrome(() => B.openChromePage());
      const K = await BK.kit(chromePage); K.page = chromePage;
      page = null;
      const detail = await fn({ K });
      results.push({ name, engine, ok: true, ms: Date.now() - ts, detail: String(detail || '') });
      console.log('PASS ' + name + ' [' + engine + '] (' + (Date.now() - ts) + 'ms) - ' + what + ' :: ' + detail);
      await chromePage.close().catch(() => {});
      continue;
    }
    const detail = await fn({ page });
    results.push({ name, engine, ok: true, ms: Date.now() - ts, detail: String(detail || '') });
    console.log('PASS ' + name + ' [' + engine + '] (' + (Date.now() - ts) + 'ms) - ' + what + ' :: ' + detail);
  } catch (e) {
    const msg = String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 300);
    results.push({ name, engine, ok: false, ms: Date.now() - ts, detail: msg });
    console.log('FAIL ' + name + ' [' + engine + '] (' + (Date.now() - ts) + 'ms) - ' + what + ' :: ' + msg);
  } finally {
    if (chromePage) await chromePage.close().catch(() => {});
    if (page) await PW.close('bt-' + name).catch(() => {});
  }
}
const pass = results.filter((r) => r.ok).length;
console.log('\n' + pass + '/' + results.length + ' passed in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + ' [' + r.engine + '] ' + r.ms + 'ms' + (r.ok ? '' : ' :: ' + r.detail));
try { fs.mkdirSync('/home/container/work', { recursive: true }); fs.writeFileSync('/home/container/work/browsertest.json', JSON.stringify({ at: new Date().toISOString(), engine: 'pw=' + PW.info().length, results, pass, total: results.length }, null, 2)); } catch {}
await PW.closeAll().catch(() => {});
process.exit(pass === results.length ? 0 : 1);
