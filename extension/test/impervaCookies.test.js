'use strict';

const test = require('node:test');
const assert = require('node:assert');
const ic = require('../lib/impervaCookies');

const COOKIES = [
  { name: 'visid_incap_1', value: 'a', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
  { name: '_csrf', value: 'x', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
  { name: 'incap_ses_2_1', value: 'b', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
  { name: 'reese84', value: 'r', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
];

test('pickCookies keeps only bot-check cookies and preserves attributes', () => {
  const picked = ic.pickCookies(COOKIES);
  assert.deepStrictEqual(picked.map((c) => c.name), ['visid_incap_1', 'incap_ses_2_1', 'reese84']);
  assert.strictEqual(picked[0].httpOnly, true);
  assert.strictEqual(picked[0].secure, true);
});

test('pickFromHeader matches Android behavior', () => {
  assert.deepStrictEqual(
    ic.pickFromHeader('visid_incap_1=a; _csrf=x; incap_ses_2_1=b; reese84=r'),
    ['visid_incap_1=a', 'incap_ses_2_1=b', 'reese84=r']
  );
});

test('jar keeps cookies after success and drops them on failure', () => {
  const jar = ic.createJar();
  jar.record('route', true, COOKIES, 0);
  assert.strictEqual(jar.take('route', 1).length, 3);
  jar.record('route', false, COOKIES, 2);
  assert.deepStrictEqual(jar.take('route', 3), []);
});

test('jar expires by age, uses, and cookie expiry', () => {
  const jar = ic.createJar();
  jar.record('route', true, COOKIES, 0);
  assert.deepStrictEqual(jar.take('route', ic.MAX_AGE_MS + 1), []);
  jar.record('route', true, COOKIES, 0);
  for (let i = 0; i < ic.MAX_USES; i++) {
    assert.strictEqual(jar.take('route', 1).length, 3);
    jar.record('route', true, COOKIES, 1);
  }
  assert.deepStrictEqual(jar.take('route', 1), []);
  const expiring = [{ ...COOKIES[0], expirationDate: 1 }];
  jar.record('exp', true, expiring, 0);
  assert.deepStrictEqual(jar.take('exp', 5000), []);
});

test('jar routes are separate', () => {
  const jar = ic.createJar();
  jar.record('a', true, COOKIES, 0);
  assert.deepStrictEqual(jar.take('b', 1), []);
});
