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

  // US-layout key definitions: code, keyCode, and the unshifted character.
  // Shifted symbols also carry modifiers=8 so event.shiftKey matches what a real
  // keyboard sends for that key.
  const PLAIN = {
    '-': ['Minus', 189], '.': ['Period', 190], ',': ['Comma', 188],
    '=': ['Equal', 187], ' ': ['Space', 32], '/': ['Slash', 191],
    ';': ['Semicolon', 186], "'": ['Quote', 222], '[': ['BracketLeft', 219],
    ']': ['BracketRight', 221], '\\': ['Backslash', 220], '`': ['Backquote', 192],
  };
  const SHIFTED = {
    '!': ['Digit1', 49, '1'], '@': ['Digit2', 50, '2'], '#': ['Digit3', 51, '3'],
    '$': ['Digit4', 52, '4'], '%': ['Digit5', 53, '5'], '^': ['Digit6', 54, '6'],
    '&': ['Digit7', 55, '7'], '*': ['Digit8', 56, '8'], '(': ['Digit9', 57, '9'],
    ')': ['Digit0', 48, '0'], '_': ['Minus', 189, '-'], '+': ['Equal', 187, '='],
    '{': ['BracketLeft', 219, '['], '}': ['BracketRight', 221, ']'],
    '|': ['Backslash', 220, '\\'], ':': ['Semicolon', 186, ';'],
    '"': ['Quote', 222, "'"], '<': ['Comma', 188, ','], '>': ['Period', 190, '.'],
    '?': ['Slash', 191, '/'], '~': ['Backquote', 192, '`'],
  };
  const SHIFT_MODIFIER = 8;

  function keyInfo(ch) {
    if (/^[a-z]$/i.test(ch)) {
      const u = ch.toUpperCase();
      const shifted = ch !== ch.toLowerCase();
      return {
        key: ch, code: 'Key' + u, keyCode: u.charCodeAt(0),
        modifiers: shifted ? SHIFT_MODIFIER : 0,
        unmodifiedText: ch.toLowerCase(),
      };
    }
    if (/^[0-9]$/.test(ch)) {
      return {
        key: ch, code: 'Digit' + ch, keyCode: 48 + Number(ch),
        modifiers: 0, unmodifiedText: ch,
      };
    }
    const shifted = SHIFTED[ch];
    if (shifted) {
      return {
        key: ch, code: shifted[0], keyCode: shifted[1],
        modifiers: SHIFT_MODIFIER, unmodifiedText: shifted[2],
      };
    }
    const plain = PLAIN[ch];
    if (plain) {
      return {
        key: ch, code: plain[0], keyCode: plain[1],
        modifiers: 0, unmodifiedText: ch,
      };
    }
    return {
      key: ch, code: 'Unidentified', keyCode: ch.charCodeAt(0),
      modifiers: 0, unmodifiedText: ch,
    };
  }

  function unit(rng) {
    return typeof rng === 'function' ? rng() : Math.random();
  }

  function between(rng, min, max) {
    return Math.round(min + unit(rng) * (max - min));
  }

  // One left click at viewport coordinates, in the order a mouse produces it:
  // a curved movement path with delays, a short press hold, then release.
  function tap(x, y, rng, start) {
    const px = Math.round(x);
    const py = Math.round(y);
    const commands = [];
    const hasStart = start && Number.isFinite(start.x) && Number.isFinite(start.y);
    const startX = hasStart ? start.x : px + (unit(rng) - 0.5) * 220;
    const startY = hasStart ? start.y : py + (unit(rng) - 0.5) * 140;
    const curve = hasStart ? 0.35 : 0.5;
    const ctrlX = (startX + px) / 2 + (unit(rng) - 0.5) * (hasStart ? 90 : 180);
    const ctrlY = (startY + py) / 2 + (unit(rng) - 0.5) * (hasStart ? 70 : 120);
    const steps = 4 + Math.floor(unit(rng) * 3);
    for (let i = 1; i <= steps; i++) {
      const t = hasStart ? (i / (steps + 1)) * 1 : i / (steps + 1);
      const inv = 1 - t;
      const xNow = inv * inv * startX + 2 * inv * t * ctrlX + t * t * px;
      const yNow = inv * inv * startY + 2 * inv * t * ctrlY + t * t * py;
      commands.push({
        method: 'Input.dispatchMouseEvent',
        params: {
          type: 'mouseMoved', x: Math.round(xNow), y: Math.round(yNow),
          button: 'none', buttons: 0, pointerType: 'mouse', force: 0,
        },
        delayMs: between(rng, hasStart ? 18 : 12, hasStart ? 60 : 42),
      });
    }
    commands.push({
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mouseMoved', x: px, y: py, button: 'none', buttons: 0, pointerType: 'mouse', force: 0 },
      delayMs: between(rng, 25, 70),
    });
    commands.push({
      method: 'Input.dispatchMouseEvent',
      params: {
        type: 'mousePressed', x: px, y: py, button: 'left', buttons: 1,
        clickCount: 1, pointerType: 'mouse', force: 0.5,
      },
      delayMs: between(rng, 45, 130),
    });
    commands.push({
      method: 'Input.dispatchMouseEvent',
      params: {
        type: 'mouseReleased', x: px, y: py, button: 'left', buttons: 0,
        clickCount: 1, pointerType: 'mouse', force: 0,
      },
    });
    return commands;
  }

  // Wheel scrolling, split into a few ticks like a real trackpad/wheel.
  function scroll(deltaX, deltaY, x, y, rng) {
    const dx = Number(deltaX) || 0;
    const dy = Number(deltaY) || 0;
    if (!dx && !dy) return [];
    const ticks = 2 + Math.floor(unit(rng) * 2);
    const commands = [];
    let leftX = dx;
    let leftY = dy;
    for (let i = 0; i < ticks; i++) {
      const last = i === ticks - 1;
      const partX = last ? leftX : Math.round(dx * (0.7 + unit(rng) * 0.6) / (ticks - i));
      const partY = last ? leftY : Math.round(dy * (0.7 + unit(rng) * 0.6) / (ticks - i));
      leftX -= partX;
      leftY -= partY;
      commands.push({
        method: 'Input.dispatchMouseEvent',
        params: {
          type: 'mouseWheel', x: Math.round(x || 0), y: Math.round(y || 0),
          deltaX: partX, deltaY: partY, button: 'none', buttons: 0,
          pointerType: 'mouse', force: 0,
        },
        delayMs: between(rng, 35, 90),
      });
    }
    return commands;
  }

  // A short curved mouse move without clicking (used during the reading pause).
  function move(x, y, rng, start) {
    const px = Math.round(x);
    const py = Math.round(y);
    const steps = 3 + Math.floor(unit(rng) * 3);
    const commands = [];
    const hasStart = start && Number.isFinite(start.x) && Number.isFinite(start.y);
    const startX = hasStart ? start.x : px;
    const startY = hasStart ? start.y : py;
    const ctrlX = (startX + px) / 2 + (unit(rng) - 0.5) * 90;
    const ctrlY = (startY + py) / 2 + (unit(rng) - 0.5) * 70;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const inv = 1 - t;
      const xNow = hasStart
        ? inv * inv * startX + 2 * inv * t * ctrlX + t * t * px
        : px + Math.sin(t * Math.PI) * (unit(rng) - 0.5) * 30;
      const yNow = hasStart
        ? inv * inv * startY + 2 * inv * t * ctrlY + t * t * py
        : py - Math.sin(t * Math.PI) * (unit(rng) - 0.5) * 15;
      commands.push({
        method: 'Input.dispatchMouseEvent',
        params: {
          type: 'mouseMoved',
          x: Math.round(xNow),
          y: Math.round(yNow),
          button: 'none', buttons: 0, pointerType: 'mouse', force: 0,
        },
        delayMs: between(rng, 12, 40),
      });
    }
    return commands;
  }

  // The character goes in on keyDown through text, so the page gets a real
  // keydown → input chain rather than a bare value change.
  function type(ch, rng) {
    const s = String(ch);
    if (!s) return [];
    // Characters outside ASCII do not map to a key; insertText is still trusted.
    if (s.charCodeAt(0) > 127) {
      return [{ method: 'Input.insertText', params: { text: s } }];
    }
    const k = keyInfo(s);
    const modifiers = k.modifiers || 0;
    const commands = [];
    if (modifiers & SHIFT_MODIFIER) {
      commands.push({
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft',
          windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16, modifiers: SHIFT_MODIFIER,
          location: 1, autoRepeat: false, isKeypad: false, isSystemKey: false,
        },
        delayMs: between(rng, 20, 60),
      });
    }
    commands.push(
      {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyDown', text: s, unmodifiedText: k.unmodifiedText, key: k.key, code: k.code,
          windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers,
          location: 0, autoRepeat: false, isKeypad: false, isSystemKey: false,
        },
        delayMs: between(rng, 28, 85),
      },
      {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyUp', key: k.key, code: k.code,
          windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers,
          location: 0, autoRepeat: false, isKeypad: false, isSystemKey: false,
        },
      },
    );
    if (modifiers & SHIFT_MODIFIER) {
      commands.push({
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyUp', key: 'Shift', code: 'ShiftLeft',
          windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16, modifiers: 0,
          location: 1, autoRepeat: false, isKeypad: false, isSystemKey: false,
        },
      });
    }
    return commands;
  }

  // rawKeyDown, not keyDown: Backspace must not insert a character.
  function backspace(rng) {
    const k = {
      key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8, modifiers: 0, location: 0, autoRepeat: false, isKeypad: false, isSystemKey: false,
    };
    return [
      { method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', ...k }, delayMs: between(rng, 25, 70) },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', ...k } },
    ];
  }

  const api = { tap, scroll, move, type, backspace, keyInfo };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.cdpInput = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
