'use strict';

// pageLogic and inputSim are loaded as classic scripts before this file (see manifest).
const { classifyPage, extractLoginCode } = self.pageLogic;
const sim = self.inputSim;

// Trusted input over chrome.debugger. The control page attaches to this tab and sends
// real pointer and key events through the browser, so the page sees isTrusted events —
// something a page script cannot produce. Only installed when the user switched the
// setting on and granted the debugger permission; otherwise inputSim keeps its
// synthetic path, which is the best a script can do.
function nativeRpc(payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'native', ...payload, geometry: nativeGeometry() }, (resp) => {
        void chrome.runtime.lastError;
        resolve(resp || { ok: false });
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

function nativeGeometry() {
  try {
    return {
      screenX: window.screenX,
      screenY: window.screenY,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      screenWidth: window.screen.width,
      screenHeight: window.screen.height,
      dpr: window.devicePixelRatio || 1,
      focused: typeof document.hasFocus === 'function' ? document.hasFocus() : false,
      visibility: document.visibilityState || '',
    };
  } catch {
    return null;
  }
}

function enableNativeInput() {
  if (self.poliswagNativeInput) return;
  self.poliswagNativeInput = {
    tap: (x, y) => nativeRpc({ op: 'tap', x, y }),
    typeText: (ch) => nativeRpc({ op: 'type', text: ch }),
    backspace: () => nativeRpc({ op: 'backspace' }),
    move: (x, y) => nativeRpc({ op: 'move', x, y }),
    scroll: (dx, dy) => nativeRpc({
      op: 'scroll', dx, dy,
      x: Math.round((self.innerWidth || 360) / 2),
      y: Math.round((self.innerHeight || 640) / 2),
    }),
  };
}

async function idlePointer() {
  const nativeInput = self.poliswagNativeInput;
  if (!nativeInput || typeof nativeInput.move !== 'function') return;
  const w = self.innerWidth || 800;
  const h = self.innerHeight || 600;
  try {
    await nativeInput.move(30 + Math.random() * Math.max(40, w - 60), 30 + Math.random() * Math.max(40, h - 60));
    await sim.humanDelay(120, 320);
  } catch {}
}

try {
  chrome.runtime.sendMessage({ type: 'native-status' }, (resp) => {
    void chrome.runtime.lastError;
    if (resp && resp.ok) enableNativeInput();
    else if (resp && resp.warning) reportFallback(resp.warning);
  });
} catch {}

function reportFallback(reason) {
  try { chrome.runtime.sendMessage({ type: 'input-fallback', reason }); } catch {}
}

let pointerLeakReported = false;
function checkPointerLeak(ev) {
  if (pointerLeakReported || !ev || ev.isTrusted !== true) return;
  try {
    if (!self.diag || !self.diag.pointerLeakSuspected(ev, window)) return;
  } catch {
    return;
  }
  pointerLeakReported = true;
  try {
    chrome.runtime.sendMessage({
      type: 'input-diagnostic',
      reason: `trusted ${ev.type} has pageX==screenX and pageY==screenY (non-fullscreen CDP input leak)`,
    });
  } catch {}
}
window.addEventListener('pointerdown', checkPointerLeak, true);
window.addEventListener('mousedown', checkPointerLeak, true);

// The control page asks for this when the login site answers 403/429/503: the text of
// the block page says whether the WAF or the app refused, and names why.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'export-storage') {
    sendResponse({ storage: readImpervaStorage() });
    return false;
  }
  if (msg.type === 'block-page-text') {
    let text = '';
    let html = '';
    try {
      text = (document.body && document.body.innerText || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
      // The Imperva challenge page has no text at all: its body is one iframe. The
      // markup is the only signature, so send a short piece of it too.
      if (!text) {
        html = (document.documentElement.outerHTML || '')
          .replace(/\s+/g, ' ')
          .slice(0, 700);
      }
    } catch {}
    sendResponse({ text, html });
    return false;
  }
  if (msg.type === 'note-challenge') {
    // The network layer saw an hCaptcha frame inside Imperva's iframe. Stop the
    // stuck timer; the control tab already focused this page for the person.
    challengeNoted = true;
    stuck.cancel();
    return false;
  }
  if (msg.type === 'imperva-activate') {
    let ok = false;
    try {
      const url = self.pageLogic && self.pageLogic.normalizeImpervaResourceUrl
        ? self.pageLogic.normalizeImpervaResourceUrl(msg.url, location.href)
        : '';
      if (url) {
        // Load the same-origin Imperva script once in the page, then remove the tag
        // right away so it leaves no lasting DOM marker.
        const script = document.createElement('script');
        script.src = url;
        script.async = true;
        const cleanup = () => { try { script.remove(); } catch {} };
        script.addEventListener('load', cleanup, { once: true });
        script.addEventListener('error', cleanup, { once: true });
        (document.head || document.documentElement).appendChild(script);
        setTimeout(cleanup, 5000);
        ok = true;
      }
    } catch {}
    sendResponse({ ok });
    return false;
  }
  return false;
});

let credentials = null;
let credentialsPromise = null;
let done = false;
let loginSubmitted = false;
let submitAttempts = 0;
let submitRetryTimer = null;
let consentClicked = false;
let consentRetryTimer = null;
let consentRetries = 0;
// The page is already on its way out: a second Allow would send the form again.
let leaving = false;
window.addEventListener('beforeunload', () => { leaving = true; });
let challengeReported = false;
let challengeNoted = false;
let lastReportedState = null;
let evaluateRunning = false;
let evaluatePending = false;
let observer = null;
let pollTimer = null;
let lastStorageReported = '';
let impervaReloadPending = false;
let impervaReloadTimer = null;
// Manual mode: the page is opened and focused, and a person types the credentials.
// Nothing is filled or submitted by this script; the control tab still watches the
// redirect and finishes the job with the code.
// evaluate() waits for the answer, so the form is never typed into before it arrives.
let manual = false;
let warmingMode = false;
let needsFocus = false;
const modeKnown = new Promise((resolve) => {
  try {
    chrome.runtime.sendMessage({ type: 'job-mode' }, (resp) => {
      void chrome.runtime.lastError;
      manual = !!(resp && resp.manual);
      warmingMode = !!(resp && resp.warming);
      needsFocus = !!(resp && resp.needsFocus);
      resolve();
    });
  } catch {
    resolve();
  }
});

function stopWork() {
  if (impervaReloadTimer !== null) {
    clearTimeout(impervaReloadTimer);
    impervaReloadTimer = null;
  }
  if (observer) {
    try { observer.disconnect(); } catch {}
    observer = null;
  }
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (submitRetryTimer !== null) {
    clearTimeout(submitRetryTimer);
    submitRetryTimer = null;
  }
  if (consentRetryTimer !== null) {
    clearTimeout(consentRetryTimer);
    consentRetryTimer = null;
  }
  stuck.cancel();
}

// Chrome clamps timers to ~1 second in a hidden/occluded/minimized window, which
// turns the human-like typing pauses into multi-second waits. A visible but merely
// unfocused window is fine for trusted input (only OS-level input needs focus), so
// require visibility and working timers rather than hasFocus().
async function requestLoginFocus() {
  if (!needsFocus) return { ok: true };
  const askFocus = () => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'ensure-focus' }, (r) => {
        void chrome.runtime.lastError;
        resolve(r || null);
      });
    } catch {
      resolve(null);
    }
  });
  const visible = () => document.visibilityState === 'visible';
  const timersWork = async () => {
    const started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 60));
    return Date.now() - started < 350;
  };
  await askFocus();
  if (visible() && (await timersWork())) return { ok: true };
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await askFocus();
    if (visible() && (await timersWork())) return { ok: true };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {
    ok: false,
    reason: visible() ? 'background timers are clamped' : 'login page is hidden or occluded',
  };
}

function readImpervaStorage() {
  const storage = {};
  try {
    const reese = localStorage.getItem('reese84');
    if (typeof reese === 'string' && reese.length > 0) storage.reese84 = reese;
  } catch {}
  return storage;
}

function reportStorageState() {
  try {
    const storage = readImpervaStorage();
    const json = JSON.stringify(storage);
    if (json === lastStorageReported) return;
    lastStorageReported = json;
    chrome.runtime.sendMessage({ type: 'storage-state', storage });
  } catch {}
}

function finishWith(status, extra) {
  if (done) return;
  done = true;
  stopWork();
  const message = { type: 'result', status, ...extra };
  if (status !== 'SUCCESS' && !message.diagnostics) {
    try {
      message.diagnostics = self.pageLogic.describePage(
        document.documentElement.outerHTML,
        document.body ? document.body.innerText : ''
      );
    } catch {}
  }
  try { chrome.runtime.sendMessage(message); } catch {}
}

function requestImpervaRetry(imperva) {
  if (impervaReloadPending) return;
  impervaReloadPending = true;
  const reason = `blocked by Imperva (Error ${imperva.code}: ${imperva.reason})`;
  const fail = () => {
    if (done) return;
    finishWith('ERROR', { reason, route_failed: true, imperva });
  };
  // If the control tab cannot schedule the reload, do not hang the job.
  impervaReloadTimer = setTimeout(fail, 8000);
  let resource = '';
  try {
    const html = document.documentElement ? document.documentElement.outerHTML : '';
    resource = self.pageLogic && self.pageLogic.findImpervaResource
      ? self.pageLogic.findImpervaResource(html, location.href)
      : '';
  } catch {}
  try {
    chrome.runtime.sendMessage({
      type: 'imperva-js-check',
      code: imperva.code,
      reason: imperva.reason,
      resource,
    }, (resp) => {
      void chrome.runtime.lastError;
      if (resp && resp.retry) return;
      if (impervaReloadTimer !== null) {
        clearTimeout(impervaReloadTimer);
        impervaReloadTimer = null;
      }
      fail();
    });
  } catch {
    if (impervaReloadTimer !== null) {
      clearTimeout(impervaReloadTimer);
      impervaReloadTimer = null;
    }
    fail();
  }
}

async function collectFingerprint() {
  try {
    const uaData = navigator.userAgentData;
    const brands = uaData && Array.isArray(uaData.brands) ? uaData.brands.map((b) => b.brand) : [];
    let high = {};
    if (uaData && typeof uaData.getHighEntropyValues === 'function') {
      try {
        high = await uaData.getHighEntropyValues([
          'model', 'platformVersion', 'architecture', 'bitness',
          'fullVersionList', 'uaFullVersion', 'wow64', 'formFactors',
        ]);
      } catch {}
    }
    let webgl = null;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        webgl = {
          vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
          renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        };
      }
    } catch {}
    let timezone = '';
    let locale = '';
    try {
      const intl = Intl.DateTimeFormat().resolvedOptions();
      timezone = intl.timeZone || '';
      locale = intl.locale || '';
    } catch {}
    const worker = await collectWorkerFingerprint();
    const snapshot = {
      ua: navigator.userAgent,
      brands,
      fullBrands: high && Array.isArray(high.fullVersionList) ? high.fullVersionList.map((b) => b.brand) : [],
      mobile: uaData && typeof uaData.mobile === 'boolean' ? uaData.mobile : null,
      platform: (uaData && uaData.platform) || navigator.platform || '',
      navigatorPlatform: navigator.platform || '',
      model: (high && high.model) || '',
      platformVersion: (high && high.platformVersion) || '',
      architecture: (high && high.architecture) || '',
      bitness: (high && high.bitness) || '',
      uaFullVersion: (high && high.uaFullVersion) || '',
      formFactors: (high && Array.isArray(high.formFactors)) ? high.formFactors : [],
      webdriver: navigator.webdriver === true,
      hasChrome: typeof window.chrome !== 'undefined',
      isFirefox: /\bFirefox\//.test(navigator.userAgent || ''),
      languages: Array.isArray(navigator.languages) ? [...navigator.languages] : [],
      language: navigator.language || '',
      timezone,
      locale,
      screen: {
        w: screen.width,
        h: screen.height,
        availW: screen.availWidth,
        availH: screen.availHeight,
        colorDepth: screen.colorDepth,
        dpr: window.devicePixelRatio || 1,
      },
      inner: { w: window.innerWidth, h: window.innerHeight },
      outer: { w: window.outerWidth, h: window.outerHeight },
      maxTouchPoints: typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0,
      hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 0,
      deviceMemory: typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null,
      plugins: navigator.plugins ? navigator.plugins.length : 0,
      visibility: document.visibilityState || '',
      focused: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
      webgl,
      worker,
    };
    chrome.runtime.sendMessage({ type: 'fingerprint', snapshot });
  } catch {}
}

// Runs the same navigator/Intl reads in a Web Worker. Some CDP overrides (notably
// locale) and page-script spoofs do not reach workers, so a mismatch is a strong
// automation signal. Returns null when workers are blocked or unavailable.
function collectWorkerFingerprint() {
  return new Promise((resolve) => {
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined') {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const source = `self.onmessage = function () {
        try {
          var tz = '', loc = '';
          try { var r = Intl.DateTimeFormat().resolvedOptions(); tz = r.timeZone || ''; loc = r.locale || ''; } catch (e) {}
          self.postMessage({
            ua: navigator.userAgent || '',
            platform: navigator.platform || '',
            language: navigator.language || '',
            languages: Array.isArray(navigator.languages) ? Array.from(navigator.languages) : [],
            hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 0,
            timezone: tz,
            locale: loc
          });
        } catch (e) { self.postMessage(null); }
      };`;
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const worker = new Worker(url);
      const cleanup = () => {
        try { worker.terminate(); } catch {}
        try { URL.revokeObjectURL(url); } catch {}
      };
      const timer = setTimeout(() => { cleanup(); finish(null); }, 800);
      worker.onmessage = (ev) => {
        clearTimeout(timer);
        cleanup();
        finish(ev && ev.data ? ev.data : null);
      };
      worker.onerror = () => {
        clearTimeout(timer);
        cleanup();
        finish(null);
      };
      worker.postMessage('probe');
    } catch {
      finish(null);
    }
  });
}

// Fails the job when the page stays unrecognized: a block page with new wording
// must not hang until the server timeout.
const stuck = self.pageLogic.createStuckDetector(() => {
  finishWith('ERROR', { reason: 'unrecognized page' });
}, 25000);

function getCredentials() {
  if (!credentialsPromise) {
    credentialsPromise = new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'need-credentials' }, (resp) => {
          void chrome.runtime.lastError;
          if (resp && resp.job !== false && resp.username && resp.password) {
            resolve({ username: resp.username, password: resp.password });
          } else {
            resolve(null);
          }
        });
      } catch {
        resolve(null);
      }
    });
  }
  return credentialsPromise;
}

// Typing and tapping live in lib/inputSim.js (shared with the Android app): every
// field is typed character by character and every button gets a full
// pointer/touch/mouse sequence with human-like pauses.
// Sends the shape of the form we are about to submit: field names, action, method, a
// hash of the CSRF token, and whether the challenge field matches the URL. Values
// never leave the page. If the page expects a field the worker does not send, or the
// token in the form is stale, this is where it shows.
async function reportFormShape() {
  try {
    const pw = document.querySelector('input[name="password"], input[type="password"]');
    const form = pw && pw.closest ? pw.closest('form') : null;
    if (!form) {
      chrome.runtime.sendMessage({ type: 'form-shape', fields: [] });
      return;
    }
    const fields = [...form.elements].filter((e) => e.name).map((e) => e.name);
    const csrfEl = form.querySelector('input[name="_csrf"]');
    const challengeEl = form.querySelector('input[name="challenge"]');
    let challengeMatchesUrl = null;
    let challengeLen = 0;
    let urlChallengeLen = 0;
    try {
      const inUrl = new URL(location.href).searchParams.get('login_challenge');
      challengeLen = challengeEl ? challengeEl.value.length : 0;
      urlChallengeLen = inUrl ? inUrl.length : 0;
      if (challengeEl && inUrl) challengeMatchesUrl = challengeEl.value === inUrl;
    } catch {}
    chrome.runtime.sendMessage({
      type: 'form-shape',
      fields,
      action: form.getAttribute('action') || '',
      method: form.getAttribute('method') || 'get',
      csrf: csrfEl ? await self.diag.hash8(csrfEl.value) : '',
      csrfLen: csrfEl ? csrfEl.value.length : 0,
      challengeMatchesUrl,
      challengeLen,
      urlChallengeLen,
    });
  } catch {}
}

async function fillAndSubmitLogin() {
  if (!credentials) return false;
  await reportFormShape();
  return sim.fillLoginForm(document, credentials.username, credentials.password);
}

async function clickConsent() {
  return sim.clickConsent(document);
}

function submitButtonBusy(doc) {
  try {
    const pw = doc.querySelector('input[name="password"], input[type="password"]');
    const btn = sim.findSubmit((pw && pw.closest && pw.closest('form')) || doc);
    return !!(btn && (sim.isDisabled(btn) || btn.getAttribute('aria-busy') === 'true'));
  } catch {
    return false;
  }
}

function armSubmitRetry() {
  if (submitRetryTimer !== null) clearTimeout(submitRetryTimer);
  submitRetryTimer = setTimeout(() => {
    submitRetryTimer = null;
    if (done || manual || !loginSubmitted) return;
    // Still on the same enabled login form: the tap probably did not submit it.
    if (!document.querySelector('input[name="password"], input[type="password"]')) return;
    if (submitButtonBusy(document)) return;
    if (submitAttempts >= 2) return;
    loginSubmitted = false;
    evaluate();
  }, 6500);
}

function armConsentRetry() {
  if (consentRetryTimer !== null) clearTimeout(consentRetryTimer);
  consentRetryTimer = setTimeout(() => {
    consentRetryTimer = null;
    if (done || leaving || consentRetries >= 2) return;
    consentRetries += 1;
    consentClicked = false;
    evaluate();
  }, 3500);
}

async function evaluate() {
  if (done) return;
  if (evaluateRunning) {
    evaluatePending = true;
    return;
  }
  evaluateRunning = true;
  try {
    await modeKnown;
    if (warmingMode) {
      // A background warming tab only reports its reese84 storage and page state;
      // it never interacts with the login form or asks for credentials.
      reportStorageState();
      const state = classifyPage(document.documentElement.outerHTML, document.body ? document.body.innerText : '');
      try { chrome.runtime.sendMessage({ type: 'state', state }); } catch {}
      return;
    }
    if (!manual && !credentials) {
      credentials = await getCredentials();
      if (!credentials) {
        finishWith('ERROR', { reason: 'credentials unavailable' });
        return;
      }
    }
    if (done) return;

    const html = document.documentElement.outerHTML;
    const visibleText = document.body ? document.body.innerText : '';
    reportStorageState();
    const state = classifyPage(html, visibleText);
    if (!manual) {
      if (state === 'unknown' && challengeNoted) stuck.cancel();
      else stuck.note(state);
    }
    if (state !== 'challenge' && state !== 'unknown') challengeNoted = false;
    if (state !== 'challenge') challengeReported = false;
    if (state !== 'consent' && consentRetryTimer !== null) {
      clearTimeout(consentRetryTimer);
      consentRetryTimer = null;
    }
    if (state !== 'login' && submitRetryTimer !== null) {
      clearTimeout(submitRetryTimer);
      submitRetryTimer = null;
    }

    // Report each page-state change to the control tab so a stalled/looping login is
    // visible there (e.g. a job stuck on "unknown" before the server times it out).
    if (state !== lastReportedState) {
      lastReportedState = state;
      try { chrome.runtime.sendMessage({ type: 'state', state }); } catch {}
    }

    switch (state) {
      case 'success': {
        finishWith('SUCCESS', { login_code: extractLoginCode(html) });
        return;
      }
      case 'invalid':
        finishWith('INVALID');
        return;
      case 'blocked':
        // Imperva refused this IP before the login form. Failing fast is the point:
        // waiting would only burn the job timeout and the route.
        {
          if (impervaReloadPending) return;
          const imperva = self.pageLogic.parseImpervaError
            ? self.pageLogic.parseImpervaError(html, location.href, visibleText)
            : null;
          if (imperva && self.pageLogic.isRetryableImpervaError
              && self.pageLogic.isRetryableImpervaError(imperva)) {
            stuck.cancel();
            requestImpervaRetry(imperva);
            return;
          }
          const reason = imperva
            ? `blocked by Imperva (Error ${imperva.code}: ${imperva.reason})`
            : 'blocked by bot check';
          finishWith('ERROR', { reason, route_failed: true, imperva });
        }
        return;
      case 'banned':
        finishWith('BANNED');
        return;
      case 'challenge':
        if (!challengeReported) {
          challengeReported = true;
          chrome.runtime.sendMessage({ type: 'challenge' });
        }
        return; // keep observing; the human solves it and the DOM changes
      case 'login':
        // Manual mode: leave the form alone. A person fills it; the redirect that
        // carries the code is watched by the control tab.
        if (manual) return;
        if (!loginSubmitted) {
          if (submitAttempts >= 2) return;
          loginSubmitted = true;
          submitAttempts += 1;
          // If the form was not ready (or the submit button disabled), allow a retry
          // on the next mutation.
          // A short reading pause before touching the form looks less mechanical.
          void (async () => {
            const focus = await requestLoginFocus();
            if (done) return;
            if (!focus.ok) {
              finishWith('ERROR', {
                reason: `login page is hidden or occluded — bring the Chrome login window to the front (background timers are throttled): ${focus.reason}`,
                category: 'not_visible',
              });
              return;
            }
            await idlePointer();
            await sim.humanDelay(250, 700);
            const ok = await fillAndSubmitLogin();
            if (!ok) {
              loginSubmitted = false;
              return;
            }
            armSubmitRetry();
          })().catch(() => { loginSubmitted = false; });
        }
        return;
      case 'consent':
        if (manual) return;
        if (!consentClicked) {
          consentClicked = true;
          void sim.humanDelay(400, 1200).then(() => sim.clickConsent(document)).then((ok) => {
            if (!ok) { consentClicked = false; return; }
            armConsentRetry();
          }, () => { consentClicked = false; });
        }
        return;
      default:
        return; // unknown: wait for the next mutation
    }
  } finally {
    evaluateRunning = false;
    if (evaluatePending && !done) {
      evaluatePending = false;
      evaluate();
    }
  }
}

// Run now and on DOM changes (covers SPA transitions and post-submit content).
observer = new MutationObserver(() => evaluate());
observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
// Light poll covers pages that only change text via properties without mutations.
pollTimer = setInterval(() => evaluate(), 1000);
void collectFingerprint();
evaluate();
