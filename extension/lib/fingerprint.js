// Compares what the page reports in JavaScript with what the browser sent over
// HTTP. A mismatch between User-Agent / Client Hints and navigator.* is a clear
// automation signal. Pure functions; loads as a classic browser script and as a
// CommonJS module for unit tests.
(function (root) {
  'use strict';

  function headerMap(headers) {
    const out = {};
    if (!headers || typeof headers !== 'object') return out;
    for (const [key, value] of Object.entries(headers)) out[String(key).toLowerCase()] = String(value);
    return out;
  }

  function parseBrandHeader(value) {
    const brands = [];
    if (typeof value !== 'string' || !value) return brands;
    const re = /"([^"]+)";v="([^"]*)"/g;
    let match;
    while ((match = re.exec(value))) brands.push(match[1]);
    return brands;
  }

  function parsePlatformHeader(value) {
    const match = /^\s*"([^"]*)"\s*$/.exec(String(value || ''));
    return match ? match[1] : String(value || '').trim();
  }

  function parseAcceptLanguageHeader(value) {
    if (typeof value !== 'string' || !value) return [];
    return value.split(',').map((part) => part.split(';')[0].trim()).filter(Boolean);
  }

  function compare(snapshot, headers) {
    const s = snapshot || {};
    const h = headerMap(headers);
    const warnings = [];
    if (s.webdriver === true) warnings.push('navigator.webdriver is true');
    if (s.hasChrome === false && !s.isFirefox) warnings.push('window.chrome is missing');
    if (Array.isArray(s.languages) && s.languages.length === 0) warnings.push('navigator.languages is empty');
    if (s.visibility && s.visibility !== 'visible') warnings.push(`page visibility is ${s.visibility}`);
    if (s.focused === false) warnings.push('document.hasFocus() is false');

    const uaHeader = h['user-agent'];
    if (uaHeader && s.ua && uaHeader !== s.ua) {
      warnings.push('HTTP User-Agent differs from navigator.userAgent');
    }
    const brands = Array.isArray(s.brands) ? s.brands.filter(Boolean) : [];
    if (brands.some((brand) => /Android WebView/i.test(String(brand)))) {
      warnings.push('navigator.userAgentData brands contain Android WebView');
    }
    const chUa = h['sec-ch-ua'];
    if (chUa && brands.length > 0) {
      const headerBrands = parseBrandHeader(chUa).sort();
      const jsBrands = brands.map(String).sort();
      if (headerBrands.join('|') !== jsBrands.join('|')) {
        warnings.push('Sec-CH-UA header brands differ from navigator.userAgentData.brands');
      }
    }
    if (h['sec-ch-ua-mobile'] !== undefined && typeof s.mobile === 'boolean') {
      const expected = s.mobile ? '?1' : '?0';
      if (h['sec-ch-ua-mobile'].trim() !== expected) {
        warnings.push('Sec-CH-UA-Mobile differs from navigator.userAgentData.mobile');
      }
    }
    if (h['sec-ch-ua-platform'] && s.platform) {
      if (parsePlatformHeader(h['sec-ch-ua-platform']) !== String(s.platform)) {
        warnings.push('Sec-CH-UA-Platform differs from navigator.userAgentData.platform');
      }
    }
    const fullBrands = Array.isArray(s.fullBrands) ? s.fullBrands.filter(Boolean) : [];
    const chFull = h['sec-ch-ua-full-version-list'];
    if (chFull && fullBrands.length > 0) {
      const headerBrands = parseBrandHeader(chFull).sort();
      const jsBrands = fullBrands.map(String).sort();
      if (headerBrands.join('|') !== jsBrands.join('|')) {
        warnings.push('Sec-CH-UA-Full-Version-List brands differ from navigator.userAgentData.fullVersionList');
      }
    }
    if (h['sec-ch-ua-model'] !== undefined && s.model) {
      if (parsePlatformHeader(h['sec-ch-ua-model']) !== String(s.model)) {
        warnings.push('Sec-CH-UA-Model differs from navigator.userAgentData.model');
      }
    }
    if (h['sec-ch-ua-platform-version'] !== undefined && s.platformVersion) {
      if (parsePlatformHeader(h['sec-ch-ua-platform-version']) !== String(s.platformVersion)) {
        warnings.push('Sec-CH-UA-Platform-Version differs from navigator.userAgentData.platformVersion');
      }
    }
    if (h['sec-ch-ua-arch'] !== undefined && s.architecture !== undefined) {
      if (parsePlatformHeader(h['sec-ch-ua-arch']) !== String(s.architecture)) {
        warnings.push('Sec-CH-UA-Arch differs from navigator.userAgentData.architecture');
      }
    }
    if (h['sec-ch-ua-bitness'] !== undefined && s.bitness !== undefined) {
      if (parsePlatformHeader(h['sec-ch-ua-bitness']) !== String(s.bitness)) {
        warnings.push('Sec-CH-UA-Bitness differs from navigator.userAgentData.bitness');
      }
    }
    const acceptLanguage = h['accept-language'];
    if (acceptLanguage && s.language) {
      const tags = parseAcceptLanguageHeader(acceptLanguage);
      if (tags.length > 0 && tags[0].toLowerCase() !== String(s.language).toLowerCase()) {
        warnings.push('Accept-Language header differs from navigator.language');
      }
    }

    // Values faked in the page or with some CDP overrides (notably locale) do not
    // always reach Web Workers; compare the worker snapshot with the page.
    const w = s.worker;
    if (w && typeof w === 'object') {
      if (w.ua && s.ua && w.ua !== s.ua) warnings.push('Web Worker userAgent differs from the page');
      // s.platform is the Client-Hint platform ("Linux"/"Android"); the Worker sees
      // navigator.platform ("Linux x86_64"/"Linux armv8l"). Compare like with like.
      if (w.platform && s.navigatorPlatform && w.platform !== s.navigatorPlatform) {
        warnings.push('Web Worker platform differs from the page');
      }
      if (typeof w.hardwareConcurrency === 'number' && typeof s.hardwareConcurrency === 'number'
          && w.hardwareConcurrency !== s.hardwareConcurrency) {
        warnings.push('Web Worker hardwareConcurrency differs from the page');
      }
      if (w.language && s.language
          && String(w.language).toLowerCase() !== String(s.language).toLowerCase()) {
        warnings.push('Web Worker language differs from the page');
      }
      if (Array.isArray(w.languages) && Array.isArray(s.languages)
          && w.languages.join(',') !== s.languages.join(',')) {
        warnings.push('Web Worker languages differ from the page');
      }
      if (w.timezone && s.timezone && w.timezone !== s.timezone) {
        warnings.push('Web Worker timezone differs from the page');
      }
      if (w.locale && s.locale && w.locale !== s.locale) {
        warnings.push('Web Worker Intl locale differs from the page');
      }
    }

    // Window/screen geometry catches CDP viewport overrides and the debugger infobar
    // changing the viewport height.
    const inner = s.inner;
    const outer = s.outer;
    const screen = s.screen;
    if (outer && (outer.w === 0 || outer.h === 0)) {
      warnings.push('window.outerWidth or outerHeight is 0');
    }
    if (inner && outer) {
      if (outer.w && inner.w > outer.w) warnings.push('window.innerWidth is larger than outerWidth');
      if (outer.h && inner.h > outer.h) warnings.push('window.innerHeight is larger than outerHeight');
    }
    if (inner && screen && screen.w && screen.h) {
      if (inner.w > screen.w + 1) warnings.push('window.innerWidth is larger than the screen width');
      if (inner.h > screen.h + 1) warnings.push('window.innerHeight is larger than the screen height');
    }
    if (s.screen && typeof s.screen.dpr === 'number' && s.screen.dpr <= 0) {
      warnings.push('devicePixelRatio is not positive');
    }
    return warnings;
  }

  // Compare the page with the timezone/locale hints of the proxy route. CDP
  // emulation does not always update navigator.language or Web Workers.
  function compareRoute(snapshot, route) {
    const s = snapshot || {};
    const r = route || {};
    const warnings = [];
    if (r.timezone && s.timezone && s.timezone !== r.timezone) {
      warnings.push(`timezone ${s.timezone} differs from the route timezone ${r.timezone}`);
    }
    if (r.locale && s.language
        && String(s.language).toLowerCase() !== String(r.locale).toLowerCase()) {
      warnings.push(`navigator.language ${s.language} differs from the route language ${r.locale}`);
    }
    if (r.locale && s.locale
        && String(s.locale).toLowerCase() !== String(r.locale).toLowerCase()) {
      warnings.push(`Intl locale ${s.locale} differs from the route language ${r.locale}`);
    }
    return warnings;
  }

  function describe(snapshot) {
    const s = snapshot || {};
    const parts = [];
    if (s.timezone) parts.push(`timezone=${s.timezone}`);
    if (s.locale) parts.push(`locale=${s.locale}`);
    if (s.language) parts.push(`lang=${s.language}`);
    if (Array.isArray(s.languages) && s.languages.length) parts.push(`languages=${s.languages.join(',')}`);
    if (s.screen && typeof s.screen.w === 'number') {
      parts.push(`screen=${s.screen.w}x${s.screen.h}@${s.screen.dpr || 1}`);
    }
    if (s.inner && s.outer) {
      parts.push(`window=${s.inner.w}x${s.inner.h}/${s.outer.w}x${s.outer.h}`);
    }
    if (typeof s.maxTouchPoints === 'number') parts.push(`touch=${s.maxTouchPoints}`);
    if (typeof s.hardwareConcurrency === 'number') parts.push(`cores=${s.hardwareConcurrency}`);
    if (typeof s.plugins === 'number') parts.push(`plugins=${s.plugins}`);
    if (s.webgl && s.webgl.renderer) parts.push(`webgl=${String(s.webgl.renderer).slice(0, 60)}`);
    if (s.model) parts.push(`model=${s.model}`);
    if (s.platformVersion) parts.push(`platformVersion=${s.platformVersion}`);
    return parts.join(', ');
  }

  const api = { parseBrandHeader, parsePlatformHeader, parseAcceptLanguageHeader, compare, compareRoute, describe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.fingerprint = api;
})(typeof self !== 'undefined' ? self : globalThis);
