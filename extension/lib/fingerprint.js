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
    return warnings;
  }

  function describe(snapshot) {
    const s = snapshot || {};
    const parts = [];
    if (s.timezone) parts.push(`timezone=${s.timezone}`);
    if (s.language) parts.push(`lang=${s.language}`);
    if (Array.isArray(s.languages) && s.languages.length) parts.push(`languages=${s.languages.join(',')}`);
    if (s.screen && typeof s.screen.w === 'number') {
      parts.push(`screen=${s.screen.w}x${s.screen.h}@${s.screen.dpr || 1}`);
    }
    if (typeof s.maxTouchPoints === 'number') parts.push(`touch=${s.maxTouchPoints}`);
    if (typeof s.hardwareConcurrency === 'number') parts.push(`cores=${s.hardwareConcurrency}`);
    if (typeof s.plugins === 'number') parts.push(`plugins=${s.plugins}`);
    if (s.webgl && s.webgl.renderer) parts.push(`webgl=${String(s.webgl.renderer).slice(0, 60)}`);
    if (s.model) parts.push(`model=${s.model}`);
    if (s.platformVersion) parts.push(`platformVersion=${s.platformVersion}`);
    return parts.join(', ');
  }

  const api = { parseBrandHeader, parsePlatformHeader, compare, describe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.fingerprint = api;
})(typeof self !== 'undefined' ? self : globalThis);
