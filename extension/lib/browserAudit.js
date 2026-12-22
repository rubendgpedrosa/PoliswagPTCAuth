// Pure browser self-check: reports conditions that make automated input or the
// session stand out to a bot check. control.js logs the result at start and the
// Android worker has the same checks in Kotlin (BrowserAudit.kt).
(function (root) {
  'use strict';

  function audit(info) {
    const i = info || {};
    const warnings = [];
    if (i.webdriver === true) warnings.push('navigator.webdriver is true');
    if (i.isFirefox && !i.manualLogin) {
      warnings.push('Firefox/Zen cannot send trusted input; enable Manual login for the most natural login');
    }
    if (!i.isFirefox && i.trustedInput && !i.canTrustInput) {
      warnings.push('trusted input is on but chrome.debugger is unavailable; page events will be used');
    }
    if (!i.isFirefox && !i.trustedInput && !i.osInput && !i.manualLogin) {
      warnings.push('trusted input is off; page-event input is synthetic (isTrusted=false)');
    }
    if (i.ua && /Android WebView|;\s*wv\b|Version\/4\.0| Build\//.test(i.ua)) {
      warnings.push('User-Agent still carries a WebView marker');
    }
    return warnings;
  }

  function describe(info) {
    const i = info || {};
    return `engine ${i.isFirefox ? 'firefox' : 'chromium'}, incognito ${i.incognitoMode ? 'on' : 'off'}, `
      + `trusted input ${i.trustedInput ? 'on' : 'off'}, manual ${i.manualLogin ? 'on' : 'off'}, `
      + `os input ${i.osInput ? 'on' : 'off'}, persistent profile ${i.persistentProfile ? 'on' : 'off'}, `
      + `cookies reuse ${i.reuseImpervaCookies ? 'on' : 'off'}`;
  }

  const api = { audit, describe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.browserAudit = api;
})(typeof self !== 'undefined' ? self : globalThis);
