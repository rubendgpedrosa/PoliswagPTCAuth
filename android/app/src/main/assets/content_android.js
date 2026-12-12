(function () {
  'use strict';

  if (window.__poliswagPassportInjected) return;
  window.__poliswagPassportInjected = true;

  if (!self.pageLogic || !self.inputSim || typeof window.poliswagBridge === 'undefined') {
    return;
  }

  const { classifyPage, extractLoginCode } = self.pageLogic;
  const sim = self.inputSim;
  const bridge = window.poliswagBridge;

  let credentials = null;
  let credentialsPromise = null;
  let done = false;
  let loginSubmitted = false;
  let consentClicked = false;
  let challengeReported = false;
  let lastReportedState = null;
  let evaluateRunning = false;
  let evaluatePending = false;
  let observer = null;

  // Fails the job when the page stays unrecognized: a block page with new wording
  // must not hang until the server timeout. No route_failed: an unknown page says
  // nothing about the proxy or IP, and resting it would stop the only good route.
  const stuck = self.pageLogic.createStuckDetector(() => {
    if (done) return;
    stopObserving();
    postToHost({ type: 'result', status: 'ERROR' });
  }, 25000);

  // The host sees what this document cannot: a bot check drawn in a cross-origin iframe,
  // which is how PTC shows hCaptcha (inside Imperva's own frame). That page is waiting for
  // a person, not stuck, so the timer above must not end the login.
  window.__poliswagNoteChallenge = () => {
    if (!done) stuck.cancel();
  };

  function postToHost(payload) {
    try {
      bridge.postMessage(JSON.stringify(payload));
    } catch {}
  }

  function getCredentials() {
    if (!credentialsPromise) {
      credentialsPromise = new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        try {
          bridge.onmessage = (event) => {
            try {
              const resp = JSON.parse(event.data);
              if (resp && resp.type === 'credentials') {
                if (resp.job !== false && resp.username && resp.password) {
                  finish({ username: resp.username, password: resp.password });
                } else {
                  finish(null);
                }
              }
            } catch {
              finish(null);
            }
          };
          postToHost({ type: 'need-credentials' });
        } catch {
          finish(null);
        }
      });
    }
    return credentialsPromise;
  }

  // Typing and tapping live in inputSim.js (shared with the extension): every field
  // is typed character by character and every button gets a full pointer/touch/mouse
  // sequence with human-like pauses.
  async function fillAndSubmitLogin() {
    if (!credentials) return false;
    return sim.fillLoginForm(document, credentials.username, credentials.password);
  }

  function clickConsent() {
    return sim.clickConsent(document);
  }

  function stopObserving() {
    done = true;
    stuck.cancel();
    if (observer) {
      try { observer.disconnect(); } catch {}
    }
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
      if (!credentials) {
        credentials = await getCredentials();
        if (!credentials) {
          stuck.cancel();
          stopObserving();
          return;
        }
      }
      if (done) return;

      const html = document.documentElement.outerHTML;
      const visibleText = document.body ? document.body.innerText : '';
      const state = classifyPage(html, visibleText);
      stuck.note(state);
      if (state !== 'challenge') challengeReported = false;

      if (state !== lastReportedState) {
        lastReportedState = state;
        postToHost({ type: 'state', state });
      }

      switch (state) {
        case 'success': {
          stopObserving();
          postToHost({ type: 'result', status: 'SUCCESS', login_code: extractLoginCode(html) });
          return;
        }
        case 'invalid':
          stopObserving();
          postToHost({ type: 'result', status: 'INVALID' });
          return;
        case 'banned':
          stopObserving();
          postToHost({ type: 'result', status: 'BANNED' });
          return;
        case 'blocked':
          // Imperva Error 15: nobody can clear it, so fail now instead of at the timeout.
          stopObserving();
          postToHost({ type: 'result', status: 'ERROR' });
          return;
        case 'challenge':
          if (!challengeReported) {
            challengeReported = true;
            postToHost({ type: 'challenge' });
          }
          return;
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
            void sim.humanDelay(400, 1200).then(() => clickConsent()).then((ok) => { if (!ok) consentClicked = false; }, () => { consentClicked = false; });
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
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    evaluate();
  }

  if (document.documentElement) {
    start();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
