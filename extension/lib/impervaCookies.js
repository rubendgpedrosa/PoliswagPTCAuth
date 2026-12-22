// Keeps only the bot-check cookies and localStorage state (Imperva / reese84) of a
// route after a good login, so the next login on that route returns as a known
// visitor with the same browser-side state. PTC's own session cookies are never
// kept. Pure logic; the browser cookie API lives in control.js. Loads as a classic
// browser script and as a CommonJS module.
(function (root) {
  'use strict';

  const PREFIXES = [
    'visid_incap_', 'incap_ses_', 'incap_', 'nlbi_', 'reese84',
    '___utmvc', '__utmvc', 'x-d-token',
  ];
  // Only the Imperva reese84 sensor token is kept from page storage; never PTC
  // session or account data.
  const STORAGE_KEYS = ['reese84'];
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

  function pickStorage(values) {
    if (!values || typeof values !== 'object') return {};
    const out = {};
    for (const key of STORAGE_KEYS) {
      if (typeof values[key] === 'string' && values[key].length > 0) out[key] = values[key];
    }
    return out;
  }

  function signature(cookies) {
    return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).sort().join(';');
  }

  function storageSignature(storage) {
    return Object.keys(storage).sort().map((key) => `${key}=${storage[key]}`).join('\n');
  }

  function emptyState() {
    return { cookies: [], storage: {} };
  }

  function createJar() {
    const byRoute = new Map();
    return {
      /** The cookies and storage to restore for this route; counts as one use. */
      take(route, now = Date.now()) {
        const entry = byRoute.get(route);
        if (!entry) return emptyState();
        if (now - entry.savedAt > MAX_AGE_MS || entry.uses >= MAX_USES) {
          byRoute.delete(route);
          return emptyState();
        }
        const live = entry.cookies.filter((cookie) =>
          typeof cookie.expirationDate !== 'number' || cookie.expirationDate * 1000 > now
        );
        if (live.length === 0) {
          byRoute.delete(route);
          return emptyState();
        }
        entry.uses += 1;
        return {
          cookies: live.map((cookie) => ({ ...cookie })),
          storage: { ...entry.storage },
        };
      },
      /** Keep a route's cookies only after a successful login; any other result drops them. */
      record(route, success, cookies, storage, now = Date.now()) {
        const picked = success ? pickCookies(cookies) : [];
        const keptStorage = success ? pickStorage(storage) : {};
        if (picked.length === 0) {
          byRoute.delete(route);
          return;
        }
        const old = byRoute.get(route);
        if (old && signature(old.cookies) === signature(picked)
            && storageSignature(old.storage) === storageSignature(keptStorage)) {
          byRoute.set(route, { cookies: picked, storage: keptStorage, savedAt: old.savedAt, uses: old.uses });
        } else {
          byRoute.set(route, { cookies: picked, storage: keptStorage, savedAt: now, uses: 0 });
        }
      },
      /** True when this route has a non-expired entry that has uses left. */
      hasFresh(route, now = Date.now()) {
        const entry = byRoute.get(route);
        if (!entry) return false;
        if (now - entry.savedAt > MAX_AGE_MS || entry.uses >= MAX_USES) return false;
        return entry.cookies.some((cookie) =>
          typeof cookie.expirationDate !== 'number' || cookie.expirationDate * 1000 > now
        );
      },
      clear() { byRoute.clear(); },
    };
  }

  const api = {
    PREFIXES, STORAGE_KEYS, MAX_USES, MAX_AGE_MS, isImperva,
    pickFromHeader, pickCookies, pickStorage, createJar,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.impervaCookies = api;
})(typeof self !== 'undefined' ? self : globalThis);
