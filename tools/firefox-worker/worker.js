#!/usr/bin/env node
'use strict';

// A PTC login worker for the Poliswag helper, running in real Firefox through
// Playwright. It accepts the same WebSocket protocol as the extension and Android
// app, but drives a visible Firefox window so a person can solve hCaptcha in it.
//
// Usage:
//   WORKER_TOKEN=... node worker.js --helper ws://127.0.0.1:5091/ws
//
// Test/diagnostic options:
//   --headless           run without a window (no human captcha solving)
//   --test               allow http://127.0.0.1 jobs (local fixture tests)
//   --proxy LINE         use this proxy line instead of the helper's list
//   --proxy-map SRC=DST  rewrite a proxy host:port (repeatable, comma-separated)
//   --timezone IANA      default route timezone (default Europe/Lisbon)
//   --locale TAG         default route locale (default en-US)
//
// The route timezone/locale hints from the helper (TZ=... LANG=...) override the
// defaults.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { firefox } = require('playwright');

const pageLogic = require('../../extension/lib/pageLogic.js');
const proxies = require('../../extension/lib/proxies.js');
const helperUrl = require('../../extension/lib/helperUrl.js');

const EMAIL_SEL = 'input[name="username"], input#username, input[name="email"], input[type="email"], input#email, input.username-input, input[autocomplete="username"], input[autocomplete="email"]';
const PASSWORD_SEL = 'input[name="password"], input[type="password"], input.password-input, input[autocomplete="current-password"]';
const SUBMIT_SEL = 'button[type="submit"], input[type="submit"], .sign-in-button, button:not([type])';
const CONSENT_CHECKBOX_SEL = 'input#accept[type="checkbox"], input[name="accept"][type="checkbox"], #accept[role="checkbox"]';
const ROUTE_COOLDOWN_MS = 10 * 60_000;
const MIN_VIEWPORT_HEIGHT = 600;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq >= 0) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else {
        out[key] = true;
      }
    }
  }
  return out;
}

function parseProxyMap(text) {
  const map = new Map();
  for (const part of String(text || '').split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const src = entry.slice(0, eq).trim();
    let dst = entry.slice(eq + 1).trim();
    let scheme = '';
    const schemeMatch = /^([a-z0-9]+):\/\//i.exec(dst);
    if (schemeMatch) {
      scheme = schemeMatch[1].toLowerCase();
      dst = dst.slice(schemeMatch[0].length);
    }
    const colon = dst.lastIndexOf(':');
    if (!src || colon <= 0) continue;
    const host = dst.slice(0, colon);
    const port = Number(dst.slice(colon + 1));
    if (!host || !(port >= 1 && port <= 65535)) continue;
    map.set(src, { scheme, host, port });
  }
  return map;
}

const args = parseArgs(process.argv.slice(2));
const config = {
  helper: args.helper || process.env.HELPER_URL || 'ws://127.0.0.1:15091/ws',
  token: args.token || process.env.WORKER_TOKEN || '',
  workerId: args['worker-id'] || process.env.WORKER_ID || ('firefox-' + crypto.randomBytes(4).toString('hex')),
  headless: args.headless === true || process.env.FIREFOX_WORKER_HEADLESS === '1',
  testMode: args.test === true || process.env.FIREFOX_WORKER_TEST === '1',
  proxyOverride: args.proxy || process.env.FIREFOX_WORKER_PROXY || '',
  proxyMap: parseProxyMap([args['proxy-map'], process.env.FIREFOX_WORKER_PROXY_MAP].filter(Boolean).join(',')),
  timezone: args.timezone || process.env.FIREFOX_WORKER_TIMEZONE || 'Europe/Lisbon',
  locale: args.locale || process.env.FIREFOX_WORKER_LOCALE || 'en-US',
};

function stamp() {
  return new Date().toISOString().slice(11, 19);
}

function log(message) {
  console.log(`${stamp()} [firefox-worker] ${message}`);
}

function shortId(id) {
  return String(id || '').slice(0, 8);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function humanDelay(min, max) {
  return sleep(rand(min, max));
}

function hostPort(proxy) {
  return proxy.host.includes(':') ? `[${proxy.host}]:${proxy.port}` : `${proxy.host}:${proxy.port}`;
}

function routeWithMap(route) {
  if (!route) return null;
  const mapped = config.proxyMap.get(`${route.host}:${route.port}`);
  if (!mapped) return route;
  return {
    ...route,
    scheme: mapped.scheme || route.scheme,
    host: mapped.host,
    port: mapped.port,
  };
}

function playwrightProxy(route) {
  const mapped = routeWithMap(route);
  if (!mapped) return undefined;
  const server = `${mapped.scheme}://${hostPort(mapped)}`;
  const out = { server };
  if (mapped.username) {
    out.username = mapped.username;
    out.password = mapped.password;
  }
  return out;
}

function validTimezone(value) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    return value;
  } catch {
    return 'Europe/Lisbon';
  }
}

// ---------------------------------------------------------------------------
// Helper WebSocket connection and route bookkeeping

const normalized = helperUrl.normalizeHelperUrl(config.helper);
if (!normalized.ok) {
  console.error(`invalid helper URL: ${normalized.reason}`);
  process.exit(2);
}
const helperWsBase = normalized.local ? 'ws://127.0.0.1:5090/ws' : normalized.wsUrl;

let ws = null;
let reconnectTimer = null;
let reconnectDelay = helperUrl.BACKOFF_MIN_MS;
let stopped = false;
let currentJob = null;
const jobQueue = [];
const pendingResults = []; // results that could not be sent; the helper waits 30 s for them

let proxyList = config.proxyOverride ? proxies.parseList(config.proxyOverride) : null;
let proxyIndex = 0;
const routeRestUntil = new Map();
const routeChallengeStrikes = new Map();

function routes() {
  return proxyList ? proxyList.routes : [null];
}

function usingProxies() {
  return !!(proxyList && proxyList.proxies.length);
}

function pickRoute(now = Date.now()) {
  const list = routes();
  // A list with no valid proxy gives no route, so the job cannot use the own connection.
  if (list.length === 0) return { route: null, noRoute: true };
  if (!usingProxies()) return { route: null, allResting: false };
  for (let i = 0; i < list.length; i++) {
    const index = (proxyIndex + i) % list.length;
    const route = list[index];
    const key = proxies.routeKey(route);
    const until = routeRestUntil.get(key) || 0;
    if (until > now) continue;
    if (until) routeRestUntil.delete(key);
    proxyIndex = (index + 1) % list.length;
    return { route, allResting: false };
  }
  return { route: null, allResting: true };
}

function noteRouteOutcome(route, result) {
  const key = proxies.routeKey(route);
  if (result.status === 'SUCCESS') {
    routeRestUntil.delete(key);
    routeChallengeStrikes.delete(key);
    return;
  }
  if (!result.route_failed) return;
  if (route && route.rotating) return;
  routeRestUntil.set(key, Date.now() + ROUTE_COOLDOWN_MS);
  log(`route ${proxies.label(route)} failed; resting it for ${Math.round(ROUTE_COOLDOWN_MS / 60_000)} min`);
}

function wsSend(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function sendResult(job, result, engine) {
  if (!job || job.cancelled) return;
  const payload = {
    type: 'result',
    id: job.id,
    status: result.status,
    engine: engine || 'firefox-playwright',
  };
  if (result.login_code) payload.login_code = result.login_code;
  if (result.reason) payload.reason = result.reason;
  if (result.category) payload.category = result.category;
  if (result.route_failed) payload.route_failed = true;
  if (job.route !== undefined) payload.route = proxies.routeOf(job.route);
  noteRouteOutcome(job.route, result);
  log(`job ${shortId(job.id)} ${job.username} -> ${result.status}`
    + (result.reason ? ` (${result.reason})` : ''));
  if (!wsSend(payload)) pendingResults.push(payload);
  if (currentJob === job) currentJob = null;
}

function cancelJob(jobId) {
  if (currentJob && currentJob.id === jobId) {
    currentJob.cancelled = true;
    log(`job ${shortId(jobId)} cancelled by helper`);
    if (currentJob.abort) {
      try { currentJob.abort(); } catch {}
    }
    return;
  }
  const index = jobQueue.findIndex((job) => job.id === jobId);
  if (index >= 0) {
    jobQueue.splice(index, 1);
    log(`queued job ${shortId(jobId)} cancelled by helper`);
  }
}

function handleProxiesMessage(text) {
  if (config.proxyOverride) return; // --proxy replaces the helper's list
  proxyList = proxies.parseList(text);
  proxyIndex = 0;
  routeRestUntil.clear();
  routeChallengeStrikes.clear();
  const own = proxyList.routes.includes(null) ? " + the browser's own connection" : '';
  log(`proxy list from the helper: ${proxyList.proxies.length} proxies${own}`);
  if (proxyList.routes.length === 0) {
    log('the proxy list has no valid proxy: jobs are refused until the helper sends a good list');
  }
  for (const err of proxyList.errors) log(`proxy list error: ${err}`);
  for (const route of proxyList.proxies) {
    const mapped = routeWithMap(route);
    if (mapped !== route) {
      log(`proxy ${proxies.label(route)} is mapped locally to ${mapped.scheme}://${hostPort(mapped)}`);
    }
  }
}

async function processQueue() {
  if (currentJob || jobQueue.length === 0) return;
  const job = jobQueue.shift();
  await handleJob(job);
  if (!stopped) processQueue();
}

function connect() {
  if (stopped) return;
  const url = helperUrl.withWorkerParams(helperWsBase, config.workerId, config.token) + '&client=extension';
  log(`connecting to ${helperWsBase} as ${config.workerId}`);
  let sock;
  try {
    sock = new WebSocket(url);
  } catch {
    scheduleReconnect();
    return;
  }
  ws = sock;

  sock.addEventListener('open', () => {
    if (ws !== sock) return;
    reconnectDelay = helperUrl.BACKOFF_MIN_MS;
    log('connected to helper');
    wsSend({
      type: 'capabilities',
      client: 'extension',
      engine: 'firefox-playwright',
      trusted_input: true,
      manual_login: false,
    });
    while (pendingResults.length > 0 && wsSend(pendingResults[0])) pendingResults.shift();
  });

  sock.addEventListener('message', (event) => {
    if (ws !== sock) return;
    let msg;
    try {
      msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'proxies') {
      handleProxiesMessage(msg.proxies || '');
    } else if (msg.type === 'job') {
      jobQueue.push(msg);
      processQueue();
    } else if (msg.type === 'cancel') {
      cancelJob(msg.id);
    } else if (msg.type === 'info') {
      if (msg.latest_version && msg.helper_version) {
        log(`helper v${msg.helper_version}, latest v${msg.latest_version}`);
      }
    }
  });

  sock.addEventListener('close', (event) => {
    if (ws !== sock) return;
    ws = null;
    if (event && event.code === 4001) {
      log('connection replaced by another worker with the same id; stopping');
      stopped = true;
      process.exit(0);
    }
    if (stopped) return;
    log(`disconnected (code ${event && event.code}); retrying`);
    scheduleReconnect();
  });

  sock.addEventListener('error', () => {
    // The close event drives reconnection; do not log the URL (it holds the token).
  });
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = helperUrl.nextBackoff(reconnectDelay);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

// ---------------------------------------------------------------------------
// Page inspection

async function snapshotPage(page) {
  return page.evaluate(() => {
    const html = document.documentElement ? document.documentElement.outerHTML : '';
    const text = document.body && document.body.innerText ? document.body.innerText : '';
    return { url: location.href, title: document.title || '', html, text };
  });
}

function extractCodeFromText(html, url) {
  const fromHtml = pageLogic.extractLoginCode(html);
  if (fromHtml) return fromHtml;
  const fromUrl = pageLogic.extractLoginCode(url || '');
  if (fromUrl) return fromUrl;
  for (const source of [url || '', html || '']) {
    const match = /[?&]code=([^'"\s<&,#]+)/i.exec(source);
    if (match && match[1]) {
      try { return decodeURIComponent(match[1]); } catch { return match[1]; }
    }
  }
  return null;
}

async function focusPage(page) {
  try { await page.bringToFront(); } catch {}
  try {
    await page.evaluate(() => {
      try { window.focus(); } catch {}
    });
  } catch {}
}

const VISIBLE_FN = `
  function visible(el) {
    if (!el) return false;
    try {
      if (el.isConnected === false) return false;
      if (el.hidden) return false;
      if (el.closest && el.closest('[inert]')) return false;
      if (el.getAttribute) {
        if (el.getAttribute('type') === 'hidden') return false;
        if (el.getAttribute('aria-hidden') === 'true') return false;
        const style = el.getAttribute('style') || '';
        if (/display\\s*:\\s*none|visibility\\s*:\\s*hidden/i.test(style)) return false;
      }
      const cs = getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' ||
                 cs.visibility === 'collapse' || Number(cs.opacity) === 0)) return false;
      const r = el.getBoundingClientRect();
      return !!(r && r.width > 0 && r.height > 0);
    } catch { return false; }
  }
  function first(sel) {
    try {
      for (const el of document.querySelectorAll(sel)) {
        if (visible(el)) return el;
      }
    } catch {}
    return null;
  }
  function rectOf(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.left + r.width / 2, y: r.top + r.height / 2,
      left: r.left, top: r.top, width: r.width, height: r.height,
      topInView: r.top >= 0 && r.bottom <= innerHeight,
    };
  }
`;

async function inspectLogin(page) {
  return page.evaluate(({ emailSel, passwordSel, submitSel, visibleFn }) => {
    eval(visibleFn);
    const email = first(emailSel);
    const password = first(passwordSel);
    const form = (password && password.closest && password.closest('form')) ||
      (email && email.closest && email.closest('form')) || null;
    const submitCandidates = [];
    try {
      for (const el of document.querySelectorAll(submitSel)) {
        if (visible(el)) submitCandidates.push(el);
      }
    } catch {}
    const submit = submitCandidates.find((el) => !form || form.contains(el)) || submitCandidates[0] || null;
    const info = (el) => {
      if (!el) return null;
      const r = rectOf(el);
      return {
        ...r,
        valueLen: typeof el.value === 'string' ? el.value.length : 0,
        disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      };
    };
    return {
      email: info(email),
      password: info(password),
      submit: info(submit),
      innerHeight,
      scrollY,
      scrollHeight: Math.max(
        document.documentElement ? document.documentElement.scrollHeight : 0,
        document.body ? document.body.scrollHeight : 0
      ),
    };
  }, { emailSel: EMAIL_SEL, passwordSel: PASSWORD_SEL, submitSel: SUBMIT_SEL, visibleFn: VISIBLE_FN });
}

async function readLoginValues(page) {
  return page.evaluate(({ emailSel, passwordSel, visibleFn }) => {
    eval(visibleFn);
    const email = first(emailSel);
    const password = first(passwordSel);
    const active = document.activeElement;
    const describe = (el) => {
      if (!el) return null;
      return {
        tag: String(el.tagName || '').toLowerCase(),
        type: String((el.getAttribute && el.getAttribute('type')) || ''),
        name: String((el.getAttribute && el.getAttribute('name')) || ''),
        id: String(el.id || ''),
      };
    };
    return {
      email: email ? email.value : null,
      password: password ? password.value : null,
      active: describe(active),
    };
  }, { emailSel: EMAIL_SEL, passwordSel: PASSWORD_SEL, visibleFn: VISIBLE_FN });
}

async function focusField(page, selector) {
  return page.evaluate(({ selector, visibleFn }) => {
    eval(visibleFn);
    const el = first(selector);
    if (!el) return false;
    try { el.focus(); } catch {}
    return document.activeElement === el;
  }, { selector, visibleFn: VISIBLE_FN });
}

async function inspectConsent(page) {
  return page.evaluate(({ checkboxSel, submitSel, visibleFn }) => {
    eval(visibleFn);
    const isCheckbox = (el) => {
      if (!el) return false;
      const tag = String(el.tagName || '').toLowerCase();
      const type = String((el.getAttribute && el.getAttribute('type')) || el.type || '').toLowerCase();
      const role = String((el.getAttribute && el.getAttribute('role')) || '').toLowerCase();
      return (tag === 'input' && type === 'checkbox') || role === 'checkbox';
    };
    let checkbox = first(checkboxSel);
    if (!checkbox) {
      const accept = first('#accept');
      if (accept && isCheckbox(accept)) checkbox = accept;
    }
    let allow = first('[name="allow_submit"]') || first(submitSel);
    if (!allow) {
      const accept = first('#accept');
      if (accept && !isCheckbox(accept)) allow = accept;
    }
    const info = (el) => {
      if (!el) return null;
      const r = rectOf(el);
      return {
        ...r,
        checked: !!(el.checked === true || (el.getAttribute && el.getAttribute('aria-checked') === 'true')),
        disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      };
    };
    return {
      checkbox: info(checkbox),
      allow: info(allow),
      innerHeight,
      scrollY,
      scrollHeight: Math.max(
        document.documentElement ? document.documentElement.scrollHeight : 0,
        document.body ? document.body.scrollHeight : 0
      ),
    };
  }, { checkboxSel: CONSENT_CHECKBOX_SEL, submitSel: SUBMIT_SEL, visibleFn: VISIBLE_FN });
}

// ---------------------------------------------------------------------------
// Human-like trusted Playwright input

function makeInputState() {
  return { pointer: null };
}

async function humanClick(page, rect, inputState) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  if (rect.disabled) return false;
  const jx = Math.min(24, rect.width / 4);
  const jy = Math.min(12, rect.height / 4);
  const x = rect.x + (Math.random() - 0.5) * 2 * jx;
  const y = rect.y + (Math.random() - 0.5) * 2 * jy;
  const from = inputState.pointer || {
    x: x + rand(-220, 220),
    y: y + rand(-140, 140),
  };
  const steps = 4 + Math.floor(rand(0, 3));
  const cx = (from.x + x) / 2 + rand(-60, 60);
  const cy = (from.y + y) / 2 + rand(-40, 40);
  for (let i = 1; i <= steps; i++) {
    const t = i / (steps + 1);
    const inv = 1 - t;
    const px = inv * inv * from.x + 2 * inv * t * cx + t * t * x;
    const py = inv * inv * from.y + 2 * inv * t * cy + t * t * y;
    await page.mouse.move(px, py);
    await humanDelay(12, 42);
  }
  await page.mouse.move(x, y);
  await humanDelay(25, 70);
  await page.mouse.down();
  await humanDelay(45, 130);
  await page.mouse.up();
  inputState.pointer = { x, y };
  await humanDelay(30, 90);
  return true;
}

async function bringIntoView(page, locate, scrollSelector) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const info = await locate();
    const el = info && (info.rect || info.checkbox || info.allow ||
      info.email || info.password || info.submit);
    if (!el) return info;
    const h = info.innerHeight || MIN_VIEWPORT_HEIGHT;
    if (el.topInView) return info;
    const delta = el.top < 0 ? -Math.max(200, h * 0.65) : Math.max(200, h * 0.65);
    try {
      await page.mouse.wheel(0, delta);
    } catch {
      break;
    }
    await humanDelay(220, 520);
  }
  // Fallback when a wheel target does not scroll (inner scroller, layout quirks).
  try {
    await page.evaluate((selector) => {
      const candidates = [...document.querySelectorAll(selector)];
      for (const el of candidates) {
        if (el.offsetWidth <= 0 || el.offsetHeight <= 0) continue;
        const r = el.getBoundingClientRect();
        if (r.top >= 0 && r.bottom <= innerHeight) continue;
        el.scrollIntoView({ block: 'center' });
        break;
      }
    }, scrollSelector || 'input, button, [name="allow_submit"], #accept');
  } catch {}
  await humanDelay(200, 450);
  return locate();
}

async function humanType(page, text, inputState, opts = {}) {
  const pauseChance = opts.pauseChance === undefined ? 0.08 : opts.pauseChance;
  for (const ch of String(text)) {
    if (Math.random() < pauseChance) await humanDelay(260, 760);
    await page.keyboard.type(ch);
    await humanDelay(35, 135);
  }
}

async function clickAndType(page, fieldRect, text, inputState, opts) {
  await humanClick(page, fieldRect, inputState);
  await humanDelay(120, 320);
  if (fieldRect.valueLen > 0) {
    await page.keyboard.press('Control+A');
    await humanDelay(40, 110);
    await page.keyboard.press('Backspace');
    await humanDelay(60, 160);
  }
  await humanType(page, text, inputState, opts);
  await humanDelay(180, 450);
}

async function fillField(page, kind, fieldRect, expected, inputState, opts) {
  const selector = kind === 'password' ? PASSWORD_SEL : EMAIL_SEL;
  const pick = (values) => (kind === 'password' ? values.password : values.email);
  await clickAndType(page, fieldRect, expected, inputState, opts);
  let values = await readLoginValues(page);
  if (pick(values) === expected) return true;

  log(`${kind} field mismatch after click+type: expected_len=${expected.length}`
    + ` got_len=${pick(values) ? pick(values).length : 0} active=${JSON.stringify(values.active)}`);

  // The click may have landed on an overlay or not moved focus. Focus the field
  // directly and type again, then fall back to Playwright fill if the page still
  // does not accept the character stream.
  await focusField(page, selector);
  await humanDelay(100, 250);
  await page.keyboard.press('Control+A');
  await humanDelay(40, 100);
  await page.keyboard.press('Backspace');
  await humanDelay(60, 150);
  await humanType(page, expected, inputState, opts);
  await humanDelay(150, 350);
  values = await readLoginValues(page);
  if (pick(values) === expected) {
    log(`${kind} field filled after direct focus retry`);
    return true;
  }
  log(`${kind} field still mismatched after focus retry: got_len=${pick(values) ? pick(values).length : 0}`);
  try {
    const locator = page.locator(selector).first();
    await locator.fill(expected);
    await humanDelay(100, 250);
    values = await readLoginValues(page);
    if (pick(values) === expected) {
      log(`${kind} field filled via locator.fill fallback`);
      return true;
    }
  } catch {}
  log(`${kind} field cannot be verified; refusing to submit`);
  return false;
}

async function fillAndSubmitLogin(page, job, inputState) {
  let info = await inspectLogin(page);
  if (!info.email && !info.password) return false;

  if (info.email && !info.password) {
    if (!info.email.topInView) {
      info = await bringIntoView(
        page,
        () => inspectLogin(page).then((x) => x && { ...x, rect: x.email }),
        EMAIL_SEL
      );
    }
    if (!(await fillField(page, 'email', info.email, job.username, inputState, { pauseChance: 0.07 }))) return false;
    info = await inspectLogin(page);
    if (info.submit) {
      if (!info.submit.topInView) {
        info = await bringIntoView(
          page,
          () => inspectLogin(page).then((x) => x && { ...x, rect: x.submit }),
          SUBMIT_SEL
        );
      }
      await humanClick(page, info.submit, inputState);
    } else if (info.email) {
      await page.keyboard.press('Enter');
    }
    await humanDelay(700, 1300);
    for (let i = 0; i < 20; i++) {
      info = await inspectLogin(page).catch(() => null);
      if (!info || info.password) break;
      await sleep(300);
    }
    if (!info) return true; // navigated away already
    if (!info.password) return false;
  } else if (info.email) {
    if (!info.email.topInView) {
      info = await bringIntoView(
        page,
        () => inspectLogin(page).then((x) => x && { ...x, rect: x.email }),
        EMAIL_SEL
      );
    }
    if (!(await fillField(page, 'email', info.email, job.username, inputState, { pauseChance: 0.07 }))) return false;
    await humanDelay(280, 750);
    info = await inspectLogin(page);
  }

  if (info.password) {
    let moved = info.password;
    if (!moved.topInView) {
      const brought = await bringIntoView(
        page,
        () => inspectLogin(page).then((x) => x && { ...x, rect: x.password }),
        PASSWORD_SEL
      );
      if (brought) info = brought;
      moved = info.password;
    }
    if (!(await fillField(page, 'password', moved, job.password, inputState, { pauseChance: 0.04 }))) return false;
    await humanDelay(300, 800);
  }

  const values = await readLoginValues(page);
  if (values.email !== null && values.email !== job.username) {
    log(`login email mismatch before submit: expected_len=${job.username.length} got_len=${values.email.length}`);
    return false;
  }
  if (values.password !== null && values.password !== job.password) {
    log(`login password mismatch before submit: expected_len=${job.password.length} got_len=${values.password.length}`);
    return false;
  }

  info = await inspectLogin(page);
  if (info.submit && !info.submit.disabled) {
    if (!info.submit.topInView) {
      info = await bringIntoView(
        page,
        () => inspectLogin(page).then((x) => x && { ...x, rect: x.submit }),
        SUBMIT_SEL
      );
    }
    await humanClick(page, info.submit, inputState);
    return true;
  }
  if (info.password || info.email) {
    await page.keyboard.press('Enter');
    return true;
  }
  return false;
}

async function handleConsent(page, inputState) {
  let info = await inspectConsent(page);
  if (!info.checkbox && !info.allow) return false;

  if (info.checkbox && !info.checkbox.checked) {
    if (!info.checkbox.topInView) {
      info = await bringIntoView(
        page,
        () => inspectConsent(page).then((x) => x && { ...x, rect: x.checkbox }),
        CONSENT_CHECKBOX_SEL
      );
    }
    if (info.checkbox) {
      await humanClick(page, info.checkbox, inputState);
      await humanDelay(220, 650);
    }
    info = await inspectConsent(page);
    if (info.checkbox && !info.checkbox.checked) return false;
  }

  // Scroll the whole consent page in human-sized steps before looking for Allow.
  for (let step = 0; step < 8; step++) {
    info = await inspectConsent(page);
    const h = info.innerHeight || MIN_VIEWPORT_HEIGHT;
    if (!info.scrollHeight || info.scrollY + h >= info.scrollHeight - 4) break;
    const advance = Math.round(h * rand(0.55, 0.75));
    try {
      await page.mouse.wheel(0, advance);
    } catch {
      break;
    }
    await humanDelay(220, 520);
    const after = await inspectConsent(page);
    if (after.scrollY <= info.scrollY) break;
  }

  for (let attempt = 0; attempt < 14; attempt++) {
    info = await inspectConsent(page);
    if (!info.allow) return false;
    if (!info.allow.topInView) {
      info = await bringIntoView(
        page,
        () => inspectConsent(page).then((x) => x && { ...x, rect: x.allow }),
        '[name="allow_submit"], button[type="submit"], input[type="submit"], #accept'
      );
    }
    if (info.allow && !info.allow.disabled) break;
    await humanDelay(180, 420);
  }
  info = await inspectConsent(page);
  if (!info.allow || info.allow.disabled) return false;
  if (!info.allow.topInView) {
    info = await bringIntoView(
      page,
      () => inspectConsent(page).then((x) => x && { ...x, rect: x.allow }),
      '[name="allow_submit"], button[type="submit"], input[type="submit"], #accept'
    );
  }
  if (!info.allow || info.allow.disabled) return false;
  return humanClick(page, info.allow, inputState);
}

// ---------------------------------------------------------------------------
// Job execution

function validateJobUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid job URL' };
  }
  const host = parsed.hostname.toLowerCase();
  const testHost = host === '127.0.0.1' || host === 'localhost';
  if (host === 'access.pokemon.com') {
    if (parsed.protocol !== 'https:') return { ok: false, reason: 'job URL must be https' };
    return { ok: true };
  }
  if (config.testMode && testHost) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: 'test job URL must be http or https' };
    }
    return { ok: true };
  }
  return { ok: false, reason: 'job URL host is not allowed' };
}

async function handleJob(job) {
  const jobCtx = {
    id: job.id,
    username: job.username,
    route: undefined, // null is the browser's own connection
    cancelled: false,
    abort: null,
  };
  currentJob = jobCtx;

  const pick = pickRoute();
  if (pick.noRoute) {
    sendResult(jobCtx, { status: 'ERROR', reason: 'the proxy list has no valid proxy', category: 'proxy' });
    return;
  }
  if (pick.allResting) {
    sendResult(jobCtx, { status: 'ERROR', reason: 'every proxy is resting after a failure', category: 'proxy' });
    return;
  }
  jobCtx.route = pick.route;

  const valid = validateJobUrl(job.url);
  if (!valid.ok) {
    sendResult(jobCtx, { status: 'ERROR', reason: valid.reason, category: 'error' }, 'firefox-playwright');
    return;
  }

  const timeoutMs = Number(job.timeout_ms) > 0 ? Number(job.timeout_ms) : 70_000;
  const deadline = Date.now() + timeoutMs;
  const route = jobCtx.route;
  const mapped = routeWithMap(route);
  const tz = validTimezone((route && route.timezone) || config.timezone);
  const locale = (route && route.locale) || config.locale;
  const acceptLanguage = proxies.acceptLanguage(locale) || locale;
  const engineBase = 'firefox-playwright';
  let browser = null;
  let context = null;
  let page = null;
  let engine = engineBase;

  jobCtx.abort = () => {
    if (context) context.close().catch(() => {});
    if (page) page.close().catch(() => {});
  };

  try {
    log(`job ${shortId(job.id)} for ${job.username} — ${proxies.label(route)}`
      + (mapped && mapped !== route ? ` via local ${mapped.scheme}://${hostPort(mapped)}` : '')
      + ` tz=${tz} lang=${locale}`);

    const launchPrefs = {
      'dom.webdriver.enabled': false,
      'browser.aboutConfig.showWarning': false,
    };
    // Playwright's proxy setting does not cover WebRTC: keep that traffic on the proxy too.
    if (route) launchPrefs['media.peerconnection.ice.proxy_only'] = true;
    browser = await firefox.launch({
      headless: config.headless,
      timeout: 25_000,
      firefoxUserPrefs: launchPrefs,
    });
    engine = `${engineBase} ${browser.version()}`;

    const proxy = playwrightProxy(route);
    context = await browser.newContext({
      ...(proxy ? { proxy } : {}),
      locale,
      timezoneId: tz,
      extraHTTPHeaders: { 'Accept-Language': acceptLanguage },
      viewport: null,
      colorScheme: 'light',
    });
    await context.addInitScript(() => {
      try {
        Object.defineProperty(Navigator.prototype, 'webdriver', {
          get: () => false,
          configurable: true,
        });
      } catch {}
    });

    page = await context.newPage();
    let hcaptchaSeen = false;
    let navPending = false;
    let observedCode = null;
    let lastBlocked = null;

    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      navPending = false;
      hcaptchaSeen = false; // it described the previous page
    });
    page.on('requestfailed', (request) => {
      if (request.isNavigationRequest()) navPending = false;
    });
    page.on('request', (request) => {
      const url = request.url();
      try {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navPending = true;
        if (pageLogic.isHCaptchaRequest(url)) hcaptchaSeen = true;
      } catch {}
      if (/pokemongolive\.com|\/dl\?|pokemongo:\/\/|127\.0\.0\.1|localhost/i.test(url)) {
        const code = extractCodeFromText('', url);
        if (code) observedCode = code;
      }
    });
    page.on('response', (response) => {
      try {
        if (!response.request().isNavigationRequest()) return;
        if (response.frame() !== page.mainFrame()) return;
        const host = new URL(response.url()).hostname.toLowerCase();
        if (host !== 'access.pokemon.com' && !(config.testMode && (host === '127.0.0.1' || host === 'localhost'))) return;
        if ([403, 429, 503].includes(response.status())) {
          const h = response.headers();
          const picked = {};
          for (const name of ['content-type', 'x-cdn', 'x-iinfo', 'location', 'server']) {
            if (h[name]) picked[name] = h[name];
          }
          lastBlocked = { status: response.status(), url: response.url().slice(0, 160), headers: picked };
        }
      } catch {}
    });

    try {
      await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      const failedUrl = page.url();
      if (pageLogic.isLoadFailure(message, failedUrl)) {
        log(`job ${shortId(job.id)} — page load failed: ${message.split('\n')[0]}`);
        sendResult(jobCtx, {
          status: 'ERROR',
          reason: `could not load login page: ${message.split('\n')[0]}`,
          category: 'load_error',
          route_failed: true,
        }, engine);
        return;
      }
    }

    const inputState = makeInputState();
    let lastState = null;
    let lastStateChangedAt = Date.now();
    let challengeReported = false;
    let loginAttempts = 0;
    let loginLastAttempt = 0;
    let consentLastAttempt = 0;

    while (Date.now() < deadline) {
      if (jobCtx.cancelled) return;
      if (page.isClosed()) {
        sendResult(jobCtx, { status: 'ERROR', reason: 'job tab closed', category: 'error' }, engine);
        return;
      }

      let snapshot;
      try {
        snapshot = await snapshotPage(page);
      } catch (err) {
        if (jobCtx.cancelled) return;
        await sleep(250);
        continue;
      }

      const code = observedCode || extractCodeFromText(snapshot.html, snapshot.url);
      if (code) {
        sendResult(jobCtx, { status: 'SUCCESS', login_code: code, category: 'success' }, engine);
        return;
      }

      const state = pageLogic.classifyPage(snapshot.html, snapshot.text);
      if (state !== lastState) {
        lastState = state;
        lastStateChangedAt = Date.now();
        if (state !== 'challenge') challengeReported = false;
        log(`job ${shortId(job.id)} — page: ${state} ${snapshot.url.slice(0, 100)}`);
      }

      if (lastBlocked) {
        const imperva = pageLogic.parseImpervaError(snapshot.html, snapshot.url, snapshot.text);
        const accountRefused = !imperva && pageLogic.isPtcRefusal(lastBlocked.status, lastBlocked.headers);
        const reason = accountRefused
          ? 'refused by PTC after the login was sent (HTTP 403): account, connection or cookies'
          : imperva
          ? `blocked by Imperva (Error ${imperva.code}: ${imperva.reason})`
          : `blocked by the bot check (HTTP ${lastBlocked.status})`;
        const blockText = (snapshot.text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
        log(`job ${shortId(job.id)} — HTTP ${lastBlocked.status} page=${lastBlocked.url}`
          + ` headers=${JSON.stringify(lastBlocked.headers)} text=${JSON.stringify(blockText)}`);
        sendResult(jobCtx, {
          status: 'ERROR', reason, category: accountRefused ? 'route_failed' : 'blocked', route_failed: true,
        }, engine);
        return;
      }

      if (state === 'success') {
        const successCode = extractCodeFromText(snapshot.html, snapshot.url);
        if (successCode) {
          sendResult(jobCtx, { status: 'SUCCESS', login_code: successCode, category: 'success' }, engine);
          return;
        }
      }

      if (state === 'invalid') {
        const invalidText = (snapshot.text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
        log(`job ${shortId(job.id)} — invalid page: ${JSON.stringify(invalidText)}`);
        sendResult(jobCtx, { status: 'INVALID', category: 'invalid' }, engine);
        return;
      }
      if (state === 'banned') {
        sendResult(jobCtx, { status: 'BANNED', category: 'banned' }, engine);
        return;
      }
      if (state === 'blocked') {
        const imperva = pageLogic.parseImpervaError(snapshot.html, snapshot.url, snapshot.text);
        const reason = imperva
          ? `blocked by Imperva (Error ${imperva.code}: ${imperva.reason})`
          : 'blocked by bot check';
        sendResult(jobCtx, {
          status: 'ERROR', reason, category: 'blocked', route_failed: true,
        }, engine);
        return;
      }

      const humanChallenge = hcaptchaSeen ||
        /h-captcha|hcaptcha/i.test(snapshot.html) ||
        /verify you are a human|i am human|hcaptcha/i.test(snapshot.text);

      if (humanChallenge && state !== 'consent') {
        if (!challengeReported) {
          challengeReported = true;
          wsSend({ type: 'challenge', id: job.id });
          log(`job ${shortId(job.id)} — hCaptcha on screen; waiting for a person in the Firefox window`);
          focusPage(page);
        }
        await sleep(400);
        continue;
      }

      if (state === 'consent') {
        if (!navPending && Date.now() - consentLastAttempt >= 3500) {
          consentLastAttempt = Date.now();
          log(`job ${shortId(job.id)} — consent page; handling Allow`);
          try {
            await handleConsent(page, inputState);
          } catch (err) {
            log(`job ${shortId(job.id)} — consent handling error: ${err && err.message ? err.message.split('\n')[0] : err}`);
          }
          consentLastAttempt = Date.now();
        }
        await sleep(400);
        continue;
      }

      if (state === 'login') {
        // Wait based on when the previous submission finished, not when its fill
        // began: a slow human-like fill must not trigger an immediate second POST.
        const freshAttempt = loginAttempts === 0 ||
          (Date.now() - loginLastAttempt > 12_000 && Date.now() - lastStateChangedAt > 3000 && loginAttempts < 2);
        if (freshAttempt) {
          loginLastAttempt = Date.now();
          loginAttempts += 1;
          log(`job ${shortId(job.id)} — filling login form (attempt ${loginAttempts})`);
          try {
            const ok = await fillAndSubmitLogin(page, job, inputState);
            loginLastAttempt = Date.now();
            log(`job ${shortId(job.id)} — login submit ${ok ? 'requested' : 'did not find fields'}`);
          } catch (err) {
            loginLastAttempt = Date.now();
            log(`job ${shortId(job.id)} — login fill error: ${err && err.message ? err.message.split('\n')[0] : err}`);
          }
        }
        await sleep(400);
        continue;
      }

      if (state === 'unknown' && Date.now() - lastStateChangedAt > 25_000) {
        sendResult(jobCtx, {
          status: 'ERROR',
          reason: 'unrecognized page',
          category: 'unknown_page',
        }, engine);
        return;
      }

      // state === 'challenge' without an hCaptcha marker: Imperva's automatic JS
      // interstitial. Give its script time to redirect to the login form.
      if (state === 'challenge' && Date.now() - lastStateChangedAt > 25_000) {
        sendResult(jobCtx, {
          status: 'ERROR',
          reason: 'bot check page did not clear',
          category: 'blocked',
        }, engine);
        return;
      }

      await sleep(400);
    }

    if (!jobCtx.cancelled) {
      sendResult(jobCtx, {
        status: 'ERROR',
        reason: 'local queue timeout',
        category: 'local_timeout',
      }, engine);
    }
  } catch (err) {
    if (!jobCtx.cancelled) {
      const message = `worker error: ${err && err.message ? err.message.split('\n')[0] : err}`;
      log(`job ${shortId(job.id)} — ${message}`);
      sendResult(jobCtx, { status: 'ERROR', reason: message, category: 'load_error' }, engine);
    }
  } finally {
    try { if (page && !page.isClosed()) await page.close(); } catch {}
    try { if (context) await context.close(); } catch {}
    try { if (browser) await browser.close(); } catch {}
    if (currentJob === jobCtx) currentJob = null;
  }
}

// ---------------------------------------------------------------------------
// Startup / shutdown

process.on('SIGINT', () => {
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (currentJob && currentJob.abort) {
    try { currentJob.abort(); } catch {}
  }
  try { if (ws) ws.close(); } catch {}
  setTimeout(() => process.exit(0), 500);
});
process.on('SIGTERM', () => {
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (currentJob && currentJob.abort) {
    try { currentJob.abort(); } catch {}
  }
  try { if (ws) ws.close(); } catch {}
  setTimeout(() => process.exit(0), 500);
});

log(`starting (headless=${config.headless}, test=${config.testMode}, engine=firefox ${require('playwright/package.json').version})`);
connect();
