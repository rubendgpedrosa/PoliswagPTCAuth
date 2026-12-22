'use strict';

// 127.0.0.1, not localhost: Firefox-based browsers resolve `localhost` to IPv6 ::1
// first, but the server binds IPv4 (0.0.0.0), so ws://localhost would be refused.
//
// Some Firefox-family profiles require wss from extension pages. The helper serves wss
// after `poliswag-passport cert` creates cert files, or when TLS_KEY/TLS_CERT are set.
const IS_FIREFOX_FAMILY = /\bFirefox\//.test(navigator.userAgent);
// Trusted input goes through chrome.debugger: CDP input is dispatched by the browser
// process, so the page sees isTrusted events. Chrome only (Firefox has no CDP), and
// the "debugger" permission is optional, asked for when the setting is switched on.
const CAN_TRUST_INPUT = !IS_FIREFOX_FAMILY && !!chrome.debugger;
const LOCAL_WS_URLS = IS_FIREFOX_FAMILY
  ? ['wss://127.0.0.1:5443/ws', 'ws://127.0.0.1:5090/ws']
  : ['ws://127.0.0.1:5090/ws', 'wss://127.0.0.1:5443/ws'];
const LOCAL_HEALTH_URL = 'http://127.0.0.1:5090/health';
let wsUrlIdx = 0;

// Connection settings. helper is the normalizeHelperUrl() result for the saved Helper URL
// (local: true when it is empty). The token is only ever put into the WebSocket URL; it is
// never logged or shown (the logged/displayed URL is the one without query parameters).
const settings = {
  helperUrl: '', workerToken: '', trustedInput: true, manualLogin: false, reuseImpervaCookies: true,
};
let helper = { ok: true, local: true };

function wsUrls() {
  return helper.local ? LOCAL_WS_URLS : [helper.wsUrl];
}

// Shows a small "update available" link when the helper knows of a newer release.
// The helper does the checking (once a day); this page contacts nothing new.
function showUpdateNotice(latestVersion) {
  const el = document.getElementById('updateNotice');
  if (!el) return;
  const installed = chrome.runtime.getManifest().version;
  if (!versionLogic.isNewer(latestVersion, installed)) {
    el.hidden = true;
    return;
  }
  el.textContent = `Update available: ${latestVersion}`;
  el.title = `You have ${installed}. Click to open the download page.`;
  el.href = versionLogic.RELEASES_URL;
  el.hidden = false;
}

function healthUrl() {
  return helper.local ? LOCAL_HEALTH_URL : helper.healthUrl;
}

function needsFirefoxWssWarning(h) {
  return IS_FIREFOX_FAMILY && h.ok && !h.local && !h.secure && !h.loopback;
}

const FIREFOX_WSS_WARNING = 'Firefox/Zen only allow wss:// to remote helpers. Use a wss:// URL (a reverse proxy with TLS in front of the helper).';

// One worker ID per control tab. sessionStorage survives reloads of this tab, so a
// reload reconnects as the same worker (the helper replaces the stale connection).
function loadWorkerId() {
  let id = null;
  try { id = sessionStorage.getItem('poliswagWorkerId'); } catch {}
  if (!helperUrl.isValidWorkerId(id)) {
    id = crypto.randomUUID();
    try { sessionStorage.setItem('poliswagWorkerId', id); } catch {}
  }
  return id;
}
const WORKER_ID = loadWorkerId();

const statusEl = document.getElementById('status');
const serverWarningEl = document.getElementById('serverWarning');
const serverWarningTitleEl = document.getElementById('serverWarningTitle');
const serverWarningTextEl = document.getElementById('serverWarningText');
const serverWarningHintEl = document.getElementById('serverWarningHint');
const startCommandEl = document.getElementById('startCommand');
const permissionsWarningEl = document.getElementById('permissionsWarning');
const grantPermissionsBtn = document.getElementById('grantPermissions');
const logEl = document.getElementById('log');
const activeJobsEl = document.getElementById('activeJobs');
const helperFormEl = document.getElementById('helperForm');
const helperUrlInputEl = document.getElementById('helperUrlInput');
const workerTokenInputEl = document.getElementById('workerTokenInput');
const trustedInputEl = document.getElementById('trustedInput');
const manualLoginEl = document.getElementById('manualLogin');
const reuseImpervaCookiesEl = document.getElementById('reuseImpervaCookies');
const helperSettingsMsgEl = document.getElementById('helperSettingsMsg');
const helperSettingsWarningEl = document.getElementById('helperSettingsWarning');
const workerIdEl = document.getElementById('workerId');
const statEls = {
  total: document.getElementById('statTotal'),
  success: document.getElementById('statSuccess'),
  failed: document.getElementById('statFailed'),
  challenges: document.getElementById('statChallenges'),
};

const stats = {
  total: 0,
  success: 0,
  failed: 0,
  challenges: 0,
};

function shortId(id) {
  return id ? id.slice(0, 8) : 'unknown';
}

function elapsed(startedAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

const LOG_CAP = 300;
let logLines = []; // newest first

function renderLog() {
  logEl.textContent = logLines.join('\n');
}

function log(line) {
  const ts = new Date().toLocaleTimeString();
  logLines.unshift(`${ts}  ${line}`);
  if (logLines.length > LOG_CAP) logLines.length = LOG_CAP;
  renderLog();
}

function renderStats() {
  statEls.total.textContent = String(stats.total);
  statEls.success.textContent = String(stats.success);
  statEls.failed.textContent = String(stats.failed);
  statEls.challenges.textContent = String(stats.challenges);
}

function renderActiveJobs() {
  const entries = [...tabJobs.entries()];
  if (entries.length === 0) {
    activeJobsEl.innerHTML = '<div class="empty">No active jobs.</div>';
    return;
  }

  activeJobsEl.textContent = '';
  for (const [tabId, job] of entries) {
    const row = document.createElement('div');
    row.className = 'job';

    const body = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'job-title';
    title.textContent = job.username;
    const meta = document.createElement('div');
    meta.className = 'job-meta';
    meta.textContent = `${shortId(job.id)} · ${elapsed(job.startedAt)} · tab ${tabId}`;
    body.append(title, meta);

    const tag = document.createElement('div');
    const hasChallenge = challengedJobs.has(job.id);
    tag.className = hasChallenge ? 'tag challenge' : 'tag';
    tag.textContent = hasChallenge ? 'challenge' : 'running';

    row.append(body, tag);
    activeJobsEl.append(row);
  }
}

function render() {
  renderStats();
  renderActiveJobs();
}

// jobs in flight: tabId -> { id, username, password, url }
const tabJobs = new Map();
// Login windows this control tab opened (tabId -> windowId), to close them with the job.
const tabWindows = new Map();
// Windows still closing: a new login must not open while one is, because parallel
// private windows share one private profile (and its cookies).
let closingWindows = 0;
// Jobs whose result is sent but whose tab/cookies are still being finished.
let finishingJobs = 0;
// True when the extension may open private windows. Decided once at start.
let incognitoMode = false;
let warnedOtherIncognito = false;
const challengedJobs = new Set();
const pendingResults = [];
// Jobs whose tab is still being created, and those cancelled during that time.
const startingJobs = new Set();
const cancelledBeforeStart = new Set();

const SITE_ORIGIN = 'https://access.pokemon.com';
const SITE_ORIGINS = [
  'https://access.pokemon.com',
  'https://www.pokemon.com',
  'https://pokemon.com',
  'https://www.pokemongolive.com',
];
const IMPERVA_URL = 'https://access.pokemon.com/';
const OPEN_TABS_KEY = 'poliswagOpenLoginTabs';
const ROUTE_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_JOB_TIMEOUT_MS = 70_000;
const CHALLENGE_STRIKE_COUNT = 2;
const CHALLENGE_STRIKE_WINDOW_MS = 10 * 60_000;
const CHALLENGE_COOLDOWN_MS = 2 * 60_000;

// Each login runs in its own private (incognito) window: a fresh browser profile with
// no cookies, storage or cache from any earlier login. Needs "Allow in Incognito" on
// the extension; without it we fall back to a normal tab and wipe the site's data.
async function isIncognitoAllowed() {
  try {
    if (globalThis.browser && browser.extension && browser.extension.isAllowedIncognitoAccess) {
      return !!(await browser.extension.isAllowedIncognitoAccess());
    }
    return await new Promise((resolve) => {
      chrome.extension.isAllowedIncognitoAccess((ok) => {
        void chrome.runtime.lastError;
        resolve(!!ok);
      });
    });
  } catch {
    return false;
  }
}

// Removes every trace of the PTC site from the normal profile (fallback path only).
async function clearSiteData() {
  const types = {
    cache: true,
    cookies: true,
    localStorage: true,
    indexedDB: true,
    serviceWorkers: true,
    pluginData: true,
  };
  if (IS_FIREFOX_FAMILY) {
    // Firefox's browsingData takes hostnames, not origins, and has no webSQL type.
    await chrome.browsingData.remove({ hostnames: ['access.pokemon.com', 'pokemon.com', 'pokemongolive.com'] }, types);
  } else {
    await chrome.browsingData.remove({ origins: SITE_ORIGINS }, { ...types, webSQL: true });
  }
}

// Opens a fresh profile for a login: a private window when allowed, else a normal tab
// after wiping the site's data. Returns the tab, or null when none could be opened.
async function openLoginTab(active) {
  if (incognitoMode) {
    const win = await chrome.windows.create({ url: 'about:blank', incognito: true, focused: active });
    const tab = win.tabs && win.tabs[0];
    if (tab) {
      if (tab.incognito === undefined) tab.incognito = true;
      tabWindows.set(tab.id, win.id);
      if (!warnedOtherIncognito) {
        warnedOtherIncognito = true;
        try {
          const wins = await chrome.windows.getAll();
          if (wins.some((w) => w.incognito && w.id !== win.id)) {
            log('warning: another private window is open. The private profile is only discarded when the last private window closes, so its cookies can reach the next login');
          }
        } catch {}
      }
      return tab;
    }
    return null;
  }
  const tab = await chrome.tabs.create({ url: 'about:blank', active });
  if (tab.incognito === undefined) tab.incognito = false;
  // Without incognito access the tab shares the normal profile: clear the PTC site's
  // data so this login still starts with a fresh profile for the site.
  try {
    await clearSiteData();
  } catch (err) {
    chrome.tabs.remove(tab.id).catch(() => {});
    throw err;
  }
  return tab;
}

// -- Per-route bot-check cookies ------------------------------------------------
const impervaJar = globalThis.impervaCookies ? impervaCookies.createJar() : null;
let cookieWarningLogged = false;

function warnCookiesOnce(message) {
  if (cookieWarningLogged) return;
  cookieWarningLogged = true;
  log(message);
}

async function cookieStoreForTab(tabId, incognito) {
  try {
    if (!chrome.cookies || !chrome.cookies.getAllCookieStores) return undefined;
    const stores = await chrome.cookies.getAllCookieStores();
    const withTab = stores.find((store) => Array.isArray(store.tabIds) && store.tabIds.includes(tabId));
    if (withTab) return withTab.id;
    if (incognito) {
      const nonDefault = stores.find((store) => store.id !== '0');
      if (nonDefault) return nonDefault.id;
    }
  } catch {}
  return undefined;
}

function cookieDetailsFor(cookie, storeId) {
  const details = {
    url: IMPERVA_URL,
    name: cookie.name,
    value: cookie.value,
    path: cookie.path || '/',
    secure: cookie.secure !== false,
    httpOnly: cookie.httpOnly === true,
  };
  if (cookie.hostOnly === false && cookie.domain) details.domain = cookie.domain;
  if (typeof cookie.expirationDate === 'number') details.expirationDate = cookie.expirationDate;
  if (['no_restriction', 'lax', 'strict', 'unspecified'].includes(cookie.sameSite)) details.sameSite = cookie.sameSite;
  if (storeId !== undefined) details.storeId = storeId;
  return details;
}

async function restoreRouteCookies(tab, route) {
  if (!settings.reuseImpervaCookies || !impervaJar || !chrome.cookies) return null;
  const state = impervaJar.take(proxies.routeOf(route));
  const hasStorage = Object.keys(state.storage).length > 0;
  if (state.cookies.length === 0 && !hasStorage) return null;
  const storeId = await cookieStoreForTab(tab.id, tab.incognito === true);
  if (tab.incognito === true && storeId === undefined) {
    warnCookiesOnce('could not find the private cookie store; bot-check cookies were not reused');
    return null;
  }
  let restored = 0;
  for (const cookie of state.cookies) {
    try {
      await chrome.cookies.set(cookieDetailsFor(cookie, storeId));
      restored += 1;
    } catch {}
  }
  if (restored > 0) {
    log(`restored ${restored} bot-check cookies for ${proxies.label(route)}`);
  }
  return hasStorage ? state.storage : null;
}

async function saveRouteCookies(tabId, incognito, route, success, storage) {
  if (!settings.reuseImpervaCookies || !impervaJar) return;
  if (!chrome.cookies) {
    warnCookiesOnce('cookie reuse needs the extension "cookies" permission; reload the extension to grant it');
    return;
  }
  const key = proxies.routeOf(route);
  if (!success) {
    impervaJar.record(key, false, []);
    return;
  }
  try {
    const storeId = await cookieStoreForTab(tabId, incognito);
    if (incognito && storeId === undefined) {
      warnCookiesOnce('could not find the private cookie store; bot-check cookies were not saved');
      impervaJar.record(key, false, []);
      return;
    }
    const options = { url: IMPERVA_URL };
    if (storeId !== undefined) options.storeId = storeId;
    const cookies = await chrome.cookies.getAll(options);
    const kept = impervaCookies.pickCookies(cookies);
    const keptStorage = impervaCookies.pickStorage(storage);
    impervaJar.record(key, true, kept, keptStorage);
    const storageNote = Object.keys(keptStorage).length > 0 ? ` and ${Object.keys(keptStorage).join(',')} storage` : '';
    if (kept.length > 0) log(`kept ${kept.length} bot-check cookies${storageNote} for ${proxies.label(route)}`);
  } catch (err) {
    warnCookiesOnce(`could not read bot-check cookies: ${err && err.message ? err.message : err}`);
    impervaJar.record(key, false, []);
  }
}

// -- Trusted input ------------------------------------------------------------
// The debugger attaches to the login tab for the length of a job. Chrome shows an
// infobar while it is attached, so it is released as soon as the tab closes.
const debuggerTabs = new Set();
const inputFallbackWarned = new Set();
// tabId -> hash of the CSRF token in the form we filled, to compare with the cookie.
const formTokens = new Map();
const inputQueues = new Map();
const pointerPositions = new Map(); // tabId -> last mouse position, for continuous paths
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ensureDebugger(tabId) {
  if (debuggerTabs.has(tabId)) return true;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    debuggerTabs.add(tabId);
    // Only Input/Emulation/Network and the Page init-script command are sent to the
    // debugger. Never enable Runtime or Console: those CDP domains are the leak
    // modern anti-bot checks probe for (Error.prepareStackTrace / stack timing).
    log('trusted input: attached the debugger to the login tab');
    return true;
  } catch (err) {
    if (!inputFallbackWarned.has(tabId)) {
      inputFallbackWarned.add(tabId);
      log(`trusted input: could not attach the debugger (${err && err.message ? err.message : err}); page-event fallback is detectable`);
    }
    return false;
  }
}

function releaseDebugger(tabId) {
  inputQueues.delete(tabId);
  formTokens.delete(tabId);
  inputFallbackWarned.delete(tabId);
  pointerPositions.delete(tabId);
  if (!debuggerTabs.delete(tabId)) return;
  try {
    chrome.debugger.detach({ tabId }).catch(() => {});
  } catch {}
}

// Apply optional per-proxy geo hints to the login tab before it navigates:
// JS timezone/locale, the Accept-Language request header, and the saved Imperva
// reese84 localStorage token. Chrome/Edge only.
async function applyRouteEmulation(tabId, route, jobId, storage) {
  const storageValues = impervaCookies.pickStorage(storage);
  const hasStorage = Object.keys(storageValues).length > 0;
  const hasGeoHints = !!(route && (route.timezone || route.locale));
  if (!hasGeoHints && !hasStorage) return;
  if (!CAN_TRUST_INPUT || typeof chrome.debugger === 'undefined') {
    if (hasGeoHints) log(`job ${shortId(jobId)} — route has timezone/locale hints; this browser cannot emulate them`);
    if (hasStorage) log(`job ${shortId(jobId)} — saved Imperva storage cannot be restored in this browser`);
    return;
  }
  if (!(await ensureDebugger(tabId))) {
    log(`job ${shortId(jobId)} — could not attach debugger for timezone/locale hints or saved storage`);
    return;
  }
  const applied = [];
  if (hasStorage) {
    // Runs before any page script on the login origin; plain localStorage writes
    // only, no native-function patching, so it does not leave tamper traces.
    const writes = Object.entries(storageValues)
      .map(([key, value]) => `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)});`)
      .join('');
    const source = `(function(){try{if(location.hostname==="access.pokemon.com"){${writes}}}catch(e){}})();`;
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Page.addScriptToEvaluateOnNewDocument', { source });
      applied.push(`storage=${Object.keys(storageValues).join(',')}`);
    } catch (err) {
      log(`job ${shortId(jobId)} — could not restore Imperva storage: ${err && err.message ? err.message : err}`);
    }
  }
  if (route && route.timezone) {
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Emulation.setTimezoneOverride', {
        timezoneId: route.timezone,
      });
      applied.push(`timezone=${route.timezone}`);
    } catch (err) {
      log(`job ${shortId(jobId)} — could not set timezone ${route.timezone}: ${err && err.message ? err.message : err}`);
    }
  }
  if (route && route.locale) {
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Emulation.setLocaleOverride', {
        locale: route.locale,
      });
      applied.push(`locale=${route.locale}`);
    } catch (err) {
      log(`job ${shortId(jobId)} — could not set locale ${route.locale}: ${err && err.message ? err.message : err}`);
    }
    try {
      const acceptLanguage = proxies.acceptLanguage(route.locale);
      await chrome.debugger.sendCommand({ tabId }, 'Network.setExtraHTTPHeaders', {
        headers: {
          'Accept-Language': acceptLanguage,
        },
      });
    } catch (err) {
      log(`job ${shortId(jobId)} — could not set Accept-Language header: ${err && err.message ? err.message : err}`);
    }
  }
  if (applied.length > 0) {
    log(`job ${shortId(jobId)} — emulating ${applied.join(', ')} for ${route ? proxies.label(route) : "the browser's own connection"}`);
  }
}

// One input sequence at a time per tab: the content script awaits each reply, and
// typing at 40-140 ms per character arrives faster than a command round trip.
function sendInput(tabId, commands) {
  const run = async () => {
    for (const command of commands) {
      await chrome.debugger.sendCommand({ tabId }, command.method, command.params);
      if (command.delayMs > 0) await sleep(command.delayMs);
    }
    return { ok: true };
  };
  const queue = inputQueues.get(tabId) || Promise.resolve();
  const next = queue
    .then(run, run)
    .catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
  inputQueues.set(tabId, next.then(() => {}, () => {}));
  return next;
}

async function handleNativeInput(tabId, msg) {
  if (!settings.trustedInput || !CAN_TRUST_INPUT) return { ok: false };
  if (typeof cdpInput === 'undefined') {
    log('trusted input: lib/cdpInput.js did not load, using page events');
    return { ok: false };
  }
  if (!(await ensureDebugger(tabId))) return { ok: false };
  let commands;
  const previous = pointerPositions.get(tabId);
  if (msg.op === 'tap') {
    commands = cdpInput.tap(msg.x, msg.y, undefined, previous);
    pointerPositions.set(tabId, { x: msg.x, y: msg.y });
  }
  else if (msg.op === 'type') commands = cdpInput.type(msg.text);
  else if (msg.op === 'backspace') commands = cdpInput.backspace();
  else if (msg.op === 'scroll') commands = cdpInput.scroll(msg.dx, msg.dy, msg.x, msg.y);
  else if (msg.op === 'move') {
    commands = cdpInput.move(msg.x, msg.y, undefined, previous);
    pointerPositions.set(tabId, { x: msg.x, y: msg.y });
  }
  else return { ok: false };
  return sendInput(tabId, commands);
}

if (CAN_TRUST_INPUT && chrome.debugger.onDetach) {
  chrome.debugger.onDetach.addListener((source) => {
    // Also fires when DevTools takes the tab, or the page navigates away.
    if (source && source.tabId != null) {
      debuggerTabs.delete(source.tabId);
      inputQueues.delete(source.tabId);
    }
  });
}

// Closes the login tab (and its private window, if any). Returns a promise that
// resolves when the window is really gone — the next login must wait for it.
function closeLoginTab(tabId) {
  releaseDebugger(tabId);
  const winId = tabWindows.get(tabId);
  tabWindows.delete(tabId);
  closingWindows += 1;
  if (winId != null) {
    return chrome.windows.remove(winId)
      .catch(() => chrome.tabs.remove(tabId).catch(() => {}))
      .finally(() => { closingWindows -= 1; });
  }
  return chrome.tabs.remove(tabId).catch(() => {}).finally(() => { closingWindows -= 1; });
}

// Proxies come only from the helper (its PROXIES_FILE). Without a list, logins use the
// browser's own connection. Only access.pokemon.com goes through a proxy.
// Firefox chooses a proxy per request, so each login tab gets the next route and logins
// run side by side. Chrome has one proxy setting for the whole browser: with proxies it
// runs one login at a time, each on the next route, so no login changes IP halfway.
const proxyApi = globalThis.browser && globalThis.browser.proxy ? globalThis.browser.proxy : chrome.proxy;
const PER_TAB_PROXY = !!(proxyApi && proxyApi.onRequest);
let proxyList = null; // parseList() of the helper's list, or null when it sent none
let proxyListText = null;
let proxyIndex = 0;
let clearingChromeProxy = false;
const tabRoutes = new Map(); // tabId -> route (null = own connection), Firefox only
let chromeRoute = null; // the route Chrome's proxy setting points at now
const waitingJobs = [];
const routeRestUntil = new Map(); // route key -> time it may be used again
const routeChallengeStrikes = new Map(); // route key -> recent challenge timestamps
const queueTimers = new Map(); // job id -> queue-expiry timer
const jobWatchdogs = new Map(); // tab id -> local timeout timer
const notificationTabs = new Map(); // notification id -> tab id

function usingProxies() {
  return !!(proxyList && proxyList.proxies.length);
}

// One login at a time. Every login needs its own clean browser profile: parallel
// private windows would share one private profile (and its cookies), and a login in
// the normal profile needs the site's data wiped before it starts. So the next job
// waits until the previous login's window is fully closed.
function pumpJobs() {
  if (!PER_TAB_PROXY && !usingProxies() && chromeRoute) {
    // The list lost its proxies: let the running login end on its proxy, then give
    // the PTC site its own connection back before the next login starts.
    if (tabJobs.size + startingJobs.size > 0 || clearingChromeProxy) return;
    clearingChromeProxy = true;
    chrome.proxy.settings.clear({ scope: 'regular' }).catch(() => {}).finally(() => {
      chromeRoute = null;
      clearingChromeProxy = false;
      pumpJobs();
    });
    return;
  }
  while (waitingJobs.length) {
    if (tabJobs.size + startingJobs.size + closingWindows + finishingJobs > 0) return;
    startJob(waitingJobs.shift()).finally(pumpJobs);
  }
}

// Next route that is not resting after a failure. Returns { allResting: true }
// when every route (including the browser's own connection) is cooling down.
function pickRoute(now = Date.now()) {
  const routes = usingProxies() ? proxyList.routes : [null];
  for (let i = 0; i < routes.length; i++) {
    const index = (proxyIndex + i) % routes.length;
    const route = routes[index];
    const key = proxies.routeOf(route);
    const until = routeRestUntil.get(key) || 0;
    if (until > now) continue;
    if (until) routeRestUntil.delete(key);
    if (usingProxies()) proxyIndex = (index + 1) % routes.length;
    return { route, allResting: false };
  }
  return { route: null, allResting: true };
}

function noteRouteOutcome(job, result) {
  const key = proxies.routeOf(job.route);
  if (job.challenged) {
    const now = Date.now();
    const recent = (routeChallengeStrikes.get(key) || [])
      .filter((time) => now - time < CHALLENGE_STRIKE_WINDOW_MS);
    recent.push(now);
    routeChallengeStrikes.set(key, recent);
    if (recent.length >= CHALLENGE_STRIKE_COUNT && !(job.route && job.route.rotating)) {
      const until = now + CHALLENGE_COOLDOWN_MS;
      if ((routeRestUntil.get(key) || 0) < until) routeRestUntil.set(key, until);
      log(`${proxies.label(job.route)} had ${recent.length} challenges recently; resting it for ${Math.round(CHALLENGE_COOLDOWN_MS / 60_000)} min`);
    }
  } else if (result.status === 'SUCCESS') {
    routeChallengeStrikes.delete(key);
  }
  if (!(result.routeFailed === true)) {
    if (result.status === 'SUCCESS' && routeRestUntil.delete(key)) {
      log(`${proxies.label(job.route)} works again`);
    }
    return;
  }
  // A rotating proxy gets a new IP on the next request: resting it would only stop logins.
  if (job.route && job.route.rotating) return;
  routeRestUntil.set(key, Date.now() + ROUTE_COOLDOWN_MS);
  log(`${proxies.label(job.route)} failed; resting it for ${Math.round(ROUTE_COOLDOWN_MS / 60_000)} min`);
}

// -- WebRTC leak guard ----------------------------------------------------------
// Proxy settings only cover HTTP traffic. While a proxied login runs, stop WebRTC
// from opening non-proxied UDP sockets that reveal the real IP; restore the
// browser's previous setting as soon as the job ends.
// This uses Chrome's proxy-only UDP policy. Do not replace it with a page-script
// candidate spoof: behind an HTTP proxy, native STUN would still leave from the
// real IP to the page's STUN server. Spoofed candidates need an engine-level or
// proxy-UDP-relay setup (Android's proxyAlign does the candidate rewrite).
const webRtcSetting = chrome.privacy && chrome.privacy.network
  ? chrome.privacy.network.webRTCIPHandlingPolicy
  : null;
const WEBRTC_SAVED_KEY = 'poliswagWebRtcSaved';
let webRtcGuardActive = false;

function chromeSettingGet(setting, details) {
  return new Promise((resolve) => {
    try {
      setting.get(details, (result) => {
        void chrome.runtime.lastError;
        resolve(result ? result.value : undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
}

function chromeSettingSet(setting, value, scope) {
  return new Promise((resolve) => {
    try {
      const details = { value };
      if (scope) details.scope = scope;
      setting.set(details, () => {
        const failed = !!chrome.runtime.lastError;
        resolve(!failed);
      });
    } catch {
      resolve(false);
    }
  });
}

function chromeSettingClear(setting, scope) {
  return new Promise((resolve) => {
    try {
      const details = {};
      if (scope) details.scope = scope;
      setting.clear(details, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

async function restoreSavedWebRtc() {
  if (!webRtcSetting) return;
  let saved = null;
  try {
    const raw = sessionStorage.getItem(WEBRTC_SAVED_KEY);
    if (raw) saved = JSON.parse(raw);
    sessionStorage.removeItem(WEBRTC_SAVED_KEY);
  } catch {}
  if (!saved) return;
  if (saved.regular !== undefined) await chromeSettingSet(webRtcSetting, saved.regular, 'regular');
  if (saved.incognito !== undefined) {
    await chromeSettingSet(webRtcSetting, saved.incognito, 'incognito_persistent');
  } else if (incognitoMode) {
    await chromeSettingClear(webRtcSetting, 'incognito_persistent');
  }
  log('restored the WebRTC setting saved before an earlier login');
}

async function enableWebRtcGuard() {
  if (!webRtcSetting || webRtcGuardActive) return;
  try {
    const regular = await chromeSettingGet(webRtcSetting, {});
    if (regular === undefined) {
      log('WebRTC leak guard unavailable: could not read the browser setting');
      return;
    }
    const saved = { regular };
    if (incognitoMode) {
      const incognito = await chromeSettingGet(webRtcSetting, { incognito: true });
      if (incognito !== undefined) saved.incognito = incognito;
    }
    try { sessionStorage.setItem(WEBRTC_SAVED_KEY, JSON.stringify(saved)); } catch {}
    const regularSet = await chromeSettingSet(webRtcSetting, 'disable_non_proxied_udp', 'regular');
    let incognitoSet = true;
    if (incognitoMode) incognitoSet = await chromeSettingSet(webRtcSetting, 'disable_non_proxied_udp', 'incognito_persistent');
    if (regularSet || incognitoSet) {
      webRtcGuardActive = true;
      log('WebRTC leak guard on for this proxied login (disable_non_proxied_udp)');
    }
  } catch {}
}

async function disableWebRtcGuard() {
  if (!webRtcSetting || !webRtcGuardActive) return;
  webRtcGuardActive = false;
  try {
    let saved = null;
    try {
      const raw = sessionStorage.getItem(WEBRTC_SAVED_KEY);
      if (raw) saved = JSON.parse(raw);
      sessionStorage.removeItem(WEBRTC_SAVED_KEY);
    } catch {}
    if (saved) {
      if (saved.regular !== undefined) await chromeSettingSet(webRtcSetting, saved.regular, 'regular');
      else await chromeSettingClear(webRtcSetting, 'regular');
      if (incognitoMode) {
        if (saved.incognito !== undefined) await chromeSettingSet(webRtcSetting, saved.incognito, 'incognito_persistent');
        else await chromeSettingClear(webRtcSetting, 'incognito_persistent');
      }
    }
    log('WebRTC leak guard restored');
  } catch {}
}

function evaluateFingerprint(job) {
  if (!job || !job._fingerprint || job._fingerprintLogged || typeof fingerprint === 'undefined') return;
  job._fingerprintLogged = true;
  const warnings = [
    ...fingerprint.compare(job._fingerprint, job._headers || {}),
    ...fingerprint.compareRoute(job._fingerprint, job.route),
  ];
  const extra = fingerprint.describe(job._fingerprint);
  log(`job ${shortId(job.id)} — browser check: ${warnings.length ? warnings.join('; ') : 'OK'}${extra ? ` (${extra})` : ''}`);
}

window.addEventListener('pagehide', () => {
  void disableWebRtcGuard();
});

function timeoutFor(job) {
  const raw = Number(job.timeout_ms);
  if (Number.isFinite(raw) && raw >= 5000) return raw;
  return DEFAULT_JOB_TIMEOUT_MS;
}

function clearQueueTimer(id) {
  const timer = queueTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    queueTimers.delete(id);
  }
}

function armQueueTimer(job) {
  clearQueueTimer(job.id);
  const wait = Math.max(1000, timeoutFor(job) - 1500);
  queueTimers.set(job.id, setTimeout(() => {
    queueTimers.delete(job.id);
    const index = waitingJobs.findIndex((item) => item.id === job.id);
    if (index < 0) return;
    const [dropped] = waitingJobs.splice(index, 1);
    stats.total += 1;
    stats.failed += 1;
    sendResult({
      id: dropped.id, status: 'ERROR', reason: 'local queue timeout', category: 'local_timeout',
    });
    log(`job ${shortId(dropped.id)} ${dropped.username || 'unknown'} -> ERROR (waited too long in queue)`);
    render();
  }, wait));
}

function armJobWatchdog(tabId, job) {
  clearJobWatchdog(tabId);
  const remaining = Math.max(2000, (job._receivedAt || Date.now()) + timeoutFor(job) - 800 - Date.now());
  jobWatchdogs.set(tabId, setTimeout(() => {
    jobWatchdogs.delete(tabId);
    if (!tabJobs.has(tabId)) return;
    finishJob(tabId, { status: 'ERROR', reason: 'local timeout', category: 'local_timeout' });
  }, remaining));
}

function clearJobWatchdog(tabId) {
  const timer = jobWatchdogs.get(tabId);
  if (timer) {
    clearTimeout(timer);
    jobWatchdogs.delete(tabId);
  }
}

function persistOpenTabs() {
  try {
    const entries = [...tabJobs.entries()].map(([tabId, job]) => ({
      tabId,
      windowId: tabWindows.get(tabId) || null,
      jobId: job.id,
    }));
    if (entries.length === 0) sessionStorage.removeItem(OPEN_TABS_KEY);
    else sessionStorage.setItem(OPEN_TABS_KEY, JSON.stringify(entries));
  } catch {}
}

async function recoverOpenTabs() {
  let entries = [];
  try {
    const raw = sessionStorage.getItem(OPEN_TABS_KEY);
    if (raw) entries = JSON.parse(raw);
    sessionStorage.removeItem(OPEN_TABS_KEY);
  } catch {}
  if (!Array.isArray(entries) || entries.length === 0) return;
  let closed = 0;
  for (const entry of entries) {
    if (!entry || typeof entry.tabId !== 'number') continue;
    try {
      if (typeof entry.windowId === 'number') {
        await chrome.windows.remove(entry.windowId).catch(() => chrome.tabs.remove(entry.tabId).catch(() => {}));
      } else {
        await chrome.tabs.remove(entry.tabId).catch(() => {});
      }
      closed += 1;
    } catch {}
  }
  if (closed > 0) log(`closed ${closed} stale login ${closed === 1 ? 'tab' : 'tabs'} from the previous page load`);
}

function outcomeCategory(result) {
  if (result.category) return result.category;
  if (result.status === 'SUCCESS') return 'success';
  if (result.status === 'INVALID') return 'invalid';
  if (result.status === 'BANNED') return 'banned';
  const reason = String(result.reason || '').toLowerCase();
  if (reason.includes('local timeout')) return 'local_timeout';
  if (reason.includes('queue timeout')) return 'local_timeout';
  if (reason.includes('proxy') || reason.includes('resting')) return 'proxy';
  if (reason.includes('imperva') || reason.includes('bot check') || reason.includes('blocked')) return 'blocked';
  if (reason.includes('page load error') || reason.includes('navigate tab') || reason.includes('create tab')) return 'load_error';
  if (reason.includes('unrecognized')) return 'unknown_page';
  if (result.routeFailed) return 'route_failed';
  return 'error';
}

// Chrome: point the browser's proxy setting for access.pokemon.com at the route.
// The geo-IP lookup hosts ride the same PAC while a proxied login runs, so the
// control tab can learn the exit timezone/IP without a second proxy setting.
async function applyChromeProxy(route) {
  if (route) {
    await chrome.proxy.settings.set({
      value: { mode: 'pac_script', pacScript: { data: proxies.pacScript(route, { geoLookup: true }) } },
      scope: 'regular',
    });
  } else {
    await chrome.proxy.settings.clear({ scope: 'regular' });
  }
  const { levelOfControl } = await chrome.proxy.settings.get({});
  if (levelOfControl !== 'controlled_by_this_extension' && !(route === null && levelOfControl !== 'controlled_by_other_extensions')) {
    throw new Error('another extension or a policy controls the proxy setting');
  }
  chromeRoute = route;
}

const GEO_ENDPOINTS = ['https://ipwho.is/', 'https://ipinfo.io/json'];
const GEO_CACHE_MS = 10 * 60_000;
const geoCache = new Map(); // route key -> { profile, at }

async function resolveRouteProfile(route) {
  if (!route || route.rotating || PER_TAB_PROXY) return null;
  const key = proxies.routeOf(route);
  const now = Date.now();
  const cached = geoCache.get(key);
  if (cached && now - cached.at < GEO_CACHE_MS) return cached.profile;
  for (const url of GEO_ENDPOINTS) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      const profile = proxies.parseGeoProfile(await res.text());
      if (profile) {
        geoCache.set(key, { profile, at: now });
        return profile;
      }
    } catch {}
  }
  return null;
}

function setProxyList(text) {
  // The helper sends the list again on each connect: keep the rotation if it is the same.
  if (text === proxyListText) return;
  proxyListText = text;
  proxyList = proxies.parseList(text);
  geoCache.clear();
  proxyIndex = 0;
  const own = proxyList.local || !proxyList.proxies.length ? " + the browser's own connection" : '';
  log(`proxy list from the helper: ${proxyList.proxies.length} proxies${own}`);
  for (const err of proxyList.errors) log(`proxy list from the helper: ${err}`);
  pumpJobs();
}

if (PER_TAB_PROXY) {
  proxyApi.onRequest.addListener(
    (details) => proxies.firefoxProxyInfo(tabRoutes.get(details.tabId) || null),
    { urls: ['https://access.pokemon.com/*'] },
  );
} else if (chrome.webRequest && chrome.webRequest.onAuthRequired) {
  // Chrome asks for the proxy's password here; the PAC script cannot carry it.
  chrome.webRequest.onAuthRequired.addListener((details, callback) => {
    if (details.isProxy && chromeRoute && chromeRoute.username) {
      callback({ authCredentials: { username: chromeRoute.username, password: chromeRoute.password } });
    } else {
      callback({});
    }
  }, { urls: ['https://access.pokemon.com/*', 'https://ipwho.is/*', 'https://ipinfo.io/*'] }, ['asyncBlocking']);
  // The setting stays after the tab closes; give the PTC site its own connection back.
  window.addEventListener('pagehide', () => {
    if (chromeRoute) chrome.proxy.settings.clear({ scope: 'regular' });
  });
}
let ws = null;
let replaced = false;
let connectGen = 0; // bumped on every reconnect-with-new-settings; stale sockets ignore their close
let reconnectTimer = null;
let reconnectDelay = helperUrl.BACKOFF_MIN_MS;
const failedTransports = new Set();
let helperHealth = 'unknown'; // unknown, up, down
let healthProbeSeq = 0;

const REQUIRED_ORIGINS = (chrome.runtime.getManifest && chrome.runtime.getManifest().host_permissions) || [];

const IS_WINDOWS = /\bWindows\b|\bWin64\b|\bWin32\b/.test(navigator.userAgent);
const RUN_COMMAND = IS_WINDOWS
  ? `.\\poliswag-passport.exe ${IS_FIREFOX_FAMILY ? 'firefox' : 'chrome'}`
  : `./poliswag-passport ${IS_FIREFOX_FAMILY ? 'firefox' : 'chrome'}`;

function transportName(url) {
  return url.startsWith('wss:') ? 'wss' : 'ws';
}

function setConnectionWarning({ title, text, hint = '', command = RUN_COMMAND }) {
  serverWarningTitleEl.textContent = title;
  serverWarningTextEl.textContent = text;
  serverWarningHintEl.textContent = hint;
  serverWarningHintEl.hidden = hint === '';
  startCommandEl.textContent = command;
  startCommandEl.hidden = command === '';
}

function renderConnectionWarning() {
  if (replaced) {
    setConnectionWarning({
      title: 'Connection replaced',
      text: "This control tab's connection was replaced — reload to reconnect.",
      hint: 'If you duplicated this tab, close the duplicate instead: duplicates share the same worker ID.',
      command: '',
    });
    return;
  }

  if (!helper.ok) {
    setConnectionWarning({
      title: 'Helper URL invalid',
      text: `The saved Helper URL is invalid: ${helper.reason}.`,
      hint: 'Fix it in the Helper settings below, or clear it to use the local helper.',
      command: '',
    });
    return;
  }

  if (!helper.local) {
    const firefoxHint = needsFirefoxWssWarning(helper) ? ` ${FIREFOX_WSS_WARNING}` : '';
    if (helperHealth === 'up') {
      setConnectionWarning({
        title: 'WebSocket refused',
        text: 'The remote helper is reachable, but the control tab could not connect to it.',
        hint: `Check that the worker token is right (the helper refuses a wrong or missing token).${firefoxHint}`,
        command: helper.wsUrl,
      });
      return;
    }
    setConnectionWarning({
      title: helperHealth === 'down' ? 'Helper not reachable' : 'Helper disconnected',
      text: 'Could not connect to the remote helper at this URL.',
      hint: `Check that the helper container is running and the worker token is right.${firefoxHint}`,
      command: helper.wsUrl,
    });
    return;
  }

  const wssFailed = failedTransports.has('wss');
  const wsFailed = failedTransports.has('ws');

  if (helperHealth === 'down') {
    setConnectionWarning({
      title: 'Helper not reachable',
      text: 'Run PoliswagPTCAuth before using Dragonite.',
    });
    return;
  }

  if (IS_FIREFOX_FAMILY && wssFailed && wsFailed) {
    setConnectionWarning({
      title: helperHealth === 'up' ? 'Certificate setup needed' : 'Server or certificate needed',
      text: helperHealth === 'up'
        ? 'The helper is running, but Firefox/Zen could not open a WebSocket. Restart it in Firefox mode.'
        : 'Run PoliswagPTCAuth in Firefox mode. If it is already running, stop it and start it again with this command.',
      hint: 'Firefox/Zen may need a trusted local certificate for secure WebSocket connections.',
      command: RUN_COMMAND,
    });
    return;
  }

  if (IS_FIREFOX_FAMILY && wssFailed) {
    setConnectionWarning({
      title: 'Checking fallback connection',
      text: 'Secure WebSocket did not connect. The control tab is trying the plain local connection next.',
      hint: `If this keeps retrying while the helper is running, restart it with: ${RUN_COMMAND}`,
    });
    return;
  }

  setConnectionWarning({
    title: helperHealth === 'up' ? 'WebSocket disconnected' : 'Server disconnected',
    text: helperHealth === 'up'
      ? 'The helper health check works, but the control tab is not connected. Reload this tab or restart PoliswagPTCAuth.'
      : 'Run PoliswagPTCAuth before using Dragonite.',
  });
}

function setStatus(connected) {
  statusEl.className = connected ? 'pill ok' : 'pill bad';
  statusEl.lastElementChild.textContent = connected ? 'connected' : (replaced ? 'replaced' : 'disconnected');
  serverWarningEl.hidden = connected;
  if (connected) helperHealth = 'up';
  if (!connected) renderConnectionWarning();
}

async function checkHelperHealth() {
  const seq = ++healthProbeSeq;
  const controller = new AbortController();
  if (!helper.ok) return;
  const timer = setTimeout(() => controller.abort(), helper.local ? 1200 : 3000);
  try {
    const res = await fetch(healthUrl(), {
      cache: 'no-store',
      signal: controller.signal,
    });
    let body = null;
    try { body = await res.json(); } catch {}
    if (seq !== healthProbeSeq) return;
    helperHealth = res.ok && body && body.status === 'OK' ? 'up' : 'down';
  } catch {
    if (seq !== healthProbeSeq) return;
    helperHealth = 'down';
  } finally {
    clearTimeout(timer);
  }
  if (!serverWarningEl.hidden) renderConnectionWarning();
}

function sendResult(msg) {
  const body = {
    type: 'result',
    id: msg.id,
    status: msg.status,
    login_code: msg.login_code,
  };
  if (msg.reason) body.reason = String(msg.reason).slice(0, 240);
  if (msg.category) body.category = msg.category;
  if (msg.route_failed === true) body.route_failed = true;
  const payload = JSON.stringify(body);
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(payload);
      return;
    } catch {}
  }
  pendingResults.push(payload);
}

function flushPendingResults() {
  while (pendingResults.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
    const payload = pendingResults[0];
    try {
      ws.send(payload);
      pendingResults.shift();
    } catch {
      break;
    }
  }
}

function validateJobUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return { ok: false, reason: 'missing job URL' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'malformed job URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: `disallowed URL protocol: ${parsed.protocol}` };
  }
  if (parsed.hostname !== 'access.pokemon.com') {
    return { ok: false, reason: `disallowed URL host: ${parsed.hostname}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'disallowed URL userinfo' };
  }
  return { ok: true };
}

function scheduleReconnect(gen) {
  clearTimeout(reconnectTimer);
  const delay = reconnectDelay;
  reconnectDelay = helperUrl.nextBackoff(reconnectDelay);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (gen === connectGen) connect();
  }, delay);
  return delay;
}

function connect() {
  if (replaced || !helper.ok) return;
  const gen = connectGen;
  const urls = wsUrls();
  const url = urls[wsUrlIdx % urls.length]; // display/log form: never includes the token
  let sock;
  try {
    const sockUrl = helperUrl.withWorkerParams(url, WORKER_ID, settings.workerToken) + '&client=extension';
    sock = new WebSocket(sockUrl);
  } catch {
    // Do not log the exception: its message can contain the full URL (and token).
    failedTransports.add(transportName(url));
    setStatus(false);
    const delay = scheduleReconnect(gen);
    log(`could not open WebSocket to ${url}, retrying in ${Math.round(delay / 1000)}s`);
    return;
  }
  ws = sock;
  sock.onopen = () => {
    if (gen !== connectGen) return;
    reconnectDelay = helperUrl.BACKOFF_MIN_MS;
    failedTransports.clear();
    helperHealth = 'up';
    setStatus(true);
    log(`connected to PoliswagPTCAuth (${url})`);
    sendCapabilities();
    flushPendingResults();
  };
  sock.onclose = (ev) => {
    if (gen !== connectGen) return; // superseded by a settings change
    if (ev && ev.code === 4001) {
      replaced = true;
      setStatus(false);
      log("this control tab's connection was replaced — reload to reconnect");
      return;
    }
    failedTransports.add(transportName(url));
    setStatus(false);
    checkHelperHealth();
    wsUrlIdx += 1; // local mode: alternate transport so whichever the browser allows wins
    const next = urls[wsUrlIdx % urls.length];
    const delay = scheduleReconnect(gen);
    log(`disconnected, retrying (${next}) in ${Math.round(delay / 1000)}s`);
  };
  sock.onerror = () => { try { sock.close(); } catch {} };
  sock.onmessage = (ev) => {
    if (gen !== connectGen) return; // a socket we already replaced: ignore its jobs
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'job') {
      msg._receivedAt = Date.now();
      armQueueTimer(msg);
      waitingJobs.push(msg);
      pumpJobs();
    } else if (msg.type === 'proxies') setProxyList(msg.proxies);
    else if (msg.type === 'cancel') cancelJob(msg.id, msg.status || 'CANCELLED');
    else if (msg.type === 'info') showUpdateNotice(msg.latest_version);
  };
}

function sendCapabilities() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify({
      type: 'capabilities',
      client: 'extension',
      engine: IS_FIREFOX_FAMILY ? 'firefox' : 'chromium',
      trusted_input: !!(settings.trustedInput && CAN_TRUST_INPUT),
      manual_login: !!settings.manualLogin,
    }));
  } catch {}
}

async function startJob(job) {
  const startedAt = Date.now();
  clearQueueTimer(job.id);
  const check = validateJobUrl(job.url);
  if (!check.ok) {
    stats.total += 1;
    stats.failed += 1;
    sendResult({ id: job.id, status: 'ERROR', reason: check.reason, category: 'bad_url' });
    log(`job ${shortId(job.id)} ${job.username || 'unknown'} -> ERROR (${check.reason})`);
    render();
    return;
  }
  const choice = pickRoute();
  if (choice.allResting) {
    stats.total += 1;
    stats.failed += 1;
    sendResult({ id: job.id, status: 'ERROR', reason: 'every proxy is resting after a failure', category: 'proxy' });
    log(`job ${shortId(job.id)} ${job.username} -> ERROR (every proxy is resting after a failure)`);
    render();
    return;
  }
  let route = choice.route;

  const active = !IS_FIREFOX_FAMILY;
  log(`job ${shortId(job.id)} for ${job.username} — opening a fresh ${active ? 'foreground' : 'background'} profile`
    + (settings.manualLogin ? ' — manual login: type the credentials in the window' : ''));
  // The URL comes from Dragonite through the helper. It holds only single-use OAuth
  // parameters, no credentials.
  log(`job ${shortId(job.id)} — url: ${job.url}`);
  let tab;
  startingJobs.add(job.id);
  try {
    tab = await openLoginTab(active);
    if (!tab) throw new Error('could not open a private window and no fallback tab');
  } catch (err) {
    startingJobs.delete(job.id);
    cancelledBeforeStart.delete(job.id);
    const reason = `could not create tab: ${err && err.message ? err.message : err}`;
    stats.total += 1;
    stats.failed += 1;
    sendResult({ id: job.id, status: 'ERROR', reason, category: 'load_error' });
    log(`job ${shortId(job.id)} ${job.username} -> ERROR (${reason})`);
    render();
    return;
  }

  if (cancelledBeforeStart.delete(job.id)) {
    // The helper cancelled the job while the tab was being created.
    startingJobs.delete(job.id);
    stats.total += 1;
    stats.failed += 1;
    log(`job ${shortId(job.id)} ${job.username} -> cancelled before start, closing tab`);
    render();
    closeLoginTab(tab.id).finally(pumpJobs);
    return;
  }
  startingJobs.delete(job.id);
  tabJobs.set(tab.id, { ...job, startedAt, route, incognito: tab.incognito === true });
  persistOpenTabs();
  armJobWatchdog(tab.id, job);
  stats.total += 1;
  render();

  if (usingProxies()) {
    try {
      if (PER_TAB_PROXY) tabRoutes.set(tab.id, route);
      else await applyChromeProxy(route);
      log(`job ${shortId(job.id)} ${job.username} — through ${proxies.label(route)}`);
    } catch (err) {
      // Never fall back to the own connection without saying so: fail the login.
      finishJob(tab.id, { status: 'ERROR', reason: `could not set the proxy: ${err && err.message ? err.message : err}` });
      return;
    }
  }

  if (usingProxies() && route) {
    if (route.rotating) {
      log(`job ${shortId(job.id)} — rotating proxy: exit lookup skipped; WebRTC stays relay-only`);
    } else {
      try {
        const profile = await resolveRouteProfile(route);
        if (profile) {
          log(`job ${shortId(job.id)} — proxy exit ${profile.ip} (${profile.timezone})`);
          if (!route.timezone) {
            route = { ...route, timezone: profile.timezone };
            const activeJob = tabJobs.get(tab.id);
            if (activeJob) activeJob.route = route;
          }
        } else {
          log(`job ${shortId(job.id)} — proxy exit lookup failed${route.timezone ? `; using timezone ${route.timezone}` : ''}`);
        }
      } catch (err) {
        log(`job ${shortId(job.id)} — proxy exit lookup failed: ${err && err.message ? err.message : err}`);
      }
    }
  }

  if (usingProxies() && route) await enableWebRtcGuard();

  let restoredStorage = null;
  try {
    restoredStorage = await restoreRouteCookies(tab, route);
  } catch (err) {
    log(`job ${shortId(job.id)} — could not restore bot-check cookies: ${err && err.message ? err.message : err}`);
  }

  try {
    await applyRouteEmulation(tab.id, route, job.id, restoredStorage);
  } catch (err) {
    log(`job ${shortId(job.id)} — could not apply timezone/locale hints or saved storage: ${err && err.message ? err.message : err}`);
  }

  try {
    await chrome.tabs.update(tab.id, { url: job.url });
  } catch (err) {
    const reason = `could not navigate tab: ${err && err.message ? err.message : err}`;
    finishJob(tab.id, { status: 'ERROR', reason });
  }
}

async function focusTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
  } catch (err) {
    log(`could not focus challenge tab: ${err && err.message ? err.message : err}`);
  }
}

function clearChallengeNotification(jobId) {
  const id = `challenge-${jobId}`;
  notificationTabs.delete(id);
  try {
    const result = chrome.notifications.clear(id);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {}
}

// Tells the page an hCaptcha frame appeared inside Imperva's iframe, so its stuck
// timer stops. Sent a few times because the content script may still be loading.
function noteChallengeOnPage(tabId) {
  const send = () => {
    if (!tabJobs.has(tabId)) return;
    try {
      chrome.tabs.sendMessage(tabId, { type: 'note-challenge' }, () => void chrome.runtime.lastError);
    } catch {}
  };
  send();
  setTimeout(send, 800);
  setTimeout(send, 2500);
}

function reportChallenge(tabId, source) {
  const job = tabJobs.get(tabId);
  if (!job || challengedJobs.has(job.id)) return;
  job.challenged = true;
  challengedJobs.add(job.id);
  stats.challenges += 1;
  log(`job ${shortId(job.id)} ${job.username} — ${source || 'challenge'} after ${elapsed(job.startedAt)}, focusing tab`);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'challenge', id: job.id }));
  }
  render();
  focusTab(tabId);
  const notificationId = `challenge-${job.id}`;
  notificationTabs.set(notificationId, tabId);
  chrome.notifications.create(notificationId, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
    title: 'PTC challenge needs attention',
    message: `Focused the captcha tab for ${job.username}.`,
  }, () => void chrome.runtime.lastError);
}

if (chrome.notifications && chrome.notifications.onClicked) {
  chrome.notifications.onClicked.addListener((notificationId) => {
    const tabId = notificationTabs.get(notificationId);
    if (tabId != null) focusTab(tabId);
    clearChallengeNotificationByKey(notificationId);
  });
}

function clearChallengeNotificationByKey(notificationId) {
  notificationTabs.delete(notificationId);
  try {
    const result = chrome.notifications.clear(notificationId);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {}
}

function finishJob(tabId, result, { closeTab = true } = {}) {
  const job = tabJobs.get(tabId);
  if (!job) return;
  clearImpervaReload(job);
  tabJobs.delete(tabId);
  tabRoutes.delete(tabId);
  challengedJobs.delete(job.id);
  clearJobWatchdog(tabId);
  persistOpenTabs();
  clearChallengeNotification(job.id);
  noteRouteOutcome(job, result);
  evaluateFingerprint(job);
  if (result.status === 'SUCCESS') stats.success += 1;
  else stats.failed += 1;
  sendResult({
    id: job.id,
    status: result.status,
    login_code: result.login_code,
    reason: result.reason,
    category: outcomeCategory(result),
    route_failed: result.routeFailed === true,
  });
  // Annotate non-success outcomes with the reason or the last page state seen, so the
  // log explains *why* a job ended (the server only sees the final status).
  const why = result.reason
    ? ` (${result.reason})`
    : (result.status !== 'SUCCESS' && job.lastState ? ` (last page: ${job.lastState})` : '');
  log(`job ${shortId(job.id)} ${job.username} -> ${result.status} in ${elapsed(job.startedAt)}${why}`);
  render();
  const proceed = () => {
    if (closeTab) {
      // Start the next login only when this one's window is fully closed.
      closeLoginTab(tabId).finally(pumpJobs);
    } else {
      tabWindows.delete(tabId);
      pumpJobs();
    }
  };
  finishingJobs += 1;
  const finalize = async () => {
    try {
      if (settings.reuseImpervaCookies) {
        await saveRouteCookies(tabId, job.incognito === true, job.route, result.status === 'SUCCESS', job._impervaStorage);
      }
    } catch {}
    await disableWebRtcGuard();
  };
  finalize().finally(() => {
    finishingJobs -= 1;
    proceed();
  });
}

// Server gave up on a job (e.g. it timed out and already answered Dragonite). Close the
// lingering job tab. We do NOT send a result back — the server already settled it; the
// tabJobs delete also stops onRemoved from re-reporting an ERROR.
function cancelJob(id, status) {
  clearQueueTimer(id);
  const waiting = waitingJobs.findIndex((job) => job.id === id);
  if (waiting >= 0) {
    const [job] = waitingJobs.splice(waiting, 1);
    log(`job ${shortId(id)} ${job.username} -> ${status} (server cancelled while it waited)`);
    return;
  }
  if (startingJobs.has(id)) {
    cancelledBeforeStart.add(id); // startJob closes the tab once it exists
    return;
  }
  for (const [tabId, job] of tabJobs) {
    if (job.id !== id) continue;
    clearImpervaReload(job);
    tabJobs.delete(tabId);
    tabRoutes.delete(tabId);
    challengedJobs.delete(id);
    clearJobWatchdog(tabId);
    persistOpenTabs();
    clearChallengeNotification(job.id);
    stats.failed += 1;
    const last = job.lastState ? ` (last page: ${job.lastState})` : '';
    log(`job ${shortId(id)} ${job.username} -> ${status} in ${elapsed(job.startedAt)} (server cancelled, closing tab)${last}`);
    render();
    closeLoginTab(tabId).finally(pumpJobs);
    return;
  }
}

// Capture the OAuth login code straight from the navigation URL. After a successful
// login PTC redirects the job tab to the redirect_uri (…?code=<authcode>) or to a
// pokemongo://state=…,code=<authcode> deep link. content.js only runs on
// access.pokemon.com, so it never sees that final URL — we watch navigations here to
// grab the code on any host/scheme. `[?#&,]code=` matches both forms and won't match
// the request's own `code_challenge=`.
function captureCodeFromUrl(details) {
  if (details.frameId !== 0) return; // top frame only
  const job = tabJobs.get(details.tabId);
  if (!job) return;
  const isDeepLink = /^pokemongo:\/\//i.test(details.url);
  if (!isDeepLink) {
    let parsed;
    try { parsed = new URL(details.url); } catch { return; }
    if (parsed.hostname === 'access.pokemon.com') return;
  }
  const m = details.url.match(/[?#&,]code=([^&,#'"\s]+)/);
  if (!m) return;
  let code = m[1];
  try { code = decodeURIComponent(code); } catch {}
  log(`job ${shortId(job.id)} — captured login code from redirect`);
  finishJob(details.tabId, { status: 'SUCCESS', login_code: code });
}
chrome.webNavigation.onBeforeNavigate.addListener(captureCodeFromUrl);
chrome.webNavigation.onCommitted.addListener(captureCodeFromUrl);

// A page that does not load (dead proxy, refused proxy password, no connection) shows
// the browser's own error page, and no content script runs there. Fail the job at
// once: without this it waited for the helper's time limit.
chrome.webNavigation.onErrorOccurred.addListener((details) => {
  if (details.frameId !== 0 || !tabJobs.has(details.tabId)) return;
  captureCodeFromUrl(details); // the redirect that carries the code may itself not load
  if (!tabJobs.has(details.tabId) || !pageLogic.isLoadFailure(details.error, details.url)) return;
  finishJob(details.tabId, { status: 'ERROR', reason: `page load error (${details.error})`, routeFailed: true });
});

// hCaptcha renders inside Imperva's cross-origin iframe, so the top document cannot
// reliably see it. Watch the frame request directly and hand the job to a person.
if (chrome.webRequest && chrome.webRequest.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener((details) => {
    if (!tabJobs.has(details.tabId)) return;
    if (!pageLogic.isHCaptchaRequest(details.url)) return;
    const job = tabJobs.get(details.tabId);
    if (!job) return;
    if (!challengedJobs.has(job.id)) {
      log(`job ${shortId(job.id)} — hCaptcha frame requested`);
    }
    noteChallengeOnPage(details.tabId);
    reportChallenge(details.tabId, 'hCaptcha frame');
  }, { urls: ['https://*.hcaptcha.com/*', 'https://hcaptcha.com/*'] });
}

// The request headers the page really sends. CDP hides Cookie and often Referer, so
// this is the only trustworthy place to see Origin/Referer/Sec-Fetch on the submit.
// Firefox rejects 'extraHeaders' and the listener would throw; Chrome needs it to show
// Origin, Referer and Cookie.
const EXTRA_HEADERS = IS_FIREFOX_FAMILY ? [] : ['extraHeaders'];
const WANTED_HEADERS = new Set([
  'origin', 'referer', 'content-type', 'sec-fetch-site', 'sec-fetch-mode',
  'sec-fetch-dest', 'accept', 'accept-language', 'user-agent', 'upgrade-insecure-requests',
]);
const WANTED_MAIN_HEADERS = new Set([
  'user-agent', 'accept', 'accept-language', 'sec-ch-ua', 'sec-ch-ua-mobile',
  'sec-ch-ua-platform', 'sec-ch-ua-platform-version', 'sec-ch-ua-full-version-list',
  'sec-ch-ua-model', 'sec-ch-ua-arch', 'sec-ch-ua-bitness', 'sec-ch-ua-wow64',
  'sec-ch-ua-form-factors', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest',
  'sec-fetch-user', 'upgrade-insecure-requests',
]);
if (chrome.webRequest && chrome.webRequest.onBeforeSendHeaders) {
  chrome.webRequest.onBeforeSendHeaders.addListener((details) => {
    if (details.requestHeaders && details.type === 'main_frame' && tabJobs.has(details.tabId) && !details.url.startsWith('about:')) {
      const job = tabJobs.get(details.tabId);
      if (job && !job._mainHeadersLogged) {
        job._mainHeadersLogged = true;
        const picked = {};
        for (const h of details.requestHeaders || []) {
          const name = (h.name || '').toLowerCase();
          if (WANTED_MAIN_HEADERS.has(name)) picked[name] = h.value;
        }
        job._headers = picked;
        log(`job ${shortId(job.id)} — main frame headers: ${JSON.stringify(picked)}`);
        evaluateFingerprint(job);
      }
    }
    if (details.method !== 'POST' || !tabJobs.has(details.tabId)) return;
    let path = details.url;
    try { path = new URL(details.url).pathname; } catch {}
    if (path !== '/login') return; // ignore the Imperva challenge POSTs
    const picked = {};
    let cookieHeader = '';
    for (const h of details.requestHeaders || []) {
      const name = (h.name || '').toLowerCase();
      // The cookie header is read for the token comparison but never logged: it
      // carries the session.
      if (name === 'cookie') { cookieHeader = h.value || ''; continue; }
      if (WANTED_HEADERS.has(name)) picked[name] = h.value;
    }
    const job = tabJobs.get(details.tabId);
    log(`job ${job ? shortId(job.id) : '?'} — POST ${path} headers: ${JSON.stringify(picked)}`);
    // Does the token in the form we filled match the _csrf cookie the browser sends?
    diag.hash8(diag.cookieValue(cookieHeader, '_csrf')).then((cookieHash) => {
      const fieldHash = formTokens.get(details.tabId) || '';
      if (!cookieHash && !fieldHash) return;
      const verdict = fieldHash && cookieHash
        ? (fieldHash === cookieHash ? 'identical' : 'different (masked CSRF schemes differ by design)')
        : 'incomplete';
      log(`job ${job ? shortId(job.id) : '?'} — csrf fieldHash=${fieldHash || '-'} cookieHash=${cookieHash || '-'}: ${verdict}`);
    });
  }, { urls: ['https://access.pokemon.com/*'] }, ['requestHeaders', ...EXTRA_HEADERS]);
}

// Asks the block page for its text. A navigation that is already cancelled never
// answers, so the caller always gets a promise that settles.
function readBlockPage(tabId) {
  return new Promise((resolve) => {
    const deadline = Date.now() + 2500;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const attempt = () => {
      if (settled) return;
      // A 403 challenge document may still be parsing, so keep asking until the
      // content script is there or the deadline passes.
      try {
        chrome.tabs.sendMessage(tabId, { type: 'block-page-text' }, (resp) => {
          void chrome.runtime.lastError;
          const text = resp && typeof resp.text === 'string' ? resp.text.trim() : '';
          const html = resp && typeof resp.html === 'string' ? resp.html.trim() : '';
          if (text || html) { finish(text || ('html: ' + html)); return; }
          if (Date.now() > deadline) { finish(''); return; }
          setTimeout(attempt, 250);
        });
      } catch {
        if (Date.now() > deadline) finish('');
        else setTimeout(attempt, 250);
      }
    };
    setTimeout(attempt, 300);
  });
}

function clearImpervaReload(job) {
  if (job && job._impervaReloadTimer) {
    clearTimeout(job._impervaReloadTimer);
    job._impervaReloadTimer = null;
  }
  if (job) job._impervaReloadAction = null;
}

// Error 15 can be Imperva's JS-check interstitial. Reload once after the challenge
// script has had a chance to run; if the reloaded page is still Error 15, fail.
function scheduleImpervaReload(tabId, job) {
  if (!job || job._impervaStage === 1 || job._impervaStage === 2) return false;
  job._impervaStage = 1;
  const doReload = () => {
    clearImpervaReload(job);
    if (!tabJobs.has(tabId) || tabJobs.get(tabId) !== job) return;
    job._impervaStage = 2;
    log(`job ${shortId(job.id)} — reloading after Imperva JS check`);
    try {
      chrome.tabs.reload(tabId, {}, () => void chrome.runtime.lastError);
    } catch {}
  };
  job._impervaReloadAction = doReload;
  job._impervaReloadTimer = setTimeout(doReload, 3000);
  log(`job ${shortId(job.id)} — Error 15 page; waiting for Imperva JS check before reload`);
  return true;
}

if (chrome.webRequest && chrome.webRequest.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener((details) => {
    if (!tabJobs.has(details.tabId)) return;
    const job = tabJobs.get(details.tabId);
    if (!job || job._impervaStage !== 1 || !job._impervaReloadAction) return;
    if (/[?&]d=access\.pokemon\.com(?:&|$)/i.test(details.url) || /_incapsula_resource/i.test(details.url)) {
      if (job._impervaReloadTimer) clearTimeout(job._impervaReloadTimer);
      job._impervaReloadTimer = setTimeout(job._impervaReloadAction, 800);
    }
  }, { urls: ['https://access.pokemon.com/*'] });
}

// A main-frame HTTP 403/429/503 from the login site is the bot check's hard block
// page: nobody can solve it, so fail the job at once instead of waiting out the
// server timeout.
if (chrome.webRequest && chrome.webRequest.onCompleted) {
  chrome.webRequest.onCompleted.addListener((details) => {
    if (details.frameId !== 0 || !tabJobs.has(details.tabId)) return;
    if (details.statusCode === 403 || details.statusCode === 429 || details.statusCode === 503) {
      const blockedTab = details.tabId;
      const code = details.statusCode;
      // The refusal's own headers say who wrote it: an edge block carries x-iinfo
      // with B15 and no charset, an origin 403 usually does not.
      const picked = {};
      for (const h of details.responseHeaders || []) {
        const name = (h.name || '').toLowerCase();
        if (['content-type', 'content-length', 'x-cdn', 'x-iinfo', 'server'].includes(name)) picked[name] = h.value;
      }
      const blockedJob = tabJobs.get(blockedTab);
      log(`job ${blockedJob ? shortId(blockedJob.id) : '?'} — HTTP ${code} headers: ${JSON.stringify(picked)}`);
      // Read the page before closing it. The body names whoever refused the login —
      // the WAF or the app — and the tab only lives a moment longer.
      readBlockPage(blockedTab).then((text) => {
        const job = tabJobs.get(blockedTab);
        log(`job ${job ? shortId(job.id) : '?'} — block page: ${text || '(empty)'}`);
        // Tell the two refusals apart: Imperva refusing this IP at the edge (Error 15
        // or the challenge document, no login involved) versus the origin refusing
        // the submitted login.
        const imperva = pageLogic.parseImpervaError
          ? pageLogic.parseImpervaError(text || '', details.url)
          : null;
        if (imperva) {
          log(`job ${job ? shortId(job.id) : '?'} — Imperva error ${imperva.code} (${imperva.reason}, ${imperva.category})`);
        }
        if (imperva && imperva.code === '15' && job) {
          if (job._impervaStage === 1) return;
          if (job._impervaStage !== 2 && scheduleImpervaReload(blockedTab, job)) return;
        }
        const edgeError15 = imperva
          ? imperva.code === '15'
          : /error 15|blocked by our security service/i.test(text || '');
        const edgeChallenge = /main-iframe|_incapsula_resource|content="noindex, nofollow"/i.test(text || '');
        const reason = imperva
          ? `blocked by Imperva (Error ${imperva.code}: ${imperva.reason}): this IP is refused before the login`
          : edgeError15
            ? 'blocked by Imperva (Error 15): this IP is refused before the login'
            : edgeChallenge
              ? 'blocked by Imperva (challenge page): this IP is refused before the login'
              : `blocked by the bot check (HTTP ${code})`;
        finishJob(blockedTab, { status: 'ERROR', reason, routeFailed: true });
      });
    }
  }, { urls: ['https://access.pokemon.com/*'] }, ['responseHeaders', ...EXTRA_HEADERS]);
}

// Messages from the content script running in the job tab.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  // Asked once per page, before the first tap: is trusted input available here?
  if (msg.type === 'job-mode') {
    sendResponse({ manual: !!settings.manualLogin });
    return false;
  }
  if (msg.type === 'native-status') {
    if (settings.trustedInput && !CAN_TRUST_INPUT) {
      sendResponse({ ok: false, warning: 'trusted input needs Chrome; using page events' });
    } else {
      sendResponse({ ok: !!(settings.trustedInput && CAN_TRUST_INPUT) });
    }
    return false;
  }
  if (msg.type === 'input-fallback' && tabId && tabJobs.has(tabId) && !inputFallbackWarned.has(tabId)) {
    inputFallbackWarned.add(tabId);
    log(`job ${shortId(tabJobs.get(tabId).id)} — ${msg.reason || 'trusted input unavailable; using page events (isTrusted=false)'}`);
    return false;
  }
  // Not our tab: stay silent. A second control tab answering "no job" first would
  // stop the tab that owns the job from ever sending the credentials.
  if (!tabId || !tabJobs.has(tabId)) return;
  const job = tabJobs.get(tabId);

  if (msg.type === 'imperva-js-check') {
    if (job._impervaStage === 2) {
      sendResponse({ retry: false });
      return true;
    }
    if (job._impervaStage === 1) {
      sendResponse({ retry: true });
      return true;
    }
    scheduleImpervaReload(tabId, job);
    sendResponse({ retry: true });
    return true;
  }

  if (msg.type === 'form-shape') {
    formTokens.set(tabId, msg.csrf || '');
    // The hashes and lengths are evidence, not a verdict: masked CSRF schemes store a
    // different token in the form than in the cookie, and some UIs encrypt the
    // challenge field, so "different" is not automatically a bug.
    const challenge = msg.challengeMatchesUrl === true ? 'eq' : msg.challengeMatchesUrl === false ? 'ne' : '?';
    log(`job ${shortId(job.id)} — form: ${msg.method || '?'} ${msg.action || '(same url)'} fields=${(msg.fields || []).join(',')}`
      + ` csrfHash=${msg.csrf || '-'} csrfLen=${msg.csrfLen || 0} challenge=${challenge} (${msg.challengeLen || 0}/${msg.urlChallengeLen || 0})`);
    return false;
  }
  if (msg.type === 'native') {
    handleNativeInput(tabId, msg).then(sendResponse);
    return true;
  }
  if (msg.type === 'fingerprint') {
    if (!job._fingerprint && msg.snapshot) {
      job._fingerprint = msg.snapshot;
      evaluateFingerprint(job);
    }
    return false;
  }
  if (msg.type === 'storage-state') {
    const picked = impervaCookies.pickStorage(msg.storage);
    if (Object.keys(picked).length > 0) job._impervaStorage = picked;
    return false;
  }
  if (msg.type === 'need-credentials') {
    sendResponse({ job: true, username: job.username, password: job.password });
    return true;
  }
  if (msg.type === 'state') {
    job.lastState = msg.state;
    // 'success' is covered by finishJob; 'challenge' has its own richer line below.
    if (msg.state !== 'success' && msg.state !== 'challenge') {
      log(`job ${shortId(job.id)} ${job.username} — page: ${msg.state}`);
    }
    return;
  }
  if (msg.type === 'challenge') {
    reportChallenge(tabId, 'challenge');
    return;
  }
  if (msg.type === 'result') {
    if (msg.diagnostics) log(`job ${shortId(job.id)} — page summary: ${msg.diagnostics}`);
    finishJob(tabId, {
      status: msg.status, login_code: msg.login_code, reason: msg.reason, category: msg.category,
      routeFailed: msg.route_failed === true,
    });
    return;
  }
});

// If a job tab is closed (manually or by a crash), report ERROR so the server doesn't
// hang to timeout. finishJob logs it with the reason and duration; closeTab:false because
// the tab is already gone.
chrome.tabs.onRemoved.addListener((tabId) => {
  clearJobWatchdog(tabId);
  if (tabJobs.has(tabId)) {
    finishJob(tabId, { status: 'ERROR', reason: 'job tab closed' }, { closeTab: false });
  }
});

async function checkHostPermissions() {
  if (!chrome.permissions || !chrome.permissions.contains || REQUIRED_ORIGINS.length === 0) {
    return;
  }
  try {
    const granted = await chrome.permissions.contains({ origins: REQUIRED_ORIGINS });
    permissionsWarningEl.hidden = !!granted;
    if (!granted) {
      log('missing host permissions — click "Grant permissions" to allow site access');
    }
  } catch (err) {
    log(`could not check host permissions: ${err && err.message ? err.message : err}`);
  }
}

if (grantPermissionsBtn) {
  grantPermissionsBtn.addEventListener('click', async () => {
    if (!chrome.permissions || !chrome.permissions.request) return;
    try {
      const granted = await chrome.permissions.request({ origins: REQUIRED_ORIGINS });
      permissionsWarningEl.hidden = !!granted;
      log(granted ? 'host permissions granted' : 'host permissions request was denied');
    } catch (err) {
      log(`could not request host permissions: ${err && err.message ? err.message : err}`);
    }
  });
}

document.getElementById('clearLog').addEventListener('click', () => {
  logLines = [];
  renderLog();
});

function renderHelperSettingsWarning(h) {
  const text = !h.ok ? `Invalid Helper URL: ${h.reason}.` : (needsFirefoxWssWarning(h) ? FIREFOX_WSS_WARNING : '');
  helperSettingsWarningEl.textContent = text;
  helperSettingsWarningEl.hidden = text === '';
}

function describeHelper() {
  return helper.local ? 'local helper (127.0.0.1)' : `remote helper ${helper.wsUrl}`;
}

// Close the current socket without triggering its reconnect, and connect with the
// current settings right away.
function reconnectNow() {
  connectGen += 1;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectDelay = helperUrl.BACKOFF_MIN_MS;
  replaced = false;
  wsUrlIdx = 0;
  failedTransports.clear();
  helperHealth = 'unknown';
  healthProbeSeq += 1; // drop any in-flight probe for the old URL
  // Held results belong to the old helper; never send them (login codes) to a new one.
  pendingResults.length = 0;
  if (ws) {
    const old = ws;
    ws = null;
    try { old.close(); } catch {}
  }
  setStatus(false);
  checkHelperHealth();
  connect();
}

function applySettings(stored) {
  settings.helperUrl = typeof stored.helperUrl === 'string' ? stored.helperUrl : '';
  settings.workerToken = typeof stored.workerToken === 'string' ? stored.workerToken : '';
  settings.trustedInput = stored.trustedInput !== false && CAN_TRUST_INPUT;
  if (trustedInputEl) {
    trustedInputEl.checked = settings.trustedInput;
    trustedInputEl.disabled = !CAN_TRUST_INPUT;
  }
  settings.manualLogin = stored.manualLogin === true;
  if (manualLoginEl) manualLoginEl.checked = settings.manualLogin;
  settings.reuseImpervaCookies = stored.reuseImpervaCookies !== false;
  if (reuseImpervaCookiesEl) reuseImpervaCookiesEl.checked = settings.reuseImpervaCookies;
  helper = helperUrl.normalizeHelperUrl(settings.helperUrl);
  helperUrlInputEl.value = settings.helperUrl;
  workerTokenInputEl.value = settings.workerToken;
  renderHelperSettingsWarning(helper);
}

helperUrlInputEl.addEventListener('input', () => {
  helperSettingsMsgEl.textContent = '';
  renderHelperSettingsWarning(helperUrl.normalizeHelperUrl(helperUrlInputEl.value));
});

helperFormEl.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const next = {
    helperUrl: helperUrlInputEl.value.trim(),
    workerToken: workerTokenInputEl.value.trim(),
  };
  const normalized = helperUrl.normalizeHelperUrl(next.helperUrl);
  renderHelperSettingsWarning(normalized);
  if (!normalized.ok) {
    helperSettingsMsgEl.textContent = 'Not saved.';
    return;
  }
  try {
    await chrome.storage.local.set(next);
  } catch (err) {
    helperSettingsMsgEl.textContent = 'Could not save settings.';
    log(`could not save helper settings: ${err && err.message ? err.message : err}`);
    return;
  }
  applySettings(next);
  helperSettingsMsgEl.textContent = 'Saved.';
  log(`helper settings saved: ${describeHelper()}${settings.workerToken ? ', token set' : ', no token'} — reconnecting`);
  reconnectNow();
});

if (manualLoginEl) {
  manualLoginEl.addEventListener('change', async () => {
    settings.manualLogin = manualLoginEl.checked;
    try {
      await chrome.storage.local.set({ manualLogin: settings.manualLogin });
    } catch {}
    log(`manual login ${settings.manualLogin ? 'on: the window is opened and focused, you type the credentials' : 'off'}`);
    sendCapabilities();
  });
}

if (trustedInputEl) {
  trustedInputEl.addEventListener('change', async () => {
    const want = trustedInputEl.checked;
    if (want && !CAN_TRUST_INPUT) {
      trustedInputEl.checked = false;
      log('trusted input needs Chrome: Firefox has no CDP input');
      return;
    }
    settings.trustedInput = trustedInputEl.checked;
    try {
      await chrome.storage.local.set({ trustedInput: settings.trustedInput });
    } catch {}
    log(`trusted input ${settings.trustedInput ? 'on: clicks and keys go through the debugger' : 'off'}`);
    sendCapabilities();
  });
}

if (reuseImpervaCookiesEl) {
  reuseImpervaCookiesEl.addEventListener('change', async () => {
    settings.reuseImpervaCookies = reuseImpervaCookiesEl.checked;
    try {
      await chrome.storage.local.set({ reuseImpervaCookies: settings.reuseImpervaCookies });
    } catch {}
    log(`reuse bot-check cookies ${settings.reuseImpervaCookies ? 'on: Imperva cookies of good logins are kept per route' : 'off'}`);
  });
}

function logBrowserCheck() {
  const info = {
    isFirefox: IS_FIREFOX_FAMILY,
    incognitoMode,
    trustedInput: settings.trustedInput,
    canTrustInput: CAN_TRUST_INPUT,
    manualLogin: settings.manualLogin,
    reuseImpervaCookies: settings.reuseImpervaCookies,
    webdriver: navigator.webdriver === true,
    ua: navigator.userAgent,
  };
  log(`browser check: ${browserAudit.describe(info)}`);
  for (const warning of browserAudit.audit(info)) log(`browser check warning: ${warning}`);
}

async function start() {
  workerIdEl.textContent = WORKER_ID;
  setStatus(false);
  render();
  setInterval(renderActiveJobs, 1000);
  checkHostPermissions();
  incognitoMode = await isIncognitoAllowed();
  if (!incognitoMode) {
    log('extension is not allowed in incognito — each login will wipe the PTC site data in the normal profile instead');
  }
  let stored = {};
  try {
    stored = await chrome.storage.local.get({
      helperUrl: '', workerToken: '', trustedInput: true, manualLogin: false, reuseImpervaCookies: true,
    });
  } catch (err) {
    log(`could not load helper settings, using the local helper: ${err && err.message ? err.message : err}`);
  }
  applySettings(stored || {});
  if (!helper.local) log(`using ${describeHelper()}`);
  await recoverOpenTabs();
  await restoreSavedWebRtc();
  logBrowserCheck();
  // Chrome keeps the proxy setting after a crash or a restart. Start without it: a
  // login only uses a proxy that the helper's list gives now.
  if (!PER_TAB_PROXY && chrome.proxy) await chrome.proxy.settings.clear({ scope: 'regular' }).catch(() => {});
  setStatus(false);
  checkHelperHealth();
  connect();
}

start();
