// Pure helpers for the optional Linux OS-level input path (native messaging host
// in native/linux/poliswag_os_input_host.py). The content script reports the login
// tab's viewport geometry with every input request; these helpers turn viewport
// coordinates into logical desktop coordinates and build the small fixed command
// set the native host accepts.
//
// The path is deliberately fail-closed: the login window must be focused and
// visible, the computed point must be inside the reported screen, and typed text
// must be printable US-layout ASCII. Anything else returns {ok:false} so control.js
// can log and use the existing CDP/manual paths instead of risking a click in the
// wrong window.
//
// Loads as a classic browser script (globalThis.osInput) and as CommonJS for tests.
(function (root) {
  'use strict';

  const HOST_NAME = 'com.poliswag.ptcauth.os_input';
  const PROTOCOL_VERSION = 1;
  const MAX_TEXT_LENGTH = 256;

  function fail(error) {
    return { ok: false, error };
  }

  function finite(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function isTypeableText(text) {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT_LENGTH) return false;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 0x20 || code > 0x7e) return false;
    }
    return true;
  }

  // Validates one geometry snapshot from content.js. Coordinates are CSS/logical
  // pixels (the same space as window.screenX and screen.*). The host maps its
  // absolute pointer onto that logical desktop. Multi-monitor layouts are outside
  // this prototype: screen.width/screen.height describe only the window's screen.
  function normalizeGeometry(raw) {
    if (!raw || typeof raw !== 'object') return fail('missing viewport geometry');
    if (raw.focused !== true) return fail('login window is not focused');
    if (raw.visibility !== 'visible') return fail('login tab is not visible');
    const g = raw;
    const fields = [
      'screenX', 'screenY', 'outerWidth', 'outerHeight',
      'innerWidth', 'innerHeight', 'screenWidth', 'screenHeight',
    ];
    for (const field of fields) {
      if (!finite(g[field])) return fail(`bad viewport geometry (${field})`);
    }
    if (g.innerWidth <= 0 || g.innerHeight <= 0) return fail('bad viewport size');
    if (g.outerWidth < g.innerWidth || g.outerHeight < g.innerHeight) {
      return fail('outer window is smaller than the viewport');
    }
    if (g.screenWidth <= 0 || g.screenHeight <= 0) return fail('bad screen size');
    // Window frame offsets. On Chrome/Linux the horizontal difference is the
    // left/right border; the vertical difference is tab strip + toolbar (+ any
    // infobar). This is approximate for unusual themes but safe because points are
    // bounds-checked and the fallback is another trusted path.
    const left = g.screenX + (g.outerWidth - g.innerWidth) / 2;
    const top = g.screenY + (g.outerHeight - g.innerHeight);
    return {
      ok: true,
      screenWidth: Math.round(g.screenWidth),
      screenHeight: Math.round(g.screenHeight),
      innerWidth: g.innerWidth,
      innerHeight: g.innerHeight,
      left,
      top,
    };
  }

  function screenPoint(x, y, rawGeometry) {
    if (!finite(x) || !finite(y)) return fail('bad viewport point');
    const geo = normalizeGeometry(rawGeometry);
    if (!geo.ok) return fail(geo.error);
    if (x < 0 || y < 0 || x > geo.innerWidth || y > geo.innerHeight) {
      return fail('viewport point is outside the viewport');
    }
    const sx = Math.round(geo.left + x);
    const sy = Math.round(geo.top + y);
    if (sx < 0 || sy < 0 || sx >= geo.screenWidth || sy >= geo.screenHeight) {
      return fail('screen point is outside the reported screen');
    }
    return {
      ok: true,
      x: sx,
      y: sy,
      screenWidth: geo.screenWidth,
      screenHeight: geo.screenHeight,
    };
  }

  // Turns one content-script input message into a native host command.
  // Returns {ok:true, command} or {ok:false, error}.
  function prepareCommand(msg, rawGeometry) {
    if (!msg || typeof msg !== 'object') return fail('bad input message');
    const geo = normalizeGeometry(rawGeometry);
    if (!geo.ok) return fail(geo.error);
    const op = msg.op;
    if (op === 'tap' || op === 'move') {
      const point = screenPoint(msg.x, msg.y, rawGeometry);
      if (!point.ok) return fail(point.error);
      return {
        ok: true,
        command: {
          op,
          x: point.x,
          y: point.y,
          screenWidth: point.screenWidth,
          screenHeight: point.screenHeight,
        },
      };
    }
    if (op === 'scroll') {
      const dx = Number(msg.dx);
      const dy = Number(msg.dy);
      if (!finite(dx) || !finite(dy)) return fail('bad scroll delta');
      if (dx === 0 && dy === 0) return fail('empty scroll');
      const point = screenPoint(msg.x, msg.y, rawGeometry);
      if (!point.ok) return fail(point.error);
      return {
        ok: true,
        command: {
          op: 'scroll',
          x: point.x,
          y: point.y,
          dx,
          dy,
          screenWidth: point.screenWidth,
          screenHeight: point.screenHeight,
        },
      };
    }
    if (op === 'type') {
      if (!isTypeableText(msg.text)) return fail('character is not printable US-layout ASCII');
      return { ok: true, command: { op: 'type', text: msg.text } };
    }
    if (op === 'backspace') {
      return { ok: true, command: { op: 'backspace' } };
    }
    return fail(`unknown input operation ${String(op)}`);
  }

  function isHello(msg) {
    return !!(
      msg && typeof msg === 'object'
      && msg.type === 'hello'
      && msg.ok === true
      && msg.platform === 'linux'
      && Number.isFinite(Number(msg.version))
      && Number(msg.version) >= PROTOCOL_VERSION
    );
  }

  const api = {
    HOST_NAME,
    PROTOCOL_VERSION,
    MAX_TEXT_LENGTH,
    isTypeableText,
    normalizeGeometry,
    screenPoint,
    prepareCommand,
    isHello,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.osInput = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
