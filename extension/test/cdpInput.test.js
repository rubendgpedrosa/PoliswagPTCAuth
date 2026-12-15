'use strict';

// Tests for lib/cdpInput.js: the CDP command sequences that make input trusted.
const test = require('node:test');
const assert = require('node:assert');
const cdp = require('../lib/cdpInput.js');

test('tap sends a left click as moves, a held press, and release', () => {
  const seq = cdp.tap(100.4, 200.6);
  assert.ok(seq.length >= 5, 'approach moves + press + release');
  const tail = seq.slice(-3);
  assert.deepEqual(tail.map((c) => c.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.deepEqual(tail.map((c) => c.params.button), ['none', 'left', 'left']);
  assert.ok(seq.slice(0, -1).every((c) => c.delayMs > 0), 'every step but the release waits');
  // Rounding matters: CDP rejects fractional coordinates on some versions.
  assert.equal(tail[1].params.x, 100);
  assert.equal(tail[1].params.y, 201);
  assert.equal(tail[2].params.x, 100);
  assert.equal(tail[2].params.y, 201);
  for (const c of seq) assert.equal(c.method, 'Input.dispatchMouseEvent');
});

test('tap marks the press as the only button-down frame', () => {
  const seq = cdp.tap(10, 10);
  const down = seq.find((c) => c.params.type === 'mousePressed');
  const up = seq[seq.length - 1];
  assert.equal(down.params.buttons, 1);
  assert.equal(up.params.buttons, 0);
  assert.equal(down.params.clickCount, 1);
  assert.ok(down.delayMs >= 45 && down.delayMs <= 130, 'real press hold');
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
  const seq = cdp.type('A');
  const down = seq.find((c) => c.params.type === 'keyDown');
  assert.equal(seq[0].params.key, 'Shift');
  assert.equal(seq[0].params.type, 'rawKeyDown');
  assert.equal(seq.at(-1).params.key, 'Shift');
  assert.equal(seq.at(-1).params.type, 'keyUp');
  assert.equal(down.params.key, 'A');
  assert.equal(down.params.code, 'KeyA');
  // A capital without shift is still the same physical key.
  assert.equal(down.params.windowsVirtualKeyCode, 65);
  assert.equal(down.params.modifiers, 8);
  assert.equal(down.params.unmodifiedText, 'a');
});

test('digit and symbol keys carry their real code', () => {
  assert.equal(cdp.type('7')[0].params.code, 'Digit7');
  const at = cdp.type('@');
  const atDown = at.find((c) => c.params.type === 'keyDown');
  assert.equal(at[0].params.key, 'Shift');
  assert.equal(atDown.params.code, 'Digit2');
  assert.equal(atDown.params.windowsVirtualKeyCode, 50);
  assert.equal(atDown.params.modifiers, 8);
  assert.equal(atDown.params.unmodifiedText, '2');
  assert.equal(cdp.type('-')[0].params.modifiers, 0);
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

test('scroll sends a few wheel ticks with delays', () => {
  const seq = cdp.scroll(0, 300, 200, 400, () => 0.5);
  assert.ok(seq.length >= 2);
  for (const c of seq) {
    assert.equal(c.method, 'Input.dispatchMouseEvent');
    assert.equal(c.params.type, 'mouseWheel');
    assert.equal(c.params.x, 200);
    assert.equal(c.params.y, 400);
  }
  assert.equal(seq.reduce((sum, c) => sum + c.params.deltaY, 0), 300);
  assert.ok(seq.slice(0, -1).every((c) => c.delayMs > 0));
  assert.deepEqual(cdp.scroll(0, 0, 0, 0), []);
});

test('move sends curved mouseMoved commands without pressing buttons', () => {
  const seq = cdp.move(300, 200, () => 0.5);
  assert.ok(seq.length >= 3);
  for (const c of seq) {
    assert.equal(c.params.type, 'mouseMoved');
    assert.equal(c.params.button, 'none');
    assert.ok(c.delayMs > 0);
  }
});

test('every command is a CDP method name and a params object', () => {
  for (const c of [...cdp.tap(1, 1), ...cdp.scroll(0, 50, 1, 1), ...cdp.move(1, 1), ...cdp.type('x'), ...cdp.backspace()]) {
    assert.match(c.method, /^Input\./);
    assert.equal(typeof c.params, 'object');
  }
});
