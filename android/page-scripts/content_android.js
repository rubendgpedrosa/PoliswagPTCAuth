(function () {
  'use strict';

  if (!self.pageLogic || !self.inputSim || typeof __poliswagBridge === 'undefined' || !__poliswagBridge) {
    return;
  }

  const { classifyPage, extractLoginCode } = self.pageLogic;
  const sim = self.inputSim;
  const bridge = __poliswagBridge;
  const manual = !!__poliswagManual;
  const bridgeHidden = !!__poliswagBridgeHidden;

  let credentials = null;
  let credentialsPromise = null;
  let credentialResolve = null;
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
  let manualReported = false;
  let challengeNoted = false;
  let lastReportedState = null;
  let evaluateRunning = false;
  let evaluatePending = false;
  let observer = null;
  let pollTimer = null;
  let fingerprintSent = false;
  let lastStorageReported = '';
  let impervaReloadAsked = false;

  function postToHost(payload) {
    try {
      bridge.postMessage(JSON.stringify(payload));
    } catch {}
  }

  function readImpervaStorage() {
    try {
      const value = localStorage.getItem('reese84');
      if (typeof value === 'string' && value.length > 0) return { reese84: value };
    } catch {}
    return {};
  }

  function reportStorageState() {
    try {
      const storage = readImpervaStorage();
      const json = JSON.stringify(storage);
      if (json === lastStorageReported) return;
      lastStorageReported = json;
      postToHost({ type: 'storage-state', ...storage });
    } catch {}
  }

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

  // -- Native input over WebMessage -------------------------------------------------
  // No JavaScriptInterface is exposed (it would be visible to the page and to every
  // cross-origin iframe). Requests and replies travel over the origin-scoped bridge.
  const pendingNative = new Map();
  let nextNativeId = 1;

  function nativeRequest(op, fields) {
    return new Promise((resolve) => {
      const id = String(nextNativeId++);
      const timer = setTimeout(() => {
        if (pendingNative.delete(id)) resolve({ ok: false });
      }, 2500);
      pendingNative.set(id, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
      try {
        bridge.postMessage(JSON.stringify({ type: 'native', id, op, ...fields }));
      } catch {
        clearTimeout(timer);
        if (pendingNative.delete(id)) resolve({ ok: false });
      }
    });
  }

  self.poliswagNativeInput = {
    tap: (x, y) => nativeRequest('tap', { x, y }),
    typeText: (text) => nativeRequest('type', { text }),
    backspace: () => nativeRequest('backspace', {}),
    scroll: (dx, dy) => nativeRequest('scroll', { dx, dy }),
  };

  bridge.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'credentials') {
      if (credentialResolve) {
        const resolve = credentialResolve;
        credentialResolve = null;
        if (msg.job !== false && msg.username && msg.password) {
          resolve({ username: msg.username, password: msg.password });
        } else {
          resolve(null);
        }
      }
      return;
    }
    if (msg.type === 'native-reply') {
      const resolve = pendingNative.get(String(msg.id));
      if (resolve) {
        pendingNative.delete(String(msg.id));
        resolve({ ok: msg.ok !== false });
      }
      return;
    }
    if (msg.type === 'note-challenge') {
      challengeNoted = true;
      stuck.cancel();
    }
  };

  function getCredentials() {
    if (manual) return Promise.resolve(null);
    if (!credentialsPromise) {
      credentialsPromise = new Promise((resolve) => {
        credentialResolve = resolve;
        try {
          postToHost({ type: 'need-credentials' });
        } catch {
          credentialResolve = null;
          resolve(null);
          return;
        }
        setTimeout(() => {
          if (credentialResolve === resolve) {
            credentialResolve = null;
            resolve(null);
          }
        }, 5000);
      });
    }
    return credentialsPromise;
  }

  function sendFingerprint() {
    if (fingerprintSent) return;
    fingerprintSent = true;
    const uaData = navigator.userAgentData;
    const brands = uaData && Array.isArray(uaData.brands) ? uaData.brands.map((b) => b.brand) : [];
    const leaked = [
      'poliswagNativeInput', 'poliswagBridge', '__poliswagPassportInjected',
      '__poliswagNoteChallenge', 'pageLogic', 'inputSim',
    ].filter((name) => name in window);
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
    const mq = (query) => {
      try { return typeof matchMedia === 'function' ? matchMedia(query).matches : null; } catch { return null; }
    };
    const send = async (high) => {
      const fullBrands = high && Array.isArray(high.fullVersionList)
        ? high.fullVersionList.map((b) => b.brand).filter(Boolean) : [];
      const worker = await collectWorkerFingerprint();
      postToHost({
        type: 'fingerprint',
        ua: navigator.userAgent,
        brands,
        fullBrands,
        mobile: uaData && typeof uaData.mobile === 'boolean' ? uaData.mobile : null,
        platform: (uaData && uaData.platform) || '',
        navigatorPlatform: navigator.platform || '',
        model: (high && high.model) || '',
        platformVersion: (high && high.platformVersion) || '',
        architecture: (high && high.architecture) || '',
        bitness: (high && high.bitness) || '',
        uaFullVersion: (high && high.uaFullVersion) || '',
        webdriver: !!navigator.webdriver,
        bridgeHidden,
        leaked,
        hasChrome: typeof window.chrome !== 'undefined',
        chromeKeys: (window.chrome && typeof window.chrome === 'object')
          ? Object.keys(window.chrome).sort() : [],
        languages: Array.isArray(navigator.languages) ? [...navigator.languages] : [],
        language: navigator.language || '',
        timezone,
        locale,
        screen: {
          w: screen.width,
          h: screen.height,
          availW: screen.availWidth,
          availH: screen.availHeight,
          dpr: window.devicePixelRatio || 1
        },
        maxTouchPoints: typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0,
        hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 0,
        plugins: navigator.plugins ? navigator.plugins.length : 0,
        pointerCoarse: mq('(pointer: coarse)'),
        hoverNone: mq('(hover: none)'),
        anyPointerCoarse: mq('(any-pointer: coarse)'),
        orientation: (screen.orientation && screen.orientation.type) || '',
        pdfViewerEnabled: typeof navigator.pdfViewerEnabled === 'boolean' ? navigator.pdfViewerEnabled : null,
        deviceMemory: typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null,
        webgl,
        inner: { w: window.innerWidth, h: window.innerHeight },
        outer: { w: window.outerWidth, h: window.outerHeight },
        screenX: typeof window.screenX === 'number' ? window.screenX : null,
        screenY: typeof window.screenY === 'number' ? window.screenY : null,
        visibility: document.visibilityState || '',
        focused: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
        worker,
      });
    };
    if (uaData && typeof uaData.getHighEntropyValues === 'function') {
      uaData.getHighEntropyValues([
        'model', 'platformVersion', 'architecture', 'bitness', 'fullVersionList', 'uaFullVersion',
      ]).then(send, () => send(null));
    } else {
      send(null);
    }
  }

  // Fails the job when the page stays unrecognized: a block page with new wording
  // must not hang until the server timeout. No route_failed: an unknown page says
  // nothing about the proxy or IP, and resting it would stop the only good route.
  const stuck = self.pageLogic.createStuckDetector(() => {
    if (done) return;
    finishWith('ERROR', { reason: 'unrecognized page' });
  }, 25000);

  function stopObserving() {
    done = true;
    stuck.cancel();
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
  }

  function finishWith(status, extra) {
    if (done) return;
    stopObserving();
    const message = { type: 'result', status, ...extra };
    if (status !== 'SUCCESS' && !message.diagnostics) {
      try {
        message.diagnostics = self.pageLogic.describePage(
          document.documentElement.outerHTML,
          document.body ? document.body.innerText : ''
        );
      } catch {}
    }
    postToHost(message);
  }

  async function fillAndSubmitLogin() {
    if (!credentials) return false;
    return sim.fillLoginForm(document, credentials.username, credentials.password);
  }

  function clickConsent() {
    return sim.clickConsent(document);
  }

  function submitButtonBusy() {
    try {
      const pw = document.querySelector('input[name="password"], input[type="password"]');
      const btn = sim.findSubmit((pw && pw.closest && pw.closest('form')) || document);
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
      if (!document.querySelector('input[name="password"], input[type="password"]')) return;
      if (submitButtonBusy()) return;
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
    if (!document.documentElement) return;
    if (evaluateRunning) {
      evaluatePending = true;
      return;
    }
    evaluateRunning = true;
    try {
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

      if (state !== lastReportedState) {
        lastReportedState = state;
        postToHost({ type: 'state', state });
      }

      switch (state) {
        case 'success': {
          finishWith('SUCCESS', { login_code: extractLoginCode(html) });
          return;
        }
        case 'invalid':
          finishWith('INVALID');
          return;
        case 'banned':
          finishWith('BANNED');
          return;
        case 'blocked': {
          const imperva = typeof self.pageLogic.parseImpervaError === 'function'
            ? self.pageLogic.parseImpervaError(html, location.href, visibleText)
            : null;
          if (imperva && typeof self.pageLogic.isRetryableImpervaError === 'function'
              && self.pageLogic.isRetryableImpervaError(imperva)) {
            if (impervaReloadAsked) return;
            impervaReloadAsked = true;
            stuck.cancel();
            postToHost({ type: 'imperva-js-check', code: imperva.code, reason: imperva.reason });
            return;
          }
          const reason = imperva
            ? `blocked by Imperva (Error ${imperva.code}: ${imperva.reason})`
            : 'blocked by bot check';
          finishWith('ERROR', { reason, route_failed: true, imperva });
          return;
        }
        case 'challenge':
          if (!challengeReported) {
            challengeReported = true;
            postToHost({ type: 'challenge', manual });
          }
          return;
        case 'login':
          if (manual) {
            if (!manualReported) {
              manualReported = true;
              postToHost({ type: 'challenge', manual: true });
            }
            return;
          }
          if (!loginSubmitted) {
            if (submitAttempts >= 2) return;
            loginSubmitted = true;
            submitAttempts += 1;
            void sim.humanDelay(450, 1300).then(() => fillAndSubmitLogin()).then((ok) => {
              if (!ok) {
                loginSubmitted = false;
                return;
              }
              armSubmitRetry();
            }, () => { loginSubmitted = false; });
          }
          return;
        case 'consent':
          if (manual) {
            if (!manualReported) {
              manualReported = true;
              postToHost({ type: 'challenge', manual: true });
            }
            return;
          }
          if (!consentClicked) {
            consentClicked = true;
            void sim.humanDelay(400, 1200).then(() => clickConsent()).then((ok) => {
              if (!ok) { consentClicked = false; return; }
              armConsentRetry();
            }, () => { consentClicked = false; });
          }
          return;
        default:
          return;
      }
    } finally {
      evaluateRunning = false;
      if (evaluatePending && !done) {
        evaluatePending = false;
        evaluate();
      }
    }
  }

  function start() {
    if (!observer && document.documentElement) {
      observer = new MutationObserver(() => evaluate());
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    }
    if (pollTimer === null) pollTimer = setInterval(() => evaluate(), 1000);
    sendFingerprint();
    evaluate();
  }

  if (document.documentElement) {
    start();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
