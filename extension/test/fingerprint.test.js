'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fp = require('../lib/fingerprint');

const SNAP = {
  ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
  brands: ['Chromium', 'Google Chrome', 'Not_A Brand'],
  mobile: false,
  platform: 'Linux',
  navigatorPlatform: 'Linux x86_64',
  webdriver: false,
  hasChrome: true,
  languages: ['en-US', 'en'],
  language: 'en-US',
  timezone: 'Europe/Lisbon',
  visibility: 'visible',
  focused: true,
  screen: { w: 1920, h: 1080, dpr: 1 },
  fullBrands: ['Chromium', 'Google Chrome', 'Not_A Brand'],
  model: '',
  platformVersion: '14.0.0',
  architecture: '',
  bitness: '',
};

const HEADERS = {
  'user-agent': SNAP.ua,
  'sec-ch-ua': '"Chromium";v="131", "Google Chrome";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Linux"',
};

test('compare accepts matching headers and a clean snapshot', () => {
  assert.deepStrictEqual(fp.compare(SNAP, HEADERS), []);
});

test('compare flags high-entropy Client Hints mismatches when sent', () => {
  const warnings = fp.compare(SNAP, {
    ...HEADERS,
    'sec-ch-ua-full-version-list': '"Android WebView";v="126", "Chromium";v="126"',
    'sec-ch-ua-platform-version': '"13.0.0"',
    'sec-ch-ua-arch': '"arm"',
    'sec-ch-ua-bitness': '"64"',
  });
  assert.ok(warnings.some((w) => w.includes('Full-Version-List')));
  assert.ok(warnings.some((w) => w.includes('Platform-Version')));
  assert.ok(warnings.some((w) => w.includes('Sec-CH-UA-Arch')));
  assert.ok(warnings.some((w) => w.includes('Sec-CH-UA-Bitness')));
});

test('compare flags UA, Client Hints, webdriver, and visibility mismatches', () => {
  const warnings = fp.compare(
    { ...SNAP, webdriver: true, hasChrome: false, visibility: 'hidden', focused: false },
    {
      ...HEADERS,
      'user-agent': 'Mozilla/5.0 SomethingElse',
      'sec-ch-ua': '"Chromium";v="131", "Android WebView";v="131"',
      'sec-ch-ua-mobile': '?1',
      'sec-ch-ua-platform': '"Android"',
    }
  );
  assert.ok(warnings.some((w) => w.includes('webdriver')));
  assert.ok(warnings.some((w) => w.includes('window.chrome')));
  assert.ok(warnings.some((w) => w.includes('visibility')));
  assert.ok(warnings.some((w) => w.includes('hasFocus')));
  assert.ok(warnings.some((w) => w.includes('User-Agent differs')));
  assert.ok(warnings.some((w) => w.includes('Sec-CH-UA header brands')));
  assert.ok(warnings.some((w) => w.includes('Sec-CH-UA-Mobile')));
  assert.ok(warnings.some((w) => w.includes('Sec-CH-UA-Platform')));
});

test('parse helpers read header values', () => {
  assert.deepStrictEqual(fp.parseBrandHeader('"A";v="1", "B";v="2"'), ['A', 'B']);
  assert.strictEqual(fp.parsePlatformHeader('"Android"'), 'Android');
});

test('describe summarizes the fingerprint', () => {
  const line = fp.describe(SNAP);
  assert.match(line, /timezone=Europe\/Lisbon/);
  assert.match(line, /screen=1920x1080/);
});

test('parseAcceptLanguageHeader reads the language tags', () => {
  assert.deepStrictEqual(fp.parseAcceptLanguageHeader('en-GB,en;q=0.9'), ['en-GB', 'en']);
  assert.deepStrictEqual(fp.parseAcceptLanguageHeader(''), []);
});

test('compare flags Accept-Language, worker, and geometry mismatches', () => {
  const warnings = fp.compare(
    {
      ...SNAP,
      locale: 'en-GB',
      acceptLanguage: 'de-DE,de;q=0.9',
      worker: {
        ua: 'Mozilla/5.0 SomethingElse',
        platform: 'Win32',
        hardwareConcurrency: 4,
        language: 'de-DE',
        languages: ['de-DE'],
        timezone: 'America/New_York',
        locale: 'de-DE',
      },
      hardwareConcurrency: 8,
      inner: { w: 1200, h: 900 },
      outer: { w: 1100, h: 800 },
      screen: { w: 1000, h: 700, dpr: 0 },
    },
    { ...HEADERS, 'accept-language': 'de-DE,de;q=0.9' }
  );
  assert.ok(warnings.some((w) => w.includes('Accept-Language header differs')));
  assert.ok(warnings.some((w) => w.includes('Web Worker userAgent differs')));
  assert.ok(warnings.some((w) => w.includes('Web Worker platform differs')));
  assert.ok(warnings.some((w) => w.includes('Web Worker hardwareConcurrency differs')));
  assert.ok(warnings.some((w) => w.includes('Web Worker language differs')));
  assert.ok(warnings.some((w) => w.includes('Web Worker languages differ')));
  assert.ok(warnings.some((w) => w.includes('Web Worker timezone differs')));
  assert.ok(warnings.some((w) => w.includes('Web Worker Intl locale differs')));
  assert.ok(warnings.some((w) => w.includes('innerWidth is larger than outerWidth')));
  assert.ok(warnings.some((w) => w.includes('innerHeight is larger than the screen height')));
  assert.ok(warnings.some((w) => w.includes('devicePixelRatio')));
});

test('compare accepts matching Accept-Language, worker, and geometry values', () => {
  const warnings = fp.compare(
    {
      ...SNAP,
      locale: 'en-US',
      worker: {
        ua: SNAP.ua, platform: SNAP.navigatorPlatform, hardwareConcurrency: 8,
        language: 'en-US', languages: ['en-US', 'en'], timezone: 'Europe/Lisbon', locale: 'en-US',
      },
      hardwareConcurrency: 8,
      inner: { w: 1200, h: 900 },
      outer: { w: 1400, h: 1000 },
      screen: { w: 1920, h: 1080, dpr: 1 },
    },
    { ...HEADERS, 'accept-language': 'en-US,en;q=0.9' }
  );
  assert.deepStrictEqual(warnings, []);
});

test('compareRoute flags timezone and language mismatches against proxy hints', () => {
  const warnings = fp.compareRoute(
    { ...SNAP, timezone: 'Europe/Lisbon', language: 'en-US', locale: 'en-US' },
    { timezone: 'Europe/London', locale: 'en-GB' }
  );
  assert.ok(warnings.some((w) => w.includes('route timezone')));
  assert.ok(warnings.some((w) => w.includes('navigator.language')));
  assert.ok(warnings.some((w) => w.includes('Intl locale')));
  assert.deepStrictEqual(fp.compareRoute({ ...SNAP }, null), []);
});
