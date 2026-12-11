'use strict';

// Tests for lib/cdpInput.js: the CDP command sequences that make input trusted.
const test = require('node:test');
const assert = require('node:assert');
const cdp = require('../lib/cdpInput.js');

test('tap sends a left click as move, press, release', () => {
  const seq = cdp.tap(100.4, 200.6);
  assert.equal(seq.length, 3);
  assert.deepEqual(seq.map((c) => c.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.deepEqual(
    seq.map((c) => c.params.button),
    ['none', 'left', 'left'],
  );
  // Rounding matters: CDP rejects fractional coordinates on some versions.
  assert.equal(seq[1].params.x, 100);
  assert.equal(seq[1].params.y, 201);
  for (const c of seq) assert.equal(c.method, 'Input.dispatchMouseEvent');
});

test('tap marks the press as the only button-down frame', () => {
  const [, down, up] = cdp.tap(10, 10);
  assert.equal(down.params.buttons, 1);
  assert.equal(up.params.buttons, 0);
  assert.equal(down.params.clickCount, 1);
});

test('type sends keyDown with text then keyUp, no text on the up', () => {
  const [down, up] = cdp.type('a');
  assert.equal(down.method, 'Input.dispatchKeyEvent');
  assert.equal(down.params.type, 'keyDown');
  assert.equal(down.params.text, 'a');
  assert.equal(down.params.key, 'a');
  assert.equal(down.params.code, 'KeyA');
  assert.equal(down.params.windowsVirtualKeyCode, 65);
  assert.equal(up.params.type, 'keyUp');
  assert.equal(up.params.text, undefined);
  assert.equal(up.params.code, 'KeyA');
});

test('type keeps case in key but not in code', () => {
  const [down] = cdp.type('A');
  assert.equal(down.params.key, 'A');
  assert.equal(down.params.code, 'KeyA');
  // A capital without shift is still the same physical key.
  assert.equal(down.params.windowsVirtualKeyCode, 65);
});

test('digit and symbol keys carry their real code', () => {
  assert.equal(cdp.type('7')[0].params.code, 'Digit7');
  assert.equal(cdp.type('@')[0].params.code, 'Digit2');
  assert.equal(cdp.type('@')[0].params.windowsVirtualKeyCode, 50);
  assert.equal(cdp.type('.')[0].params.code, 'Period');
  assert.equal(cdp.type(' ')[0].params.code, 'Space');
});

test('non-ASCII symbols are inserted as trusted text', () => {
  const seq = cdp.type('ã');
  assert.deepEqual(seq, [{ method: 'Input.insertText', params: { text: 'ã' } }]);
});

test('empty input builds no commands', () => {
  assert.deepEqual(cdp.type(''), []);
});

test('backspace is rawKeyDown so nothing is inserted', () => {
  const [down, up] = cdp.backspace();
  assert.equal(down.params.type, 'rawKeyDown');
  assert.equal(down.params.key, 'Backspace');
  assert.equal(down.params.windowsVirtualKeyCode, 8);
  assert.equal(down.params.text, undefined);
  assert.equal(up.params.type, 'keyUp');
});

test('every command is a CDP method name and a params object', () => {
  for (const c of [...cdp.tap(1, 1), ...cdp.type('x'), ...cdp.backspace()]) {
    assert.match(c.method, /^Input\./);
    assert.equal(typeof c.params, 'object');
  }
});
