// Pure version comparison. Loads both as a classic browser script (sets
// globalThis.versionLogic) and as a CommonJS module (module.exports) for unit tests.
//
// The extension never asks the internet which version is newest: the helper checks
// once a day and tells its workers in an "info" message.
(function (root) {
  'use strict';

  const RELEASES_URL = 'https://github.com/rubendgpedrosa/PoliswagPTCAuth/releases/latest';

  // "1.2.3" as numbers; a leading "v" and anything after "-" or "+" are ignored.
  // Returns null for text that is not a version.
  function parseVersion(text) {
    if (typeof text !== 'string') return null;
    const core = text.trim().replace(/^v/, '').split(/[-+]/)[0];
    if (core === '') return null;
    const fields = core.split('.');
    if (fields.length > 3) return null;
    const numbers = [];
    for (const field of fields) {
      if (!/^\d+$/.test(field)) return null;
      numbers.push(Number(field));
    }
    while (numbers.length < 3) numbers.push(0);
    return numbers;
  }

  // True when candidate is a later version than current. Text that is not a version
  // is never newer, so a bad answer cannot raise a false alarm.
  function isNewer(candidate, current) {
    const a = parseVersion(candidate);
    const b = parseVersion(current);
    if (!a || !b) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return false;
  }

  const api = { parseVersion, isNewer, RELEASES_URL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.versionLogic = api;
})(typeof self !== 'undefined' ? self : globalThis);
