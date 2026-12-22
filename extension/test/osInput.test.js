'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('../lib/osInput');

const geometry = {
  screenX: 100,
  screenY: 50,
  outerWidth: 1002,
  outerHeight: 900,
  innerWidth: 1000,
  innerHeight: 800,
  screenWidth: 1920,
  screenHeight: 1080,
  focused: true,
  visibility: 'visible',
};

test('viewport point becomes logical desktop coordinates', () => {
  const point = os.screenPoint(10, 20, geometry);
  assert.deepStrictEqual(point, { ok: true, x: 111, y: 170, screenWidth: 1920, screenHeight: 1080 });
  // Last valid pixel on the screen.
  const edge = os.screenPoint(999, 799, geometry);
  assert.strictEqual(edge.ok, true);
  assert.deepStrictEqual(os.screenPoint(1000, 800, geometry), { ok: true, x: 1101, y: 950, screenWidth: 1920, screenHeight: 1080 });
});

test('focused and visible geometry is required', () => {
  assert.match(os.normalizeGeometry({ ...geometry, focused: false }).error, /not focused/);
  assert.match(os.normalizeGeometry({ ...geometry, visibility: 'hidden' }).error, /not visible/);
  assert.match(os.normalizeGeometry(null).error, /missing/);
  assert.match(os.normalizeGeometry({ ...geometry, outerWidth: 900 }).error, /smaller/);
  assert.match(os.normalizeGeometry({ ...geometry, screenHeight: 0 }).error, /screen/);
});

test('points outside the viewport or screen are refused', () => {
  assert.strictEqual(os.screenPoint(-1, 10, geometry).ok, false);
  assert.strictEqual(os.screenPoint(10, 801, geometry).ok, false);
  assert.strictEqual(os.screenPoint(NaN, 10, geometry).ok, false);
  const offscreen = { ...geometry, screenX: 1910, screenY: 1070 };
  const point = os.screenPoint(100, 100, offscreen);
  assert.strictEqual(point.ok, false);
  assert.match(point.error, /outside the reported screen/);
});

test('prepareCommand builds tap, move, scroll, type, and backspace commands', () => {
  assert.deepStrictEqual(os.prepareCommand({ op: 'tap', x: 10, y: 20 }, geometry), {
    ok: true,
    command: { op: 'tap', x: 111, y: 170, screenWidth: 1920, screenHeight: 1080 },
  });
  assert.deepStrictEqual(os.prepareCommand({ op: 'move', x: 10, y: 20 }, geometry).command.op, 'move');
  const scroll = os.prepareCommand({ op: 'scroll', x: 10, y: 20, dx: 0, dy: 300 }, geometry);
  assert.deepStrictEqual(scroll.command, {
    op: 'scroll', x: 111, y: 170, dx: 0, dy: 300, screenWidth: 1920, screenHeight: 1080,
  });
  assert.strictEqual(os.prepareCommand({ op: 'scroll', x: 10, y: 20, dx: 0, dy: 0 }, geometry).ok, false);
  assert.deepStrictEqual(os.prepareCommand({ op: 'type', text: 'A' }, geometry).command, { op: 'type', text: 'A' });
  assert.deepStrictEqual(os.prepareCommand({ op: 'backspace' }, geometry).command, { op: 'backspace' });
});

test('typing requires printable US-layout ASCII and a focused window', () => {
  assert.strictEqual(os.isTypeableText('Az0 !@#?~'), true);
  assert.strictEqual(os.isTypeableText(''), false);
  assert.strictEqual(os.isTypeableText('ã'), false);
  assert.strictEqual(os.isTypeableText('a\nb'), false);
  assert.strictEqual(os.isTypeableText('x'.repeat(os.MAX_TEXT_LENGTH + 1)), false);
  assert.strictEqual(os.prepareCommand({ op: 'type', text: 'ã' }, geometry).ok, false);
  assert.strictEqual(os.prepareCommand({ op: 'type', text: 'a' }, { ...geometry, focused: false }).ok, false);
  assert.strictEqual(os.prepareCommand({ op: 'backspace' }, { ...geometry, focused: false }).ok, false);
});

test('host hello must be an affirmative Linux protocol handshake', () => {
  assert.strictEqual(os.isHello({ type: 'hello', ok: true, platform: 'linux', version: 1 }), true);
  assert.strictEqual(os.isHello({ type: 'hello', ok: false, platform: 'linux', version: 1 }), false);
  assert.strictEqual(os.isHello({ type: 'hello', ok: true, platform: 'darwin', version: 1 }), false);
  assert.strictEqual(os.isHello({ type: 'hello', ok: true, platform: 'linux', version: 0 }), false);
});
