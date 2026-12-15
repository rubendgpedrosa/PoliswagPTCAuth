// Keeps only the bot-check cookies (Imperva / reese84) of a route after a good
// login, so the next login on that route returns as a known visitor. PTC's own
// session cookies are never kept. Pure logic; the browser cookie API lives in
// control.js. Loads as a classic browser script and as a CommonJS module.
(function (root) {
  'use strict';

  const PREFIXES = ['visid_incap_', 'incap_ses_', 'nlbi_', 'reese84'];
  const MAX_USES = 20;
  const MAX_AGE_MS = 30 * 60_000;

  function isImperva(name) {
    if (typeof name !== 'string') return false;
    return PREFIXES.some((prefix) => name === prefix || name.startsWith(prefix));
  }

  function pickFromHeader(header) {
    if (typeof header !== 'string' || header.length === 0) return [];
    return header.split(';').map((part) => part.trim())
      .filter((pair) => pair.includes('='))
      .filter((pair) => isImperva(pair.slice(0, pair.indexOf('='))));
  }

  function pickCookies(cookies) {
    if (!Array.isArray(cookies)) return [];
    return cookies
      .filter((cookie) => cookie && isImperva(cookie.name) && typeof cookie.value === 'string')
      .map((cookie) => {
        const copy = {
          name: cookie.name,
          value: cookie.value,
          domain: cookie.domain,
          path: cookie.path || '/',
          secure: cookie.secure !== false,
          httpOnly: cookie.httpOnly === true,
        };
        if (cookie.sameSite) copy.sameSite = cookie.sameSite;
        if (typeof cookie.expirationDate === 'number') copy.expirationDate = cookie.expirationDate;
        if (cookie.hostOnly !== undefined) copy.hostOnly = cookie.hostOnly === true;
        return copy;
      });
  }

  function signature(cookies) {
    return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).sort().join(';');
  }

  function createJar() {
    const byRoute = new Map();
    return {
      /** The cookies to restore for this route, or []; counts as one use. */
      take(route, now = Date.now()) {
        const entry = byRoute.get(route);
        if (!entry) return [];
        if (now - entry.savedAt > MAX_AGE_MS || entry.uses >= MAX_USES) {
          byRoute.delete(route);
          return [];
        }
        const live = entry.cookies.filter((cookie) =>
          typeof cookie.expirationDate !== 'number' || cookie.expirationDate * 1000 > now
        );
        if (live.length === 0) {
          byRoute.delete(route);
          return [];
        }
        entry.uses += 1;
        return live.map((cookie) => ({ ...cookie }));
      },
      /** Keep a route's cookies only after a successful login; any other result drops them. */
      record(route, success, cookies, now = Date.now()) {
        const picked = success ? pickCookies(cookies) : [];
        if (picked.length === 0) {
          byRoute.delete(route);
          return;
        }
        const old = byRoute.get(route);
        if (old && signature(old.cookies) === signature(picked)) {
          byRoute.set(route, { cookies: picked, savedAt: old.savedAt, uses: old.uses });
        } else {
          byRoute.set(route, { cookies: picked, savedAt: now, uses: 0 });
        }
      },
      clear() { byRoute.clear(); },
    };
  }

  const api = { PREFIXES, MAX_USES, MAX_AGE_MS, isImperva, pickFromHeader, pickCookies, createJar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.impervaCookies = api;
})(typeof self !== 'undefined' ? self : globalThis);
