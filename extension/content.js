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
      chrome.runtime.sendMessage({ type: 'native', ...payload }, (resp) => {
        void chrome.runtime.lastError;
        resolve(resp || { ok: false });
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

function enableNativeInput() {
  if (self.poliswagNativeInput) return;
  self.poliswagNativeInput = {
    tap: (x, y) => nativeRpc({ op: 'tap', x, y }),
    typeText: (ch) => nativeRpc({ op: 'type', text: ch }),
    backspace: () => nativeRpc({ op: 'backspace' }),
  };
}

try {
  chrome.runtime.sendMessage({ type: 'native-status' }, (resp) => {
    void chrome.runtime.lastError;
    if (resp && resp.ok) enableNativeInput();
  });
} catch {}

// The control page asks for this when the login site answers 403/429/503: the text of
// the block page says whether the WAF or the app refused, and names why.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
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
  return false;
});

let credentials = null;
let credentialsPromise = null;
let done = false;
let loginSubmitted = false;
let consentClicked = false;
let challengeReported = false;
let lastReportedState = null;
let evaluateRunning = false;
let evaluatePending = false;
// Manual mode: the page is opened and focused, and a person types the credentials.
// Nothing is filled or submitted by this script; the control tab still watches the
// redirect and finishes the job with the code.
// evaluate() waits for the answer, so the form is never typed into before it arrives.
let manual = false;
const modeKnown = new Promise((resolve) => {
  try {
    chrome.runtime.sendMessage({ type: 'job-mode' }, (resp) => {
      void chrome.runtime.lastError;
      manual = !!(resp && resp.manual);
      resolve();
    });
  } catch {
    resolve();
  }
});
// Fails the job when the page stays unrecognized: a block page with new wording
// must not hang until the server timeout.
const stuck = self.pageLogic.createStuckDetector(() => {
  if (done) return;
  done = true;
  observer.disconnect();
  stuck.cancel();
  chrome.runtime.sendMessage({ type: 'result', status: 'ERROR' });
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

async function evaluate() {
  if (done) return;
  if (evaluateRunning) {
    evaluatePending = true;
    return;
  }
  evaluateRunning = true;
  try {
    await modeKnown;
    if (!manual && !credentials) {
      credentials = await getCredentials();
      if (!credentials) {
        done = true;
        stuck.cancel();
        observer.disconnect();
        return;
      }
    }
    if (done) return;

    const html = document.documentElement.outerHTML;
    const visibleText = document.body ? document.body.innerText : '';
    const state = classifyPage(html, visibleText);
    if (!manual) stuck.note(state);
    if (state !== 'challenge') challengeReported = false;

    // Report each page-state change to the control tab so a stalled/looping login is
    // visible there (e.g. a job stuck on "unknown" before the server times it out).
    if (state !== lastReportedState) {
      lastReportedState = state;
      try { chrome.runtime.sendMessage({ type: 'state', state }); } catch {}
    }

    switch (state) {
      case 'success': {
        done = true;
        stuck.cancel();
        observer.disconnect();
        chrome.runtime.sendMessage({ type: 'result', status: 'SUCCESS', login_code: extractLoginCode(html) });
        return;
      }
      case 'invalid':
        done = true;
        stuck.cancel();
        observer.disconnect();
        chrome.runtime.sendMessage({ type: 'result', status: 'INVALID' });
        return;
      case 'blocked':
        // Imperva refused this IP before the login form. Failing fast is the point:
        // waiting would only burn the job timeout and the route.
        done = true;
        stuck.cancel();
        observer.disconnect();
        chrome.runtime.sendMessage({ type: 'result', status: 'ERROR' });
        return;
      case 'banned':
        done = true;
        stuck.cancel();
        observer.disconnect();
        chrome.runtime.sendMessage({ type: 'result', status: 'BANNED' });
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
          loginSubmitted = true;
          // If the form was not ready (or the submit button disabled), allow a retry
          // on the next mutation.
          void fillAndSubmitLogin().then((ok) => { if (!ok) loginSubmitted = false; }, () => { loginSubmitted = false; });
        }
        return;
      case 'consent':
        if (!consentClicked) {
          consentClicked = true;
          void sim.humanDelay(400, 1200).then(() => sim.clickConsent(document)).then((ok) => { if (!ok) consentClicked = false; }, () => { consentClicked = false; });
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
const observer = new MutationObserver(() => evaluate());
observer.observe(document.documentElement, { childList: true, subtree: true });
evaluate();
