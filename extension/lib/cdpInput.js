// Trusted input through the Chrome DevTools Protocol (chrome.debugger).
//
// Events a page script creates are never isTrusted. Input sent from the browser
// process over CDP is: the page sees the same trusted pointerdown/mousedown/click
// and keydown/input chain a person produces. Bot sensors that look at input trust
// (Imperva's reese84 among them) can tell the two apart.
//
// This file only builds the CDP commands. The attach/send glue lives in control.js.
// Pure functions, unit tested; loads as a classic browser script and as a
// CommonJS module.
(function (root) {
  'use strict';

  // key/code/windowsVirtualKeyCode for a printable character. Letters keep their
  // case: a sensor comparing key against code sees "A"/"KeyA" for a shifted key.
  const CODES = {
    '@': ['Digit2', 50], '.': ['Period', 190], ',': ['Comma', 188],
    '-': ['Minus', 189], '_': ['Minus', 189], '+': ['Equal', 187],
    '=': ['Equal', 187], ' ': ['Space', 32], '!': ['Digit1', 49],
    '#': ['Digit3', 51], '$': ['Digit4', 52], '%': ['Digit5', 53],
    '^': ['Digit6', 54], '&': ['Digit7', 55], '*': ['Digit8', 56],
    '(': ['Digit9', 57], ')': ['Digit0', 48], '/': ['Slash', 191],
    '?': ['Slash', 191], ':': ['Semicolon', 186], ';': ['Semicolon', 186],
    '"': ['Quote', 222], "'": ['Quote', 222], '[': ['BracketLeft', 219],
    ']': ['BracketRight', 221], '\\': ['Backslash', 220], '|': ['Backslash', 220],
    '<': ['Comma', 188], '>': ['Period', 190], '~': ['Backquote', 192],
    '`': ['Backquote', 192],
  };

  function keyInfo(ch) {
    if (/^[a-z]$/i.test(ch)) {
      const u = ch.toUpperCase();
      return { key: ch, code: 'Key' + u, keyCode: u.charCodeAt(0) };
    }
    if (/^[0-9]$/.test(ch)) {
      return { key: ch, code: 'Digit' + ch, keyCode: 48 + Number(ch) };
    }
    const c = CODES[ch];
    if (c) return { key: ch, code: c[0], keyCode: c[1] };
    return { key: ch, code: 'Unidentified', keyCode: ch.charCodeAt(0) };
  }

  // One left click at viewport coordinates, in the order a mouse produces it.
  function tap(x, y) {
    const px = Math.round(x);
    const py = Math.round(y);
    return [
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: px, y: py, button: 'none', buttons: 0 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: px, y: py, button: 'left', buttons: 1, clickCount: 1 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', x: px, y: py, button: 'left', buttons: 0, clickCount: 1 } },
    ];
  }

  // The character goes in on keyDown through text, so the page gets a real
  // keydown → input chain rather than a bare value change.
  function type(ch) {
    const s = String(ch);
    if (!s) return [];
    // Characters outside ASCII do not map to a key; insertText is still trusted.
    if (s.charCodeAt(0) > 127) {
      return [{ method: 'Input.insertText', params: { text: s } }];
    }
    const k = keyInfo(s);
    return [
      {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyDown', text: s, unmodifiedText: s, key: k.key, code: k.code,
          windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode,
        },
      },
      {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyUp', key: k.key, code: k.code,
          windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode,
        },
      },
    ];
  }

  // rawKeyDown, not keyDown: Backspace must not insert a character.
  function backspace() {
    const k = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 };
    return [
      { method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', ...k } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', ...k } },
    ];
  }

  const api = { tap, type, backspace, keyInfo };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.cdpInput = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
