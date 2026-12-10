// Pure page logic. Loads both as a classic browser script (sets globalThis.pageLogic)
// and as a CommonJS module (module.exports) for unit tests.
(function (root) {
  'use strict';

  function extractLoginCode(html) {
    if (typeof html !== 'string') return null;
    // PTC embeds the code as pokemongo://state=<state>,code=<code> inside HTML.
    // Stop each value at the first delimiter (quote, whitespace, tag, &, comma, #, or end) so
    // this works whether the URL sits in a single- or double-quoted attribute.
    const m = html.match(/pokemongo:\/\/state=[^,'"\s<]*,code=([^'"\s<&,#]+)/);
    if (!m || !m[1]) return null;
    let code = m[1];
    try { code = decodeURIComponent(code); } catch {}
    return code;
  }

  // Wording of a bot-check page that a person can solve. Several wordings carry none of
  // the others. A hard block ("Error 15", "Access denied") is not here: nobody can solve
  // it, so it stays unknown and the login times out without calling a person.
  const CHALLENGE_MARKERS = [
    'pardon our interruption',
    'request unsuccessful',
    'incapsula incident',
    'incident id',
    'please verify you are a human',
    'checking your browser',
    'browsing activity seemed unusual',
    'bot protection',
    'we apologize for the interruption',
  ];

  function classifyPage(html, visibleText) {
    const h = typeof html === 'string' ? html : '';
    const low = h.toLowerCase();
    const text = typeof visibleText === 'string' ? visibleText.toLowerCase() : low;
    if (extractLoginCode(h)) return 'success';
    if (CHALLENGE_MARKERS.some((marker) => text.includes(marker))) return 'challenge';
    if (text.includes('your username or password is incorrect')) return 'invalid';
    if (text.includes('your account has been disabled')) return 'invalid';
    if (text.includes('unable to log you in to this account')) return 'banned';
    if (low.includes('allow_submit')) return 'consent';
    if (low.includes('name="password"') || low.includes("name='password'") || low.includes('type="password"')) return 'login';
    return 'unknown';
  }

  const api = { extractLoginCode, classifyPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.pageLogic = api;
})(typeof self !== 'undefined' ? self : globalThis);
