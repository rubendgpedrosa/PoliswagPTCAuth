// Realistic input simulation. Types into fields character by character and taps
// controls with the event sequence of the platform it runs on: a touch sequence on
// a phone, a mouse sequence on a desktop browser. Loads as a classic browser script
// (sets globalThis.inputSim) and as a CommonJS module (module.exports) for unit
// tests. The Android app bundles the same file (see android/app/build.gradle.kts);
// there, window.poliswagNativeInput (added by the app) makes taps and typing real,
// trusted input via WebView.dispatchTouchEvent/dispatchKeyEvent.
//
// Synthetic events dispatched from JavaScript are never isTrusted; on Android the
// native path fixes that through WebView.dispatchTouchEvent. The browser extension
// supplies the same hook over chrome.debugger (lib/cdpInput.js), so its input is
// trusted too. Without a hook this is the best a page script can do.
(function (root) {
  'use strict';

  // QWERTY neighbours, for typos that look like a slipped finger.
  const NEIGHBORS = {
    a: 'sqzw', b: 'vfghn', c: 'xdfv', d: 'sfecx', e: 'wrsd', f: 'dgrcv', g: 'ftyhb',
    h: 'gyujnb', i: 'ok8j', j: 'hu9km', k: 'jiol', l: 'kop', m: 'njk', n: 'bhjm',
    o: 'p9li', p: '0ol', q: 'wa1', r: 'etfd', s: 'waxd', t: 'ryfg', u: 'ih8y',
    v: 'cfgb', w: 'qeas', x: 'zsdc', y: 'tugh', z: 'asx',
    '0': '9p', '1': '2q', '2': '13qw', '3': '24we', '4': '35er', '5': '46rt',
    '6': '57ty', '7': '68yu', '8': '79ui', '9': '80io',
    '@': '2', '.': ',m', '-': '0', '_': '-', '+': '=',
  };

  // key/code/keyCode/which for a printable character (best effort).
  const CODES = {
    '@': { code: 'Digit2', keyCode: 50 }, '.': { code: 'Period', keyCode: 190 },
    ',': { code: 'Comma', keyCode: 188 }, '-': { code: 'Minus', keyCode: 189 },
    '_': { code: 'Minus', keyCode: 189 }, '+': { code: 'Equal', keyCode: 187 },
    '=': { code: 'Equal', keyCode: 61 }, ' ': { code: 'Space', keyCode: 32 },
  };
  function keyInfo(ch) {
    if (/^[a-z]$/i.test(ch)) {
      const u = ch.toUpperCase();
      return { key: ch, code: 'Key' + u, keyCode: u.charCodeAt(0), which: u.charCodeAt(0) };
    }
    if (/^[0-9]$/.test(ch)) {
      return { key: ch, code: 'Digit' + ch, keyCode: 48 + Number(ch), which: 48 + Number(ch) };
    }
    const c = CODES[ch] || { code: 'Unidentified', keyCode: ch.charCodeAt(0) };
    return { key: ch, code: c.code, keyCode: c.keyCode, which: c.keyCode };
  }
  const BACKSPACE = { key: 'Backspace', code: 'Backspace', keyCode: 8, which: 8 };
  // An Android soft keyboard reports keydown/keyup as Unidentified/229.
  const UNIDENTIFIED = { key: 'Unidentified', code: 'Unidentified', keyCode: 229, which: 229 };

  // Tests inject sleep/random/chances and can force the platform (coarse/native).
  function depsOrDefault(deps) {
    const d = {
      sleep: (deps && deps.sleep) || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      random: (deps && deps.random) || Math.random,
      typoChance: deps && typeof deps.typoChance === 'number' ? deps.typoChance : 0.07,
      pauseChance: deps && typeof deps.pauseChance === 'number' ? deps.pauseChance : 0.12,
      coarse: deps && typeof deps.coarse === 'boolean' ? deps.coarse : detectCoarse(),
      native: deps && deps.native !== undefined ? deps.native : (root.poliswagNativeInput || null),
    };
    return d;
  }

  function detectCoarse() {
    try {
      if (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) return true;
      if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) return true;
    } catch {}
    return false;
  }

  function humanDelay(minMs, maxMs, deps) {
    const d = depsOrDefault(deps);
    return d.sleep(minMs + d.random() * (maxMs - minMs));
  }

  function fire(el, event) {
    el.dispatchEvent(event);
  }

  function setProp(e, name, value) {
    try { e[name] = value; } catch {}
  }

  // React-friendly value setter so the page registers the input.
  function setNativeValue(el, value) {
    const proto = Object.getPrototypeOf(el);
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, 'value');
    const setter = descriptor && descriptor.set;
    if (setter) setter.call(el, value); else el.value = value;
  }

  function makeInputEvent(type, inputType, data) {
    try {
      return new InputEvent(type, { bubbles: true, cancelable: true, inputType, data });
    } catch {
      const e = new Event(type, { bubbles: true, cancelable: true });
      setProp(e, 'inputType', inputType); setProp(e, 'data', data);
      return e;
    }
  }

  function beforeInput(el, inputType, data) {
    fire(el, makeInputEvent('beforeinput', inputType, data));
  }

  function inputEvent(el, inputType, data) {
    fire(el, makeInputEvent('input', inputType, data));
  }

  function fireChange(el) {
    fire(el, new Event('change', { bubbles: true }));
  }

  function keyEvent(el, type, info, coarse) {
    const i = coarse && type !== 'keypress' ? UNIDENTIFIED : info;
    let e;
    try {
      e = new KeyboardEvent(type, {
        key: i.key, code: i.code, keyCode: i.keyCode, which: i.which,
        bubbles: true, cancelable: true,
      });
    } catch {
      e = new Event(type, { bubbles: true, cancelable: true });
      setProp(e, 'key', i.key); setProp(e, 'code', i.code);
      setProp(e, 'keyCode', i.keyCode); setProp(e, 'which', i.which);
    }
    fire(el, e);
  }

  function mouseEvent(el, type, p) {
    let e;
    try {
      e = new MouseEvent(type, { bubbles: true, cancelable: true, view: root, clientX: p.x, clientY: p.y });
    } catch {
      e = new Event(type, { bubbles: true, cancelable: true });
      setProp(e, 'clientX', p.x); setProp(e, 'clientY', p.y);
    }
    fire(el, e);
  }

  function pointerEvent(el, type, p, pointerType) {
    let e;
    try {
      e = new PointerEvent(type, {
        pointerId: 1, isPrimary: true, pointerType,
        bubbles: true, cancelable: true, view: root, clientX: p.x, clientY: p.y,
      });
    } catch {
      mouseEvent(el, type, p);
      return;
    }
    fire(el, e);
  }

  function touchEvent(el, type, p) {
    let touch = null;
    try {
      touch = new Touch({ identifier: 1, target: el, clientX: p.x, clientY: p.y });
    } catch {
      touch = { identifier: 1, target: el, clientX: p.x, clientY: p.y };
    }
    const touches = [touch];
    let e;
    try {
      e = new TouchEvent(type, {
        bubbles: true, cancelable: true,
        touches: type === 'touchend' ? [] : touches,
        targetTouches: type === 'touchend' ? [] : touches,
        changedTouches: touches,
      });
    } catch {
      e = new Event(type, { bubbles: true, cancelable: true });
      setProp(e, 'touches', type === 'touchend' ? [] : touches);
      setProp(e, 'changedTouches', touches);
    }
    fire(el, e);
  }

  function isDisabled(el) {
    return !!(el && (el.disabled || el.getAttribute('aria-disabled') === 'true'));
  }

  function findSubmit(scope) {
    let s = scope;
    if (!s || typeof s.querySelector !== 'function') {
      s = typeof document !== 'undefined' ? document : null;
    }
    if (!s || typeof s.querySelector !== 'function') return null;
    return s.querySelector('button[type="submit"], input[type="submit"], .sign-in-button, button:not([type])');
  }

  // PTC's login form: username (or email) input by name/type/id/class, password likewise.
  function findEmail(doc) {
    return doc.querySelector(
      'input[name="username"], input#username, input[name="email"], input[type="email"], input#email, input.username-input, input[autocomplete="username"], input[autocomplete="email"]'
    );
  }

  function findPassword(doc) {
    return doc.querySelector(
      'input[name="password"], input[type="password"], input.password-input, input[autocomplete="current-password"]'
    );
  }

  // Polls fn until it returns a truthy value or the timeout passes.
  async function waitFor(fn, timeoutMs, d) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() >= deadline) return null;
      await d.sleep(200);
    }
  }

  // The tap point: element centre plus a small jitter, so no two taps land on the
  // exact same pixel.
  // A tap only lands on what is on screen: bring an element below the fold into
  // view first, as a person scrolls before tapping.
  async function scrollIntoReach(el, d) {
    let rect = null;
    try { rect = el.getBoundingClientRect(); } catch { return; }
    const h = (root.innerHeight || 0);
    if (!rect || !h || (rect.top >= 0 && rect.bottom <= h)) return;
    try { el.scrollIntoView({ block: 'center' }); } catch { return; }
    await humanDelay(250, 600, d);
  }

  function elementPoint(el, d) {
    let rect = null;
    try { rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null; } catch { rect = null; }
    const cx = rect && rect.width ? rect.left + rect.width / 2 : 0;
    const cy = rect && rect.height ? rect.top + rect.height / 2 : 0;
    const jx = rect ? Math.min(24, rect.width / 4) : 12;
    const jy = rect ? Math.min(12, rect.height / 4) : 6;
    return {
      x: Math.round(cx + (d.random() - 0.5) * 2 * jx),
      y: Math.round(cy + (d.random() - 0.5) * 2 * jy),
    };
  }

  function neighborOf(ch, d) {
    const n = NEIGHBORS[ch.toLowerCase()];
    if (!n) return ch;
    return n[Math.floor(d.random() * n.length)];
  }

  // One keystroke. Desktop: keydown/keypress, beforeinput, input, keyup with full
  // key detail. Phone (soft keyboard): keydown/keyup as Unidentified/229, no
  // keypress, beforeinput + input. The value grows by one char.
  function typeChar(el, ch, d) {
    keyEvent(el, 'keydown', keyInfo(ch), d.coarse);
    if (!d.coarse) keyEvent(el, 'keypress', keyInfo(ch), false);
    beforeInput(el, 'insertText', ch);
    setNativeValue(el, (el.value || '') + ch);
    inputEvent(el, 'insertText', ch);
    keyEvent(el, 'keyup', keyInfo(ch), d.coarse);
  }

  // Backspace never fires keypress; it deletes with deleteContentBackward.
  function backspace(el, d) {
    keyEvent(el, 'keydown', BACKSPACE, d.coarse);
    beforeInput(el, 'deleteContentBackward', null);
    setNativeValue(el, (el.value || '').slice(0, -1));
    inputEvent(el, 'deleteContentBackward', null);
    keyEvent(el, 'keyup', BACKSPACE, d.coarse);
  }

  // Types like a person: per-character key events with human cadence (40–140 ms),
  // occasional hesitations (350–1100 ms), and an occasional wrong neighbouring key
  // that is noticed and backspaced. On Android with the native hook, the same
  // sequence goes through WebView.dispatchKeyEvent as trusted input.
  async function typeInto(el, text, deps) {
    if (!el) return false;
    const d = depsOrDefault(deps);
    // The native path types only when the view has an input connection; on some
    // WebViews the keys never arrive. Check each char, and fall back to page events.
    let viaNative = !!d.native;
    const put = async (ch) => {
      if (viaNative) {
        const before = (el.value || '').length;
        const res = await d.native.typeText(ch);
        if (!res || res.ok !== false) {
          // The key reaches the page through the app's main thread; the first one
          // after focus can take a few hundred ms while the input connection opens.
          for (let i = 0; i < 6; i++) {
            await d.sleep(50);
            if ((el.value || '').length > before) return;
          }
        }
        viaNative = false;
      }
      typeChar(el, ch, d);
    };
    // As in PoliSpawn: know what the field must hold, and check it. A native
    // backspace that never lands would otherwise leave the typo in the field.
    let expected = el.value || '';
    const del = async () => {
      if (viaNative) {
        await d.native.backspace();
        await d.sleep(50);
      }
      if ((el.value || '') !== expected) backspace(el, d);
    };
    for (const ch of String(text)) {
      if (d.random() < d.typoChance) {
        await put(neighborOf(ch, d));
        await humanDelay(120, 400, d);
        await del();
        await humanDelay(60, 250, d);
      }
      await put(ch);
      expected += ch;
      if (d.random() < d.pauseChance) await humanDelay(350, 1100, d);
      else await humanDelay(40, 140, d);
    }
    // Last guard: a wrong value is a failed login, so set it right if it drifted.
    if ((el.value || '') !== expected) {
      setNativeValue(el, expected);
      inputEvent(el, 'insertText', null);
      fireChange(el);
    } else if (!viaNative) fireChange(el);
    return true;
  }

  // Mouse path: a few moves toward the point, then down/up/click.
  function mouseTap(el, p, d) {
    const steps = 2 + Math.floor(d.random() * 3);
    for (let i = 1; i <= steps; i++) {
      const x = Math.round(p.x + ((d.random() - 0.5) * 40) * ((steps - i + 1) / steps));
      const y = Math.round(p.y + ((d.random() - 0.5) * 40) * ((steps - i + 1) / steps));
      mouseEvent(el, 'mousemove', { x, y });
      pointerEvent(el, 'pointermove', { x, y }, 'mouse');
    }
    pointerEvent(el, 'pointerdown', p, 'mouse');
    mouseEvent(el, 'mousedown', p);
  }

  // A tap at the element. Phone: pointerdown, touchstart, hold, pointerup,
  // touchend, then the compat mouse events at the same point, then a real click.
  // Desktop: moves, pointerdown/mousedown, hold, pointerup/mouseup, click.
  // Android with the native hook: one real touch through the app, no fake events.
  // Page-made mouse events never move focus, so a tap must, as a real mousedown does.
  // Without it the cursor stays in the last field while the next one fills.
  function focusLikeClick(el) {
    if (typeof el.focus !== 'function') return;
    const doc = el.ownerDocument;
    if (!doc || doc.activeElement !== el) el.focus();
  }

  async function tap(el, deps) {
    if (!el || isDisabled(el)) return false;
    const d = depsOrDefault(deps);
    await scrollIntoReach(el, d);
    const p = elementPoint(el, d);
    if (d.native) {
      const res = await d.native.tap(p.x, p.y);
      await humanDelay(30, 90, d);
      // A tap the app or the debugger refused falls back to page events, so a dead
      // click cannot stall the login.
      if (!res || res.ok !== false) return true;
    }
    if (d.coarse) {
      pointerEvent(el, 'pointerdown', p, 'touch');
      touchEvent(el, 'touchstart', p);
      await humanDelay(30, 90, d);
      pointerEvent(el, 'pointerup', p, 'touch');
      touchEvent(el, 'touchend', p);
      mouseEvent(el, 'mousemove', p);
      mouseEvent(el, 'mousedown', p);
      focusLikeClick(el);
      mouseEvent(el, 'mouseup', p);
    } else {
      mouseTap(el, p, d);
      focusLikeClick(el);
      await humanDelay(30, 90, d);
      pointerEvent(el, 'pointerup', p, 'mouse');
      mouseEvent(el, 'mouseup', p);
    }
    // el.click(), not a dispatched event, so the button's default action runs.
    el.click();
    return true;
  }

  async function submitForm(form, deps) {
    const btn = findSubmit(form) || findSubmit();
    if (btn) return tap(btn, deps);
    if (form && typeof form.requestSubmit === 'function') {
      form.requestSubmit();
      return true;
    }
    if (form) {
      form.submit();
      return true;
    }
    return false;
  }

  // Fills the PTC login form. Both fields on one page: tap+type each, tap submit.
  // Two-step form (email first, password field appears after submit): fill email,
  // submit, wait for the password field, fill it, submit again. Every interaction
  // is a tap or typed input.
  async function fillLoginForm(doc, username, password, deps) {
    const d = depsOrDefault(deps);
    const email = findEmail(doc);
    if (!email) return false;
    const formOf = (el) => (el && el.closest && el.closest('form')) || null;
    let passwordEl = findPassword(doc);
    if (!passwordEl) {
      // Email step only: fill and submit, then wait for the password step.
      await tap(email, d);
      await humanDelay(150, 500, d);
      await typeInto(email, username, d);
      await humanDelay(500, 1500, d);
      if (!(await submitForm(formOf(email), d))) return false;
      passwordEl = await waitFor(() => findPassword(doc), 10000, d);
      if (!passwordEl) return false;
      await humanDelay(300, 900, d);
    } else {
      await tap(email, d);
      await humanDelay(150, 500, d);
      await typeInto(email, username, d);
      await humanDelay(300, 900, d);
    }
    await tap(passwordEl, d);
    await humanDelay(150, 500, d);
    await typeInto(passwordEl, password, d);
    await humanDelay(500, 1500, d);
    return submitForm(formOf(passwordEl) || formOf(email), d);
  }

  async function clickConsent(doc, deps) {
    const allow = doc.querySelector('#accept, [name="allow_submit"], button[type="submit"], input[type="submit"]');
    if (!allow) return false;
    return tap(allow, deps);
  }

  const api = {
    humanDelay, setNativeValue, typeInto, tap,
    isDisabled, findSubmit, findEmail, findPassword, submitForm, fillLoginForm, clickConsent,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.inputSim = api;
})(typeof self !== 'undefined' ? self : globalThis);
