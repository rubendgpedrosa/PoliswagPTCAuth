'use strict';

const test = require('node:test');
const assert = require('node:assert');
const pm = require('../lib/profileMode');

test('incognito is the default when allowed', () => {
  assert.deepStrictEqual(pm.plan({ incognitoAllowed: true }), {
    mode: 'incognito',
    incognito: true,
    wipeSiteData: false,
    clearCookiesFirst: false,
  });
});

test('normal-fresh is the fallback without incognito access', () => {
  assert.deepStrictEqual(pm.plan({ incognitoAllowed: false }), {
    mode: 'normal-fresh',
    incognito: false,
    wipeSiteData: true,
    clearCookiesFirst: false,
  });
});

test('persistent profile opts into the normal window even when incognito is allowed', () => {
  const plan = pm.plan({ persistentProfile: true, incognitoAllowed: true });
  assert.deepStrictEqual(plan, {
    mode: 'persistent',
    incognito: false,
    wipeSiteData: false,
    clearCookiesFirst: true,
  });
  assert.match(pm.describe(plan), /persistent/);
  assert.match(pm.describe(pm.plan({ incognitoAllowed: true })), /private/);
});
