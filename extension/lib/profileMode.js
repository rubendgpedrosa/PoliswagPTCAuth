// Pure decision for which browser profile a login uses.
//
//   incognito     - private window, clean profile (default when allowed)
//   normal-fresh  - normal profile, PTC site data wiped before each login
//                   (fallback when incognito is not allowed)
//   persistent    - normal profile, PTC cookies cleared before/after each login
//                   but page storage/cache and the shared browser profile persist
//                   (explicit opt-in; accounts can be linked by the shared profile)
//
// Loads as a classic browser script (globalThis.profileMode) and as CommonJS.
(function (root) {
  'use strict';

  const MODES = Object.freeze({
    INCOGNITO: 'incognito',
    NORMAL_FRESH: 'normal-fresh',
    PERSISTENT: 'persistent',
  });

  function plan(options = {}) {
    if (options.persistentProfile === true) {
      return {
        mode: MODES.PERSISTENT,
        incognito: false,
        wipeSiteData: false,
        clearCookiesFirst: true,
      };
    }
    if (options.incognitoAllowed === true) {
      return {
        mode: MODES.INCOGNITO,
        incognito: true,
        wipeSiteData: false,
        clearCookiesFirst: false,
      };
    }
    return {
      mode: MODES.NORMAL_FRESH,
      incognito: false,
      wipeSiteData: true,
      clearCookiesFirst: false,
    };
  }

  function describe(planValue) {
    const mode = planValue && planValue.mode;
    if (mode === MODES.PERSISTENT) return 'persistent normal profile';
    if (mode === MODES.INCOGNITO) return 'private profile';
    return 'normal profile (site data cleared)';
  }

  const api = { MODES, plan, describe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.profileMode = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
