'use strict';
const test = require('node:test');
const assert = require('node:assert');
const diag = require('../lib/diag.js');

test('cookieValue finds a cookie among many', () => {
  const header = 'visid_incap_1=abc; _csrf=token-123; nlbi_2=xyz';
  assert.strictEqual(diag.cookieValue(header, '_csrf'), 'token-123');
});

test('cookieValue handles the first cookie, no spaces and empty values', () => {
  assert.strictEqual(diag.cookieValue('_csrf=first; a=1', '_csrf'), 'first');
  assert.strictEqual(diag.cookieValue('a=1;_csrf=second;b=2', '_csrf'), 'second');
  assert.strictEqual(diag.cookieValue('_csrf=; a=1', '_csrf'), '');
});

test('cookieValue does not match a prefix of another name', () => {
  const header = 'x_csrf=wrong; csrfx=wrong; _csrf=right';
  assert.strictEqual(diag.cookieValue(header, '_csrf'), 'right');
});

test('cookieValue returns empty for missing input', () => {
  assert.strictEqual(diag.cookieValue('', '_csrf'), '');
  assert.strictEqual(diag.cookieValue(null, '_csrf'), '');
  assert.strictEqual(diag.cookieValue('a=1', '_csrf'), '');
});

test('hash8 is stable, short and hex', async () => {
  const a = await diag.hash8('token-123');
  const b = await diag.hash8('token-123');
  assert.strictEqual(a, b);
  assert.match(a, /^[0-9a-f]{8}$/);
});

test('hash8 separates different tokens', async () => {
  const a = await diag.hash8('token-123');
  const b = await diag.hash8('token-124');
  assert.notStrictEqual(a, b);
});

test('hash8 handles non-ASCII text', async () => {
  const h = await diag.hash8('ãçê-密码');
  assert.match(h, /^[0-9a-f]{8}$/);
});
