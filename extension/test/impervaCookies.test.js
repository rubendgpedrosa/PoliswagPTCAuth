'use strict';

const test = require('node:test');
const assert = require('node:assert');
const ic = require('../lib/impervaCookies');

const COOKIES = [
  { name: 'visid_incap_1', value: 'a', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
  { name: '_csrf', value: 'x', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
  { name: 'incap_ses_2_1', value: 'b', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
  { name: 'reese84', value: 'r', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
  { name: '___utmvc', value: 'u', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
  { name: 'x-d-token', value: 't', domain: 'access.pokemon.com', path: '/', secure: true, httpOnly: true },
];
const STORAGE = { reese84: 'stored-token', csrf: 'must-not-be-kept' };

test('pickCookies keeps only bot-check cookies and preserves attributes', () => {
  const picked = ic.pickCookies(COOKIES);
  assert.deepStrictEqual(
    picked.map((c) => c.name),
    ['visid_incap_1', 'incap_ses_2_1', 'reese84', '___utmvc', 'x-d-token']
  );
  assert.strictEqual(picked[0].httpOnly, true);
  assert.strictEqual(picked[0].secure, true);
});

test('pickFromHeader matches Android behavior', () => {
  assert.deepStrictEqual(
    ic.pickFromHeader('visid_incap_1=a; _csrf=x; incap_ses_2_1=b; reese84=r; ___utmvc=u; x-d-token=t'),
    ['visid_incap_1=a', 'incap_ses_2_1=b', 'reese84=r', '___utmvc=u', 'x-d-token=t']
  );
});

test('pickStorage keeps only the Imperva reese84 token', () => {
  assert.deepStrictEqual(ic.pickStorage(STORAGE), { reese84: 'stored-token' });
  assert.deepStrictEqual(ic.pickStorage({ reese84: '' }), {});
  assert.deepStrictEqual(ic.pickStorage(null), {});
});

test('jar keeps cookies after success and drops them on failure', () => {
  const jar = ic.createJar();
  jar.record('route', true, COOKIES, STORAGE, 0);
  const state = jar.take('route', 1);
  assert.strictEqual(state.cookies.length, 5);
  assert.deepStrictEqual(state.storage, { reese84: 'stored-token' });
  jar.record('route', false, COOKIES, STORAGE, 2);
  const empty = jar.take('route', 3);
  assert.deepStrictEqual(empty.cookies, []);
  assert.deepStrictEqual(empty.storage, {});
});

test('jar expires by age, uses, and cookie expiry', () => {
  const jar = ic.createJar();
  jar.record('route', true, COOKIES, STORAGE, 0);
  assert.deepStrictEqual(jar.take('route', ic.MAX_AGE_MS + 1).cookies, []);
  jar.record('route', true, COOKIES, STORAGE, 0);
  for (let i = 0; i < ic.MAX_USES; i++) {
    assert.strictEqual(jar.take('route', 1).cookies.length, 5);
    jar.record('route', true, COOKIES, STORAGE, 1);
  }
  assert.deepStrictEqual(jar.take('route', 1).cookies, []);
  const expiring = [{ ...COOKIES[0], expirationDate: 1 }];
  jar.record('exp', true, expiring, {}, 0);
  assert.deepStrictEqual(jar.take('exp', 5000).cookies, []);
});

test('jar routes are separate', () => {
  const jar = ic.createJar();
  jar.record('a', true, COOKIES, STORAGE, 0);
  const empty = jar.take('b', 1);
  assert.deepStrictEqual(empty.cookies, []);
  assert.deepStrictEqual(empty.storage, {});
});

test('jar reports whether a route has a fresh entry without consuming it', () => {
  const jar = ic.createJar();
  assert.strictEqual(jar.hasFresh('route', 0), false);
  jar.record('route', true, COOKIES, STORAGE, 0);
  assert.strictEqual(jar.hasFresh('route', 1), true);
  assert.strictEqual(jar.take('route', 1).cookies.length, 5);
  assert.strictEqual(jar.hasFresh('route', ic.MAX_AGE_MS + 1), false);
  assert.strictEqual(jar.hasFresh('other', 1), false);
  const expiring = [{ ...COOKIES[0], expirationDate: 1 }];
  jar.record('exp', true, expiring, {}, 0);
  assert.strictEqual(jar.hasFresh('exp', 5000), false);
});
