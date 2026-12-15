'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fp = require('../lib/fingerprint');

const SNAP = {
  ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
  brands: ['Chromium', 'Google Chrome', 'Not_A Brand'],
  mobile: false,
  platform: 'Linux',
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
