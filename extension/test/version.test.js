const test = require('node:test');
const assert = require('node:assert');
const { parseVersion, isNewer } = require('../lib/version');

test('isNewer compares numbers, not text', () => {
  assert.strictEqual(isNewer('1.2.0', '1.1.1'), true);
  assert.strictEqual(isNewer('1.10.0', '1.9.9'), true);
  assert.strictEqual(isNewer('2.0', '1.9.9'), true);
  assert.strictEqual(isNewer('v1.2.0', '1.1.1'), true);
  assert.strictEqual(isNewer('1.1.1', '1.1.1'), false);
  assert.strictEqual(isNewer('1.1.0', '1.1.1'), false);
  assert.strictEqual(isNewer('1.2.0-beta', '1.2.0'), false);
});

test('text that is not a version is never newer', () => {
  assert.strictEqual(isNewer('Poliswag Passport', '1.0.0'), false);
  assert.strictEqual(isNewer('', '1.0.0'), false);
  assert.strictEqual(isNewer(undefined, '1.0.0'), false);
  assert.strictEqual(isNewer('1.2.0', null), false);
  assert.strictEqual(isNewer('1.2.3.4', '1.0.0'), false);
  assert.strictEqual(parseVersion('1.x'), null);
});

test('parseVersion fills in missing parts', () => {
  assert.deepStrictEqual(parseVersion('2'), [2, 0, 0]);
  assert.deepStrictEqual(parseVersion('v1.2'), [1, 2, 0]);
});
