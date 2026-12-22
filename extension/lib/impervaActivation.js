// Gated Error 15 activation helper. On a live PTC Error 15 page the browser may or
// may not have requested Imperva's same-origin /_Incapsula_Resource script. When
// the opt-in setting is on, this plans one request for that exact script before the
// existing single Error 15 reload. It never invents a URL or touches other hosts.
//
// Loads as a classic browser script (globalThis.impervaActivation) and as CommonJS.
(function (root) {
  'use strict';

  function pageLogic() {
    if (typeof globalThis !== 'undefined' && globalThis.pageLogic) return globalThis.pageLogic;
    if (typeof require === 'function') {
      try { return require('./pageLogic.js'); } catch {}
    }
    return null;
  }

  function planActivation(input) {
    const options = input || {};
    if (!options.enabled) return { activate: false, reason: 'disabled' };
    if (String(options.errorCode) !== '15') return { activate: false, reason: 'not-error-15' };
    if (options.resourceSeen === true) return { activate: false, reason: 'resource-already-requested' };
    const pl = pageLogic();
    if (!pl || typeof pl.normalizeImpervaResourceUrl !== 'function'
        || typeof pl.findImpervaResource !== 'function') {
      return { activate: false, reason: 'page logic unavailable' };
    }
    const base = options.url || 'https://access.pokemon.com/';
    let resource = pl.normalizeImpervaResourceUrl(options.resourceUrl, base);
    if (!resource) resource = pl.findImpervaResource(options.html, base);
    if (!resource) return { activate: false, reason: 'no /_Incapsula_Resource reference' };
    return { activate: true, resource };
  }

  function reasonText(reason) {
    switch (reason) {
      case 'resource-already-requested': return 'the page already requested it';
      case 'no /_Incapsula_Resource reference': return 'the page did not reference /_Incapsula_Resource';
      case 'not-error-15': return 'not an Error 15 page';
      case 'disabled': return 'setting is off';
      case 'page logic unavailable': return 'page logic is unavailable';
      default: return String(reason || 'skipped');
    }
  }

  const api = { planActivation, reasonText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.impervaActivation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
