// Keeps the page's timezone and WebRTC view consistent with the login proxy's exit
// when the Android app knows it (see ProxyProfile.kt). Injected at document start,
// before any page script, only when a proxy exit lookup succeeded.
(function (root) {
  'use strict';

  function nativeLike(fn, name) {
    try {
      if (root && typeof root.__nativeLike === 'function') return root.__nativeLike(fn, name);
    } catch (e) {}
    return fn;
  }

  function isIpLiteral(value) {
    if (typeof value !== 'string' || !value) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
      return value.split('.').every(function (part) { return Number(part) <= 255; });
    }
    return value.indexOf(':') >= 0 && /^[0-9a-fA-F:.]+$/.test(value);
  }

  function rewriteCandidateString(candidate, exitIp, mdns) {
    if (typeof candidate !== 'string' || candidate.indexOf('candidate:') !== 0) return candidate;
    if (!isIpLiteral(exitIp)) return candidate;
    var parts = candidate.split(' ');
    if (parts.length < 8) return candidate;
    var typ = parts[7];
    var address = parts[4];
    if (typ === 'host') {
      if (isIpLiteral(address)) parts[4] = mdns;
    } else if (typ === 'srflx' || typ === 'prflx') {
      parts[4] = exitIp;
    } else if (typ !== 'relay' && isIpLiteral(address)) {
      parts[4] = exitIp;
    }
    var raddr = parts.indexOf('raddr');
    if (raddr > 0 && raddr + 1 < parts.length && isIpLiteral(parts[raddr + 1])) {
      parts[raddr + 1] = mdns;
    }
    return parts.join(' ');
  }

  function rewriteSdp(sdp, exitIp, mdns) {
    if (typeof sdp !== 'string' || sdp.indexOf('a=candidate:') < 0) return sdp;
    return sdp.split('\r\n').map(function (line) {
      if (line.indexOf('a=candidate:') !== 0) return line;
      return 'a=' + rewriteCandidateString(line.slice(2), exitIp, mdns);
    }).join('\r\n');
  }

  function randomMdnsHost() {
    var chars = '0123456789abcdef';
    var out = '';
    for (var i = 0; i < 32; i++) out += chars[Math.floor(Math.random() * 16)];
    return out + '.local';
  }

  function installTimezone(tz) {
    if (typeof tz !== 'string' || !tz) return;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
    } catch (e) {
      return;
    }
    var NativeDate = Date;
    var NativeDTF = Intl.DateTimeFormat;
    var partsFormatter;
    var nameFormatter;
    try {
      partsFormatter = new NativeDTF('en-US', {
        timeZone: tz,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23'
      });
      nameFormatter = new NativeDTF('en-US', {
        timeZone: tz,
        weekday: 'short', year: 'numeric', month: 'short', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23', timeZoneName: 'long'
      });
    } catch (e) {
      return;
    }

    function partsMap(formatter, date) {
      var map = {};
      var parts = formatter.formatToParts(date);
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type !== 'literal') map[parts[i].type] = parts[i].value;
      }
      return map;
    }

    function offsetMinutes(ms) {
      if (!isFinite(ms)) return NaN;
      var p = partsMap(partsFormatter, new NativeDate(ms));
      var wall = NativeDate.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
      var truncated = Math.floor(ms / 1000) * 1000;
      return Math.round((truncated - wall) / 60000);
    }

    function offsetText(offset) {
      var sign = offset <= 0 ? '+' : '-';
      var abs = Math.abs(offset);
      return 'GMT' + sign + String(Math.floor(abs / 60)).padStart(2, '0') +
        String(abs % 60).padStart(2, '0');
    }

    function injectTimezone(options) {
      if (options === undefined) return { timeZone: tz };
      if (options && typeof options === 'object' && options.timeZone === undefined) {
        var copy = {};
        for (var key in options) {
          if (Object.prototype.hasOwnProperty.call(options, key)) copy[key] = options[key];
        }
        copy.timeZone = tz;
        return copy;
      }
      return options;
    }

    var patchedDTF = new Proxy(NativeDTF, {
      construct: function (target, args) {
        var a = Array.prototype.slice.call(args);
        return Reflect.construct(target, [a[0], injectTimezone(a[1])], target);
      },
      apply: function (target, thisArg, args) {
        var a = Array.prototype.slice.call(args);
        return Reflect.construct(target, [a[0], injectTimezone(a[1])], target);
      }
    });
    patchedDTF = nativeLike(patchedDTF, 'DateTimeFormat');
    try { Intl.DateTimeFormat = patchedDTF; } catch (e) {}

    function dateString(date) {
      var ms = date.getTime();
      if (!isFinite(ms)) return 'Invalid Date';
      var p = partsMap(nameFormatter, date);
      return p.weekday + ' ' + p.month + ' ' + p.day + ' ' + p.year;
    }
    function timeString(date) {
      var ms = date.getTime();
      if (!isFinite(ms)) return 'Invalid Date';
      var p = partsMap(partsFormatter, date);
      var n = partsMap(nameFormatter, date);
      var off = offsetMinutes(ms);
      return p.hour + ':' + p.minute + ':' + p.second + ' ' + offsetText(off) +
        ' (' + (n.timeZoneName || tz) + ')';
    }
    var proto = NativeDate.prototype;
    try {
      Object.defineProperty(proto, 'getTimezoneOffset', {
        configurable: true, writable: true,
        value: nativeLike(function () { return offsetMinutes(this.getTime()); }, 'getTimezoneOffset')
      });
      Object.defineProperty(proto, 'toString', {
        configurable: true, writable: true,
        value: nativeLike(function () {
          var ms = this.getTime();
          if (!isFinite(ms)) return 'Invalid Date';
          return dateString(this) + ' ' + timeString(this);
        }, 'toString')
      });
      Object.defineProperty(proto, 'toDateString', {
        configurable: true, writable: true,
        value: nativeLike(function () { return dateString(this); }, 'toDateString')
      });
      Object.defineProperty(proto, 'toTimeString', {
        configurable: true, writable: true,
        value: nativeLike(function () { return timeString(this); }, 'toTimeString')
      });
      Object.defineProperty(proto, 'toLocaleString', {
        configurable: true, writable: true,
        value: nativeLike(function (locales, options) {
          var ms = this.getTime();
          if (!isFinite(ms)) return 'Invalid Date';
          return new Intl.DateTimeFormat(locales, options).format(this);
        }, 'toLocaleString')
      });
      Object.defineProperty(proto, 'toLocaleDateString', {
        configurable: true, writable: true,
        value: nativeLike(function (locales, options) {
          var ms = this.getTime();
          if (!isFinite(ms)) return 'Invalid Date';
          return new Intl.DateTimeFormat(locales, options || {
            year: 'numeric', month: 'numeric', day: 'numeric'
          }).format(this);
        }, 'toLocaleDateString')
      });
      Object.defineProperty(proto, 'toLocaleTimeString', {
        configurable: true, writable: true,
        value: nativeLike(function (locales, options) {
          var ms = this.getTime();
          if (!isFinite(ms)) return 'Invalid Date';
          return new Intl.DateTimeFormat(locales, options || {
            hour: 'numeric', minute: 'numeric', second: 'numeric'
          }).format(this);
        }, 'toLocaleTimeString')
      });
    } catch (e) {}
  }

  function installWebRtc(exitIp) {
    if (!isIpLiteral(exitIp)) return;
    var NativePC = window.RTCPeerConnection;
    if (typeof NativePC !== 'function') return;
    var mdns = randomMdnsHost();

    function wrapCandidate(candidate) {
      if (!candidate || typeof candidate.candidate !== 'string') return candidate;
      var rewritten = rewriteCandidateString(candidate.candidate, exitIp, mdns);
      if (rewritten === candidate.candidate) return candidate;
      var token = rewritten.split(' ')[4];
      var address = isIpLiteral(token) ? token : null;
      try {
        return new Proxy(candidate, {
          get: function (target, prop) {
            if (prop === 'candidate') return rewritten;
            if (prop === 'address') return address;
            if (prop === 'toJSON') {
              return function () {
                var base = typeof target.toJSON === 'function' ? target.toJSON()
                  : { candidate: target.candidate, sdpMid: target.sdpMid, sdpMLineIndex: target.sdpMLineIndex };
                var out = {};
                for (var k in base) out[k] = base[k];
                out.candidate = rewritten;
                out.address = address;
                return out;
              };
            }
            var value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          }
        });
      } catch (e) {
        return candidate;
      }
    }

    function wrapEvent(ev) {
      if (!ev || ev.candidate === undefined || ev.candidate === null) return ev;
      var wrappedCandidate = null;
      try {
        return new Proxy(ev, {
          get: function (target, prop) {
            if (prop === 'candidate') {
              if (!wrappedCandidate) wrappedCandidate = wrapCandidate(target.candidate);
              return wrappedCandidate;
            }
            var value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          }
        });
      } catch (e) {
        return ev;
      }
    }

    function wrapDescription(desc) {
      if (!desc || typeof desc.sdp !== 'string') return desc;
      var rewritten = rewriteSdp(desc.sdp, exitIp, mdns);
      if (rewritten === desc.sdp) return desc;
      try {
        return new Proxy(desc, {
          get: function (target, prop) {
            if (prop === 'sdp') return rewritten;
            var value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          }
        });
      } catch (e) {
        return desc;
      }
    }

    function wrapStat(stat) {
      if (!stat || typeof stat !== 'object' || stat.type !== 'local-candidate') return stat;
      var out = {};
      for (var k in stat) {
        if (Object.prototype.hasOwnProperty.call(stat, k)) out[k] = stat[k];
      }
      var candidateType = out.candidateType || '';
      if (typeof out.candidate === 'string') {
        out.candidate = rewriteCandidateString(out.candidate, exitIp, mdns);
      }
      if (typeof out.address === 'string' && isIpLiteral(out.address)) {
        out.address = candidateType === 'host' ? mdns : exitIp;
      }
      if (typeof out.ip === 'string' && isIpLiteral(out.ip)) {
        out.ip = candidateType === 'host' ? mdns : exitIp;
      }
      if (typeof out.relatedAddress === 'string' && isIpLiteral(out.relatedAddress)) {
        out.relatedAddress = mdns;
      }
      if (typeof out.relatedIp === 'string' && isIpLiteral(out.relatedIp)) {
        out.relatedIp = mdns;
      }
      return out;
    }

    function wrapStatsReport(report) {
      if (!report || typeof report !== 'object') return report;
      var cache = new Map();
      function wrappedValue(id) {
        if (!cache.has(id)) cache.set(id, wrapStat(report.get(id)));
        return cache.get(id);
      }
      var proxy;
      var wrappers = {
        get: nativeLike(function (id) { return wrappedValue(id); }, 'get'),
        has: nativeLike(function (id) { return report.has(id); }, 'has'),
        forEach: nativeLike(function (cb, thisArg) {
          report.forEach(function (stat, id) { cb.call(thisArg, wrappedValue(id), id, proxy); });
        }, 'forEach'),
        values: nativeLike(function () {
          var out = [];
          report.forEach(function (stat, id) { out.push(wrappedValue(id)); });
          return out[Symbol.iterator]();
        }, 'values'),
        entries: nativeLike(function () {
          var out = [];
          report.forEach(function (stat, id) { out.push([id, wrappedValue(id)]); });
          return out[Symbol.iterator]();
        }, 'entries'),
        keys: nativeLike(function () { return report.keys(); }, 'keys'),
      };
      try { wrappers[Symbol.iterator] = wrappers.entries; } catch (_) {}
      proxy = new Proxy(report, {
        get: function (target, prop) {
          if (Object.prototype.hasOwnProperty.call(wrappers, prop)) return wrappers[prop];
          if (prop === 'size') return target.size;
          var value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
      });
      return proxy;
    }

    function wrapPc(pc) {
      var bound = new Map();
      var listeners = new Map();
      var onIce = null;
      var addEventListenerFn = nativeLike(function (type, listener, options) {
        if (type === 'icecandidate' && typeof listener === 'function') {
          var wrapped = nativeLike(function (ev) { return listener.call(this, wrapEvent(ev)); }, 'listener');
          listeners.set(listener, wrapped);
          return pc.addEventListener(type, wrapped, options);
        }
        return pc.addEventListener(type, listener, options);
      }, 'addEventListener');
      var removeEventListenerFn = nativeLike(function (type, listener, options) {
        if (type === 'icecandidate' && listeners.has(listener)) {
          var wrapped = listeners.get(listener);
          listeners.delete(listener);
          return pc.removeEventListener(type, wrapped, options);
        }
        return pc.removeEventListener(type, listener, options);
      }, 'removeEventListener');
      var getStatsFn = nativeLike(function () {
        var args = Array.prototype.slice.call(arguments);
        var last = args.length ? args[args.length - 1] : null;
        if (typeof last === 'function') {
          args[args.length - 1] = function (report) { return last(wrapStatsReport(report)); };
          return pc.getStats.apply(pc, args);
        }
        var result = pc.getStats.apply(pc, args);
        if (result && typeof result.then === 'function') return result.then(wrapStatsReport);
        return wrapStatsReport(result);
      }, 'getStats');
      return new Proxy(pc, {
        get: function (target, prop) {
          if (prop === 'onicecandidate') return onIce;
          if (prop === 'addEventListener') return addEventListenerFn;
          if (prop === 'removeEventListener') return removeEventListenerFn;
          if (prop === 'getStats') return getStatsFn;
          if (prop === 'localDescription' || prop === 'currentLocalDescription' ||
              prop === 'pendingLocalDescription' || prop === 'remoteDescription') {
            return wrapDescription(Reflect.get(target, prop, target));
          }
          var value = Reflect.get(target, prop, target);
          if (typeof value === 'function') {
            if (!bound.has(prop)) bound.set(prop, value.bind(target));
            return bound.get(prop);
          }
          return value;
        },
        set: function (target, prop, value) {
          if (prop === 'onicecandidate') {
            onIce = typeof value === 'function'
              ? function (ev) { return value.call(this, wrapEvent(ev)); }
              : value;
            target.onicecandidate = onIce;
            return true;
          }
          target[prop] = value;
          return true;
        }
      });
    }

    var PatchedPC = new Proxy(NativePC, {
      construct: function (target, args) {
        return wrapPc(Reflect.construct(target, args, target));
      },
      apply: function (target, thisArg, args) {
        return wrapPc(new target(...args));
      }
    });
    PatchedPC = nativeLike(PatchedPC, 'RTCPeerConnection');
    try { window.RTCPeerConnection = PatchedPC; } catch (e) {}
    try { if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = PatchedPC; } catch (e) {}
  }

  function installLocale(locale) {
    if (typeof locale !== 'string' || !locale) return;
    try {
      new Intl.DateTimeFormat(locale);
    } catch (e) {
      return;
    }
    var primary = locale.split('-')[0];
    var languages = [locale];
    if (primary && primary.toLowerCase() !== locale.toLowerCase()) languages.push(primary);
    try {
      if (typeof Navigator !== 'undefined' && Navigator.prototype) {
        try {
          Object.defineProperty(Navigator.prototype, 'language', {
            configurable: true,
            get: nativeLike(function () { return locale; }, 'language')
          });
          Object.defineProperty(Navigator.prototype, 'languages', {
            configurable: true,
            get: nativeLike(function () { return languages.slice(); }, 'languages')
          });
        } catch (e) {}
      }
    } catch (e) {}
    var NativeDTF = Intl.DateTimeFormat;
    var PatchedDTF = new Proxy(NativeDTF, {
      construct: function (target, args) {
        var a = Array.prototype.slice.call(args);
        if (a.length === 0 || a[0] === undefined || a[0] === null) a[0] = locale;
        return Reflect.construct(target, a, target);
      },
      apply: function (target, thisArg, args) {
        var a = Array.prototype.slice.call(args);
        if (a.length === 0 || a[0] === undefined || a[0] === null) a[0] = locale;
        return Reflect.construct(target, a, target);
      }
    });
    PatchedDTF = nativeLike(PatchedDTF, 'DateTimeFormat');
    try { Intl.DateTimeFormat = PatchedDTF; } catch (e) {}
  }

  function installProxyShim(config) {
    if (!config || typeof config !== 'object') return false;
    var installed = false;
    if (typeof config.timezone === 'string' && config.timezone) {
      try { installTimezone(config.timezone); installed = true; } catch (e) {}
    }
    if (typeof config.locale === 'string' && config.locale) {
      try { installLocale(config.locale); installed = true; } catch (e) {}
    }
    if (typeof config.exitIp === 'string' && config.exitIp) {
      try { installWebRtc(config.exitIp); installed = true; } catch (e) {}
    }
    return installed;
  }

  var api = {
    installProxyShim: installProxyShim,
    rewriteCandidateString: rewriteCandidateString,
    rewriteSdp: rewriteSdp,
    isIpLiteral: isIpLiteral,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.proxyAlign = api;
})(typeof self !== 'undefined' ? self : globalThis);
