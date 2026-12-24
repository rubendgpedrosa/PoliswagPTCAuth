// Small helpers for the login diagnostics: read one value out of a Cookie header and
// hash a token so two values can be compared without either being logged.
// Loads as a classic browser script (globalThis.diag) and as a CommonJS module.
(function (root) {
  'use strict';

  // "a=1; _csrf=xyz; b=2" -> "xyz". Returns '' when the name is absent or empty.
  // The header is never logged by callers: it carries the session.
  function cookieValue(cookieHeader, name) {
    if (!cookieHeader || !name) return '';
    const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp('(?:^|;\\s*)' + escaped + '=([^;]*)').exec(String(cookieHeader));
    return match ? match[1] : '';
  }

  // Eight hex characters of SHA-256: enough to tell two tokens apart, useless as a
  // token. Returns '' when the platform has no SubtleCrypto.
  async function hash8(text) {
    try {
      const bytes = new TextEncoder().encode(String(text));
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest)).slice(0, 4)
        .map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      return '';
    }
  }

  // Chrome's CDP Input.dispatchMouseEvent has historically produced events with
  // pageX == screenX and pageY == screenY when the window is not fullscreen. At
  // screen offset (0, 0) with no scroll that is normal, so only flag it otherwise.
  function pointerLeakSuspected(ev, win) {
    if (!ev || typeof ev !== 'object') return false;
    const pageX = Number(ev.pageX);
    const pageY = Number(ev.pageY);
    const screenX = Number(ev.screenX);
    const screenY = Number(ev.screenY);
    if (![pageX, pageY, screenX, screenY].every(Number.isFinite)) return false;
    if (pageX !== screenX || pageY !== screenY) return false;
    const w = win || {};
    const offset = Math.abs(Number(w.screenX) || 0) > 0.5
      || Math.abs(Number(w.screenY) || 0) > 0.5
      || Math.abs(Number(w.scrollX) || 0) > 0.5
      || Math.abs(Number(w.scrollY) || 0) > 0.5;
    return offset;
  }

  const api = { cookieValue, hash8, pointerLeakSuspected };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.diag = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
