'use strict';

const test = require('node:test');
const assert = require('node:assert');
const audit = require('../lib/browserAudit');

test('audit flags webdriver, synthetic input, and WebView UA markers', () => {
  const warnings = audit.audit({
    webdriver: true,
    isFirefox: false,
    trustedInput: false,
    manualLogin: false,
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP; wv) Chrome/126',
  });
  assert.ok(warnings.some((w) => w.includes('webdriver')));
  assert.ok(warnings.some((w) => w.includes('trusted input is off')));
  assert.ok(warnings.some((w) => w.includes('WebView marker')));
});

test('audit accepts a clean Chrome with trusted input', () => {
  assert.deepStrictEqual(audit.audit({
    webdriver: false,
    isFirefox: false,
    canTrustInput: true,
    trustedInput: true,
    manualLogin: false,
    ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36',
  }), []);
});

test('describe names the relevant settings', () => {
  const line = audit.describe({
    isFirefox: true, incognitoMode: false, trustedInput: false, manualLogin: true, reuseImpervaCookies: true,
  });
  assert.match(line, /firefox/);
  assert.match(line, /manual on/);
  assert.match(line, /cookies reuse on/);
  assert.match(line, /os input off/);
  assert.match(line, /persistent profile off/);
});

test('OS-level input counts as trusted and does not warn when CDP input is off', () => {
  assert.deepStrictEqual(audit.audit({
    webdriver: false,
    isFirefox: false,
    canTrustInput: true,
    trustedInput: false,
    osInput: true,
    manualLogin: false,
    ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36',
  }), []);
});
