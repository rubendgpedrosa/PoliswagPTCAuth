'use strict';

const test = require('node:test');
const assert = require('node:assert');
const warm = require('../lib/warmPool');

test('planner picks the next route without fresh state and rotates', () => {
  const planner = warm.createPlanner({ cooldownMs: 1000 });
  const routes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const keyOf = (r) => r.id;
  const fresh = new Set(['b']);
  const first = planner.pick(routes, keyOf, (key) => fresh.has(key), 0);
  assert.deepStrictEqual(first, { index: 0, key: 'a', route: routes[0] });
  fresh.add('a');
  const second = planner.pick(routes, keyOf, (key) => fresh.has(key), 0);
  assert.deepStrictEqual(second, { index: 2, key: 'c', route: routes[2] });
  fresh.add('c');
  assert.strictEqual(planner.pick(routes, keyOf, (key) => fresh.has(key), 0), null);
});

test('failed routes cool down and recover after the cooldown', () => {
  const planner = warm.createPlanner({ cooldownMs: 1000 });
  planner.failed('a', 100);
  assert.strictEqual(planner.cooling('a', 500), true);
  assert.strictEqual(planner.cooling('a', 1100), false);
  const routes = ['a', 'b'];
  assert.deepStrictEqual(planner.pick(routes, (r) => r, () => false, 500), {
    index: 1, key: 'b', route: 'b',
  });
  planner.ok('a');
  assert.strictEqual(planner.cooling('a', 500), false);
  planner.clear();
  assert.strictEqual(planner.cooling('b', 500), false);
});

test('planner handles empty routes and default cooldown', () => {
  const planner = warm.createPlanner();
  assert.strictEqual(planner.cooldownMs, warm.DEFAULT_COOLDOWN_MS);
  assert.strictEqual(planner.pick([], (r) => r, () => false, 0), null);
});
