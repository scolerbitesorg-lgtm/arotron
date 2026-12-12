# Bugs found and fixed (browser interaction)

Every entry: what went wrong, the root cause, the fix, and the test that now catches it.

| # | Symptom | Root cause | Fix | Test |
|---|---------|-----------|-----|------|
| 1 | `page.$`, `elementHandle.type`, `elementHandle.screenshot` hung forever on real pages | puppeteer's high level helpers wait on an execution context that a wedged page or an open JS dialog never delivers | a CDP engine (`bkit.js`): Runtime.evaluate with a deadline and retry, dialogs auto-answered, a dead page rebuilt instead of awaited | `heroku-login`, `demoqa-textbox` (whole suite runs on it) |
| 2 | A click reported success and nothing happened | the element was below the fold: the Submit button sat at y=983 in a 900px window, so the mouse event went nowhere | scrollIntoViewIfNeeded, then measure the box, then click its centre; verify the page changed | `out-of-viewport-submit` |
| 3 | reCAPTCHA grid tiles never registered a click | the tile lives inside a cross-origin iframe; a page-level coordinate click missed the frame's own hit target | click through the frame's locator, with the same human-like motion, then count `td.selected` | `iframe-tile-click` |
| 4 | The typed value was in the field but the form said it was empty | a React controlled input ignores a programmatic value set | type with real keystrokes (pressSequentially), read the value back, fall back to the native setter plus input/change events | `verified-type` |
| 5 | A submit button did nothing until the form was complete | the control was disabled until the form validated | wait for it to become enabled, then click and verify the page changed | `disabled-then-enabled` |
| 6 | The signup flow froze mid-captcha | a model call with no timeout | every model call carries AbortSignal.timeout | suite timeout budget |
| 7 | The second browser on one profile refused to start | a killed browser left `SingletonLock` behind | clear a stale lock when its pid is gone, and one profile per run | `browser launch` in every test |
| 8 | Xvfb would not start (so no headful Chrome) | Xvfb calls `/usr/bin/xkbcomp`, which does not exist and cannot be created without root; `libxkbfile` was missing | patched copy of Xvfb pointing at `/tmp/xkbcomp`, a wrapper rewritten each run, and libxkbfile extracted from its Debian package | headful is asserted by every run's log line |
