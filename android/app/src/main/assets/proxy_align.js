// Sets the page's timezone and locale from TZ=/LANG= on the login proxy's line.
// Injected at document start, before any page script.
(function (root) {
  'use strict';

  function nativeLike(fn, name) {
    try {
      if (root && typeof root.__nativeLike === 'function') return root.__nativeLike(fn, name);
    } catch (e) {}
    return fn;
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
    return installed;
  }

  var api = {
    installProxyShim: installProxyShim,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.proxyAlign = api;
})(typeof self !== 'undefined' ? self : globalThis);
