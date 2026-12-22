// Pure scheduling for the optional background bot-check cookie warmer. The browser
// side lives in control.js: it opens a private background window on the next route
// that has no fresh Imperva state, waits for the page, and records the cookies and
// reese84 storage in the per-route jar. Routes that fail warming cool down so a bad
// proxy is not hammered.
//
// Loads as a classic browser script (globalThis.warmPool) and as CommonJS.
(function (root) {
  'use strict';

  const DEFAULT_COOLDOWN_MS = 5 * 60_000;
  const DEFAULT_SETTLE_MS = 9_000;

  function createPlanner(options = {}) {
    const cooldownMs = Number.isFinite(options.cooldownMs) && options.cooldownMs >= 0
      ? options.cooldownMs : DEFAULT_COOLDOWN_MS;
    const coolUntil = new Map();
    let cursor = 0;

    // Returns {index, key, route} for the next route that has no fresh state and is
    // not cooling after a failed warm, or null when every route is fresh/cooling.
    function pick(routes, keyOf, hasFresh, now = Date.now()) {
      if (!Array.isArray(routes) || routes.length === 0) return null;
      const start = ((cursor % routes.length) + routes.length) % routes.length;
      for (let step = 0; step < routes.length; step += 1) {
        const index = (start + step) % routes.length;
        const route = routes[index];
        const key = keyOf ? keyOf(route) : String(route);
        if (hasFresh && hasFresh(key, now)) continue;
        if ((coolUntil.get(key) || 0) > now) continue;
        cursor = (index + 1) % routes.length;
        return { index, key, route };
      }
      return null;
    }

    function ok(key) {
      coolUntil.delete(key);
    }

    function failed(key, now = Date.now()) {
      coolUntil.set(key, now + cooldownMs);
    }

    function cooling(key, now = Date.now()) {
      return (coolUntil.get(key) || 0) > now;
    }

    function clear() {
      coolUntil.clear();
      cursor = 0;
    }

    return { pick, ok, failed, cooling, clear, cooldownMs };
  }

  const api = { DEFAULT_COOLDOWN_MS, DEFAULT_SETTLE_MS, createPlanner };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.warmPool = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
