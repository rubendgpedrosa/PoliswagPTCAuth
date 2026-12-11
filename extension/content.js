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

let credentials = null;
let credentialsPromise = null;
let done = false;
let loginSubmitted = false;
let consentClicked = false;
let challengeReported = false;
let lastReportedState = null;
let evaluateRunning = false;
let evaluatePending = false;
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
async function fillAndSubmitLogin() {
  if (!credentials) return false;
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
    if (!credentials) {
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
    stuck.note(state);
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
