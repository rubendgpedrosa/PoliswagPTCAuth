const test = require('node:test');
const assert = require('node:assert');
const sim = require('../lib/inputSim');

// Deterministic time: no waiting, fixed random (0.5 -> no typos/pauses by default).
const base = { sleep: () => Promise.resolve(), random: () => 0.5 };
const desktop = { ...base, coarse: false };
const coarse = { ...base, coarse: true };
const T = (el) => el.events.map((e) => e.type);
const EMAIL_SEL = 'input[name="username"], input#username, input[name="email"], input[type="email"], input#email, input.username-input, input[autocomplete="username"], input[autocomplete="email"]';
const PW_SEL = 'input[name="password"], input[type="password"], input.password-input, input[autocomplete="current-password"]';
const SUBMIT_SEL = 'button[type="submit"], input[type="submit"], .sign-in-button, button:not([type])';
const CONSENT_CHECK_SEL = 'input#accept[type="checkbox"], input[name="accept"][type="checkbox"], #accept[role="checkbox"]';
const CONSENT_ALLOW_SEL = '[name="allow_submit"]';

function fakeEl(tag) {
  return {
    tagName: tag || 'input',
    value: '',
    disabled: false,
    attrs: {},
    events: [],
    clicks: 0,
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    dispatchEvent(e) { this.events.push(e); return true; },
    click() { this.clicks += 1; this.events.push({ type: 'click' }); },
    closest(selector) { return selector === 'form' ? (this._form || null) : null; },
    getBoundingClientRect() { return { left: 100, top: 200, width: 50, height: 20 }; },
  };
}

function fakeDoc(map) {
  return { querySelector: (sel) => map[sel] || null };
}

test('typeInto (desktop) types each char with keydown/keypress/beforeinput/input/keyup and key detail', async () => {
  const el = fakeEl();
  const ok = await sim.typeInto(el, 'ab', desktop);
  assert.strictEqual(ok, true);
  assert.strictEqual(el.value, 'ab');
  const perChar = ['keydown', 'keypress', 'beforeinput', 'input', 'keyup'];
  const expected = [];
  for (let i = 0; i < 2; i++) expected.push(...perChar);
  expected.push('change');
  assert.deepStrictEqual(T(el), expected);
  const downs = el.events.filter((e) => e.type === 'keydown');
  assert.deepStrictEqual(downs.map((e) => e.key), ['a', 'b']);
  assert.deepStrictEqual(downs.map((e) => e.code), ['KeyA', 'KeyB']);
  assert.deepStrictEqual(downs.map((e) => e.keyCode), [65, 66]);
  const inputs = el.events.filter((e) => e.type === 'input');
  assert.deepStrictEqual(inputs.map((e) => e.inputType), ['insertText', 'insertText']);
  assert.deepStrictEqual(inputs.map((e) => e.data), ['a', 'b']);
  const befores = el.events.filter((e) => e.type === 'beforeinput');
  assert.strictEqual(befores.length, 2);
});

test('typeInto (phone) uses Unidentified/229 key events and no keypress', async () => {
  const el = fakeEl();
  await sim.typeInto(el, 'ab', coarse);
  assert.strictEqual(el.value, 'ab');
  assert.deepStrictEqual(T(el), ['keydown', 'beforeinput', 'input', 'keyup', 'keydown', 'beforeinput', 'input', 'keyup', 'change']);
  const downs = el.events.filter((e) => e.type === 'keydown');
  assert.deepStrictEqual(downs.map((e) => e.key), ['Unidentified', 'Unidentified']);
  assert.deepStrictEqual(downs.map((e) => e.keyCode), [229, 229]);
  assert.ok(!T(el).includes('keypress'));
});

test('typeInto backspaces a typo: Backspace key, deleteContentBackward, no keypress, value corrected', async () => {
  const el = fakeEl();
  const forced = { sleep: () => Promise.resolve(), random: () => 0.5, typoChance: 1, coarse: false };
  await sim.typeInto(el, 'ok', forced);
  assert.strictEqual(el.value, 'ok');
  const keydowns = el.events.filter((e) => e.type === 'keydown');
  const backspaces = keydowns.filter((e) => e.key === 'Backspace');
  assert.strictEqual(backspaces.length, 2); // one per char typed
  assert.strictEqual(backspaces[0].keyCode, 8);
  assert.ok(!el.events.some((e) => e.type === 'keypress' && e.key === 'Backspace'));
  const dels = el.events.filter((e) => e.type === 'input' && e.inputType === 'deleteContentBackward');
  assert.strictEqual(dels.length, 2);
});

test('typeInto adds no wait of its own when a native key lands at once', async () => {
  const el = fakeEl();
  const sleeps = [];
  const native = { typeText: async (ch) => { el.value += ch; return { ok: true }; } };
  await sim.typeInto(el, 'abc', {
    sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); },
    random: () => 0.5, typoChance: 0, pauseChance: 0, charMin: 40, charMax: 140, native,
  });
  assert.strictEqual(el.value, 'abc');
  assert.deepStrictEqual(sleeps, [90, 90, 90]); // one human pause for each key, nothing more
});

test('typeInto hesitates mid-field when forced', async () => {
  const el = fakeEl();
  const sleeps = [];
  await sim.typeInto(el, 'ab', {
    sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); },
    random: () => 0.0,
    pauseChance: 0.12,
    coarse: false,
  });
  assert.strictEqual(el.value, 'ab');
  assert.ok(sleeps.some((ms) => ms >= 250 && ms <= 700));
});

test('typeInto returns false without an element', async () => {
  assert.strictEqual(await sim.typeInto(null, 'x', desktop), false);
});

test('tap on a phone: pointerdown/touchstart/hold/pointerup/touchend then compat mouse events, all at the element point, then a real click', async () => {
  const el = fakeEl('button');
  assert.strictEqual(await sim.tap(el, coarse), true);
  const types = T(el);
  assert.deepStrictEqual(types, [
    'pointerdown', 'touchstart', 'pointerup', 'touchend',
    'mousemove', 'mousedown', 'mouseup', 'click',
  ]);
  assert.strictEqual(el.clicks, 1);
  // Every positioned event carries coordinates near the element centre (125, 210).
  for (const e of el.events) {
    if (e.clientX === undefined) continue;
    assert.ok(Math.abs(e.clientX - 125) <= 12, `clientX ${e.clientX} near 125`);
    assert.ok(Math.abs(e.clientY - 210) <= 6, `clientY ${e.clientY} near 210`);
  }
  const touch = el.events.find((e) => e.type === 'touchstart');
  assert.ok(touch.changedTouches && touch.changedTouches.length === 1, 'touchstart has one changed touch');
});

test('tap on desktop: mouse moves first, then pointerdown/mousedown, pointerup/mouseup, click — pointerType mouse, no touch events', async () => {
  const el = fakeEl('button');
  assert.strictEqual(await sim.tap(el, desktop), true);
  const types = T(el);
  assert.ok(types.includes('mousemove') && types.includes('pointermove'));
  assert.ok(types.indexOf('mousemove') < types.indexOf('pointerdown'));
  assert.ok(!types.includes('touchstart') && !types.includes('touchend'));
  const tail = types.slice(types.indexOf('pointerdown'));
  assert.deepStrictEqual(tail, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  const pd = el.events.find((e) => e.type === 'pointerdown');
  assert.ok(pd.clientX !== 0 && pd.clientY !== 0, 'pointerdown is not at 0,0');
});

test('tap refuses a disabled button and fires nothing', async () => {
  const el = fakeEl('button');
  el.disabled = true;
  assert.strictEqual(await sim.tap(el, desktop), false);
  assert.deepStrictEqual(el.events, []);
  const aria = fakeEl('button');
  aria.attrs['aria-disabled'] = 'true';
  assert.strictEqual(await sim.tap(aria, desktop), false);
});

test('tap with the native hook sends one real tap at the element point and no synthetic events', async () => {
  const el = fakeEl('button');
  const calls = [];
  const native = { tap: (x, y) => calls.push(['tap', x, y]), typeText: (t) => calls.push(['type', t]), backspace: () => calls.push(['backspace']) };
  const deps = { ...base, coarse: true, native };
  assert.strictEqual(await sim.tap(el, deps), true);
  assert.strictEqual(el.events.length, 0, 'no synthetic events on the native path');
  assert.deepStrictEqual(calls.length, 1);
  assert.strictEqual(calls[0][0], 'tap');
  assert.ok(Math.abs(calls[0][1] - 125) <= 12 && Math.abs(calls[0][2] - 210) <= 6);
});

test('typeInto with the native hook types through it (typo + backspace + char)', async () => {
  const el = fakeEl();
  const calls = [];
  const native = {
    tap: () => {},
    typeText: (t) => { calls.push(t); el.value += t; },
    backspace: () => { calls.push('<bs>'); el.value = el.value.slice(0, -1); },
  };
  const forced = { sleep: () => Promise.resolve(), random: () => 0.5, typoChance: 1, coarse: true, native };
  await sim.typeInto(el, 'ab', forced);
  assert.deepStrictEqual(calls, [calls[0], '<bs>', 'a', calls[3], '<bs>', 'b'].map((v, i) => (i % 3 === 1 ? '<bs>' : v)));
  assert.strictEqual(calls.filter((c) => c === '<bs>').length, 2);
  assert.strictEqual(el.events.length, 0);
});

test('fillLoginForm taps each field first, types both, taps submit', async () => {
  const email = fakeEl();
  const password = fakeEl();
  const button = fakeEl('button');
  const doc = fakeDoc({
    [EMAIL_SEL]: email,
    [PW_SEL]: password,
    [SUBMIT_SEL]: button,
  });
  const form = {
    querySelector: (sel) => doc.querySelector(sel),
    requestSubmit() { throw new Error('should tap the button instead'); },
  };
  password._form = form;
  email._form = form;
  const ok = await sim.fillLoginForm(doc, 'user@example.com', 's3cret!', desktop);
  assert.strictEqual(ok, true);
  assert.strictEqual(email.value, 'user@example.com');
  assert.strictEqual(password.value, 's3cret!');
  assert.strictEqual(button.clicks, 1);
  // The email field saw a pointerdown (the tap that focused it) before its first keydown.
  assert.ok(T(email).indexOf('pointerdown') < T(email).indexOf('keydown'));
  assert.ok(T(password).indexOf('pointerdown') < T(password).indexOf('keydown'));
  assert.strictEqual(T(button).at(-1), 'click');
});

test('a second fillLoginForm does not add its text to the first one', async () => {
  const email = fakeEl();
  const password = fakeEl();
  const doc = fakeDoc({ [EMAIL_SEL]: email, [PW_SEL]: password, [SUBMIT_SEL]: fakeEl('button') });
  password._form = doc;
  await sim.fillLoginForm(doc, 'user', 's3cret!', desktop);
  password.value = 's3cr'; // a first attempt that stopped halfway
  assert.strictEqual(await sim.fillLoginForm(doc, 'user', 's3cret!', desktop), true);
  assert.strictEqual(email.value, 'user');
  assert.strictEqual(password.value, 's3cret!');
});

test('fillLoginForm falls back to requestSubmit when there is no button', async () => {
  const email = fakeEl();
  const password = fakeEl();
  const doc = fakeDoc({
    [EMAIL_SEL]: email,
    [PW_SEL]: password,
  });
  let requested = 0;
  const form = {
    querySelector: (sel) => doc.querySelector(sel),
    requestSubmit() { requested += 1; },
  };
  password._form = form;
  assert.strictEqual(await sim.fillLoginForm(doc, 'u', 'p', desktop), true);
  assert.strictEqual(requested, 1);
});

test('fillLoginForm returns false when the submit button is disabled', async () => {
  const email = fakeEl();
  const password = fakeEl();
  const button = fakeEl('button');
  button.disabled = true;
  const doc = fakeDoc({
    [EMAIL_SEL]: email,
    [PW_SEL]: password,
    [SUBMIT_SEL]: button,
  });
  assert.strictEqual(await sim.fillLoginForm(doc, 'u', 'p', desktop), false);
  assert.strictEqual(button.clicks, 0);
});

test('fillLoginForm returns false when a field is missing', async () => {
  const doc = fakeDoc({ [EMAIL_SEL]: fakeEl() });
  assert.strictEqual(await sim.fillLoginForm(doc, 'u', 'p', desktop), false);
});

test('clickConsent taps the allow_submit control', async () => {
  const allow = fakeEl('button');
  allow.attrs.name = 'allow_submit';
  const doc = fakeDoc({
    [CONSENT_ALLOW_SEL]: allow,
  });
  assert.strictEqual(await sim.clickConsent(doc, desktop), true);
  assert.strictEqual(T(allow).at(-1), 'click');
});

test('clickConsent ticks the accept checkbox and then taps Allow', async () => {
  const checkbox = fakeEl('input');
  checkbox.attrs.type = 'checkbox';
  checkbox.checked = false;
  checkbox.click = function () { this.checked = true; this.clicks += 1; this.events.push({ type: 'click' }); };
  const allow = fakeEl('button');
  allow.attrs.name = 'allow_submit';
  const order = [];
  checkbox.dispatchEvent = function (e) { this.events.push(e); order.push('checkbox'); return true; };
  allow.dispatchEvent = function (e) { this.events.push(e); order.push('allow'); return true; };
  const doc = fakeDoc({
    [CONSENT_CHECK_SEL]: checkbox,
    [CONSENT_ALLOW_SEL]: allow,
    '#accept': checkbox,
  });
  assert.strictEqual(await sim.clickConsent(doc, desktop), true);
  assert.strictEqual(checkbox.checked, true);
  assert.strictEqual(checkbox.clicks, 1);
  assert.strictEqual(allow.clicks, 1);
  assert.ok(order.indexOf('checkbox') < order.indexOf('allow'));
});

test('clickConsent scrolls a long consent page until lazy Allow becomes enabled', async () => {
  const allow = fakeEl('button');
  allow.attrs.name = 'allow_submit';
  allow.disabled = true;
  const doc = {
    documentElement: { scrollHeight: 2000, scrollTop: 0 },
    querySelector: (sel) => (sel === CONSENT_ALLOW_SEL ? allow : null),
  };
  const prevHeight = globalThis.innerHeight;
  globalThis.innerHeight = 800;
  let scrollCalls = 0;
  const deps = {
    ...desktop,
    native: {
      scroll: async (dx, dy) => {
        scrollCalls += 1;
        doc.documentElement.scrollTop += dy;
        if (scrollCalls >= 3) allow.disabled = false;
        return { ok: true };
      },
      tap: async () => ({ ok: true }),
    },
  };
  try {
    assert.strictEqual(await sim.clickConsent(doc, deps), true);
  } finally {
    globalThis.innerHeight = prevHeight;
  }
  assert.ok(scrollCalls >= 3);
  assert.strictEqual(allow.disabled, false);
});

test('clickConsent returns false when there is nothing to tap', async () => {
  assert.strictEqual(await sim.clickConsent(fakeDoc({}), desktop), false);
});

test('findSubmit prefers a submit button', () => {
  const btn = fakeEl('button');
  const doc = fakeDoc({ [SUBMIT_SEL]: btn });
  assert.strictEqual(sim.findSubmit(doc), btn);
});

test('humanDelay sleeps within the given range', async () => {
  const sleeps = [];
  await sim.humanDelay(100, 200, { sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); }, random: () => 0.25 });
  assert.strictEqual(sleeps[0], 125);
});

test('fillLoginForm handles the two-step form: email submit, then password appears', async () => {
  const email = fakeEl();
  const password = fakeEl();
  const button = fakeEl('button');
  let pwCalls = 0;
  const doc = {
    querySelector(sel) {
      if (sel === EMAIL_SEL) return email;
      if (sel === PW_SEL) { pwCalls += 1; return pwCalls > 2 ? password : null; } // appears after submit
      if (sel.startsWith('button')) return button;
      return null;
    },
  };
  const form = { querySelector: (sel) => doc.querySelector(sel), requestSubmit() { throw new Error('no'); } };
  password._form = form;
  email._form = form;
  const ok = await sim.fillLoginForm(doc, 'user@example.com', 's3cret!', desktop);
  assert.strictEqual(ok, true);
  assert.strictEqual(email.value, 'user@example.com');
  assert.strictEqual(password.value, 's3cret!');
  assert.strictEqual(button.clicks, 2); // email step + password step
});

test('fillLoginForm returns false when no email field exists', async () => {
  assert.strictEqual(await sim.fillLoginForm(fakeDoc({}), 'u', 'p', desktop), false);
});

test('tap scrolls an element below the fold into view before tapping', async () => {
  const el = fakeEl('button');
  let scrolled = 0;
  let top = 900;
  el.getBoundingClientRect = () => ({ left: 100, top, bottom: top + 20, width: 50, height: 20 });
  el.scrollIntoView = () => { scrolled += 1; top = 300; };
  const taps = [];
  globalThis.innerHeight = 640;
  try {
    await sim.tap(el, { ...base, native: { tap: (x, y) => taps.push([x, y]) } });
  } finally {
    delete globalThis.innerHeight;
  }
  assert.strictEqual(scrolled, 1);
  assert.deepStrictEqual(taps, [[125, 310]]);
});

test('tap falls back to page events when the debugger refuses the native tap', async () => {
  const el = fakeEl('button');
  const native = {
    tap: async () => ({ ok: false }),
    typeText: async () => ({ ok: true }),
    backspace: async () => ({ ok: true }),
  };
  assert.strictEqual(await sim.tap(el, { ...base, coarse: false, native }), true);
  assert.ok(el.events.length > 0, 'synthetic sequence runs after a refused tap');
  assert.strictEqual(el.clicks, 1, 'the button is still clicked');
});

test('typeInto falls back on the first char when native typing is refused', async () => {
  const el = fakeEl();
  const calls = [];
  const native = {
    tap: async () => ({ ok: true }),
    typeText: async (t) => { calls.push(t); return { ok: false }; },
    backspace: async () => ({ ok: true }),
  };
  await sim.typeInto(el, 'ab', { ...base, coarse: false, native });
  // One refused try is enough: the rest of the word goes through page events.
  assert.deepStrictEqual(calls, ['a']);
  assert.strictEqual(el.value, 'ab');
  assert.ok(T(el).includes('keydown'), 'page events run instead of waiting for native keys');
});

test('typeInto falls back to page events when native keys never reach the field', async () => {
  const el = fakeEl();
  const calls = [];
  const native = { tap: () => {}, typeText: (t) => calls.push(t), backspace: () => calls.push('<bs>') };
  await sim.typeInto(el, 'ab', { ...base, coarse: true, native });
  assert.strictEqual(el.value, 'ab');
  assert.deepStrictEqual(calls, ['a'], 'one native try, then page events only');
  assert.strictEqual(T(el).at(-1), 'change');
});

test('typeInto removes a typo when the native backspace never lands', async () => {
  const el = fakeEl();
  // Seen on the Redmi: native keys type, native backspace does nothing.
  const native = { tap: () => {}, typeText: (t) => { el.value += t; }, backspace: () => {} };
  await sim.typeInto(el, 'IszYF89u', { sleep: () => Promise.resolve(), random: () => 0.5, typoChance: 1, coarse: true, native });
  assert.strictEqual(el.value, 'IszYF89u');
});

test('tap on the page path moves focus to the element, like a real mousedown', async () => {
  const doc = { activeElement: null };
  const el = { ...fakeEl(), ownerDocument: doc, focus() { doc.activeElement = this; } };
  await sim.tap(el, desktop);
  assert.strictEqual(doc.activeElement, el);
});

test('tap refuses a point covered by another element', async () => {
  const el = fakeEl('button');
  const doc = {
    activeElement: null,
    elementFromPoint() { return { tagName: 'DIV' }; }, // a modal or sticky header
  };
  el.ownerDocument = doc;
  const calls = [];
  const native = { tap: (x, y) => { calls.push([x, y]); return { ok: true }; } };
  assert.strictEqual(await sim.tap(el, { ...base, coarse: false, native }), false);
  assert.strictEqual(calls.length, 0);
});

test('tap uses native scrolling when available and keeps the tap inside the viewport', async () => {
  const el = fakeEl('button');
  let top = 900;
  el.getBoundingClientRect = () => ({ left: 100, top, bottom: top + 20, width: 50, height: 20 });
  const calls = [];
  const native = {
    tap: (x, y) => { calls.push(['tap', x, y]); return { ok: true }; },
    scroll: (dx, dy) => { calls.push(['scroll', dx, dy]); top -= dy; return { ok: true }; },
  };
  globalThis.innerHeight = 640;
  try {
    assert.strictEqual(await sim.tap(el, { ...base, coarse: false, native }), true);
  } finally {
    delete globalThis.innerHeight;
  }
  assert.strictEqual(calls[0][0], 'scroll');
  assert.strictEqual(calls[1][0], 'tap');
  assert.strictEqual(calls[1][2], 320);
});

test('typeInto makes typos rarer in a password field', async () => {
  const random = () => 0.02; // below a typical default typo chance
  const user = fakeEl();
  user.type = 'text';
  const password = fakeEl();
  password.type = 'password';
  const deps = { sleep: () => Promise.resolve(), random, typoChance: 0.05, pauseChance: 0, coarse: false };
  await sim.typeInto(user, 'ab', deps);
  await sim.typeInto(password, 'ab', deps);
  const userBackspaces = user.events.filter((e) => e.type === 'keydown' && e.key === 'Backspace').length;
  const passwordBackspaces = password.events.filter((e) => e.type === 'keydown' && e.key === 'Backspace').length;
  assert.strictEqual(userBackspaces, 2); // 0.02 < 0.05
  assert.strictEqual(passwordBackspaces, 0); // 0.02 > 0.0125
});

test('findPassword skips hidden decoy inputs and picks the visible field', () => {
  const hidden = fakeEl();
  hidden.attrs.style = 'display: none';
  hidden.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
  const visible = fakeEl();
  visible.attrs.type = 'password';
  const doc = {
    querySelector: () => hidden,
    querySelectorAll: () => [hidden, visible],
  };
  assert.strictEqual(sim.findPassword(doc), visible);
  assert.strictEqual(sim.isElementVisible(hidden), false);
});
