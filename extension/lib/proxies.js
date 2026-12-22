// The helper's proxy list (PROXIES_FILE): one proxy per line, the same forms as the
// Android app. Loads both as a classic browser script (sets globalThis.proxies) and as
// a CommonJS module (module.exports) for unit tests.
(function (root) {
  'use strict';

  const SCHEMES = ['http', 'https', 'socks5'];
  const ROTATING = /^rotating\s+/i;
  const GEO_LOOKUP_HOSTS = ['ipwho.is', 'ipinfo.io'];

  // Accepted forms: host:port, host:port:user:pass, user:pass@host:port, and any of
  // these with http://, https:// or socks5:// in front. ROTATING before a line marks
  // a proxy that changes its IP by itself. Errors never quote the line, because a
  // line can hold a password.
  function parseLine(raw) {
    let rest = String(raw).trim();
    let timezone = '';
    let locale = '';
    const tokens = rest.split(/\s+/);
    const annotations = [];
    while (tokens.length > 1 && /^(tz|lang)=/i.test(tokens[tokens.length - 1])) {
      annotations.unshift(tokens.pop());
    }
    const rotatingPrefix = tokens.length === 2 && /^rotating$/i.test(tokens[0]);
    if (tokens.length !== 1 && !rotatingPrefix) {
      throw new Error('unexpected text after proxy');
    }
    rest = tokens.join(' ');
    if (annotations.length > 0) {
      for (const token of annotations) {
        const eq = token.indexOf('=');
        const key = token.slice(0, eq).toLowerCase();
        const value = token.slice(eq + 1);
        if (key === 'tz') {
          if (!/^[A-Za-z0-9_+\-]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(value)) {
            throw new Error('bad timezone');
          }
          try {
            if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
              new Intl.DateTimeFormat('en-US', { timeZone: value });
            }
          } catch {
            throw new Error('unknown timezone');
          }
          timezone = value;
        } else {
          if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value)) throw new Error('bad locale');
          locale = value;
        }
      }
    }
    const rotating = ROTATING.test(rest);
    if (rotating) rest = rest.replace(ROTATING, '');
    let scheme = 'http';
    const schemeEnd = rest.indexOf('://');
    if (schemeEnd >= 0) {
      scheme = rest.slice(0, schemeEnd).toLowerCase();
      if (!SCHEMES.includes(scheme)) throw new Error('scheme must be http, https or socks5');
      rest = rest.slice(schemeEnd + 3);
    }
    rest = rest.replace(/\/+$/, '');

    let username = '';
    let password = '';
    let hostPort = rest;
    const at = rest.lastIndexOf('@'); // the password may contain '@'
    if (at >= 0) {
      const creds = rest.slice(0, at);
      hostPort = rest.slice(at + 1);
      const colon = creds.indexOf(':');
      if (colon <= 0) throw new Error('expected user:pass before @');
      username = creds.slice(0, colon);
      password = creds.slice(colon + 1);
    } else if (!rest.startsWith('[')) {
      const parts = rest.split(':');
      if (parts.length >= 4) { // host:port:user:pass (the password may contain ':')
        hostPort = `${parts[0]}:${parts[1]}`;
        username = parts[2];
        password = parts.slice(3).join(':');
      }
    }

    let host;
    let portText;
    if (hostPort.startsWith('[')) { // [ipv6]:port
      const close = hostPort.indexOf(']');
      if (close <= 1 || hostPort[close + 1] !== ':') throw new Error('expected [ipv6]:port');
      host = hostPort.slice(1, close);
      portText = hostPort.slice(close + 2);
    } else {
      const colon = hostPort.lastIndexOf(':');
      if (colon <= 0) throw new Error('expected host:port');
      host = hostPort.slice(0, colon);
      portText = hostPort.slice(colon + 1);
    }
    if (!host || /[\s/@]/.test(host)) throw new Error('bad host');
    const port = /^\d+$/.test(portText) ? Number(portText) : NaN;
    if (!(port >= 1 && port <= 65535)) throw new Error('bad port');
    // Chrome cannot log in to a SOCKS proxy; keep one rule for every worker.
    if (scheme === 'socks5' && username) {
      throw new Error('socks5 with a username is not supported; use an http proxy or IP-allowlisted socks5');
    }
    const proxy = { scheme, host, port, username, password };
    if (rotating) proxy.rotating = true;
    if (timezone) proxy.timezone = timezone;
    if (locale) proxy.locale = locale;
    return proxy;
  }

  // Blank lines and # comments are skipped. LOCAL is the browser's own connection, as
  // one more route. routes: null = own connection; no proxies means only that.
  function parseList(text) {
    const proxies = [];
    const errors = [];
    let local = false;
    String(text || '').split(/\r?\n/).forEach((rawLine, index) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      if (line.toUpperCase() === 'LOCAL') {
        local = true;
        return;
      }
      try {
        proxies.push(parseLine(line));
      } catch (err) {
        errors.push(`line ${index + 1}: ${err.message}`);
      }
    });
    const routes = proxies.length === 0 ? [null] : (local ? [null] : []).concat(proxies);
    return { proxies, errors, local, routes };
  }

  function hostPort(proxy) {
    return proxy.host.includes(':') ? `[${proxy.host}]:${proxy.port}` : `${proxy.host}:${proxy.port}`;
  }

  // Safe to log: no username or password.
  function label(proxy) {
    if (!proxy) return "the browser's own connection";
    return `proxy ${proxy.scheme} ${hostPort(proxy)}${proxy.rotating ? ' (rotating)' : ''}`;
  }

  // Stable route key for per-route state (cookies, cooldowns): no credentials.
  function routeOf(proxy) {
    if (!proxy) return 'direct';
    return `${proxy.scheme}://${hostPort(proxy)}`;
  }

  // Accept-Language value for a route's locale hint. A bare language such as "en"
  // must not repeat itself ("en;q=0.9" would be malformed-ish and looks odd).
  function acceptLanguage(locale) {
    if (!locale) return '';
    const tag = String(locale).trim();
    if (!tag) return '';
    const primary = tag.split('-')[0];
    if (!primary || primary.toLowerCase() === tag.toLowerCase()) return tag;
    return `${tag},${primary};q=0.9`;
  }

  function isValidIp(value) {
    if (typeof value !== 'string') return false;
    const ip = value.trim();
    if (!ip || ip.length > 45) return false;
    if (ip.includes(':')) return /^[0-9a-fA-F:.]+$/.test(ip) && ip.includes(':');
    const parts = ip.split('.');
    return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
  }

  // Parses an ipwho.is or ipinfo.io JSON response into the proxy's exit IP and
  // timezone. Returns null for anything that is not a valid profile.
  function parseGeoProfile(body) {
    try {
      const data = typeof body === 'string' ? JSON.parse(body) : body;
      if (!data || typeof data !== 'object' || data.success === false) return null;
      const ip = typeof data.ip === 'string' ? data.ip.trim() : '';
      if (!isValidIp(ip)) return null;
      let timezone = '';
      if (typeof data.timezone === 'string') timezone = data.timezone;
      else if (data.timezone && typeof data.timezone === 'object') timezone = data.timezone.id || '';
      timezone = String(timezone || '').trim();
      if (!timezone) return null;
      try {
        if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
          new Intl.DateTimeFormat('en-US', { timeZone: timezone });
        }
      } catch {
        return null;
      }
      return { ip, timezone };
    } catch {
      return null;
    }
  }

  // Chrome: a PAC script that sends only the PTC login site (and optionally the
  // geo-IP lookup hosts) through the proxy, so the rest of the browser keeps its
  // own connection.
  function pacScript(proxy, options) {
    const kind = { http: 'PROXY', https: 'HTTPS', socks5: 'SOCKS5' }[proxy.scheme];
    const target = JSON.stringify(`${kind} ${hostPort(proxy)}`);
    const hosts = ['access.pokemon.com'];
    if (options && options.geoLookup) hosts.push(...GEO_LOOKUP_HOSTS);
    const checks = hosts.map((host) => `host === ${JSON.stringify(host)}`).join(' || ');
    return `function FindProxyForURL(url, host) {\n  if (${checks}) return ${target};\n  return "DIRECT";\n}`;
  }

  // Firefox: the answer for proxy.onRequest. null (own connection) gives "direct".
  function firefoxProxyInfo(proxy) {
    if (!proxy) return { type: 'direct' };
    if (proxy.scheme === 'socks5') return { type: 'socks', host: proxy.host, port: proxy.port, proxyDNS: true };
    const info = { type: proxy.scheme, host: proxy.host, port: proxy.port };
    if (proxy.username) {
      const pair = `${proxy.username}:${proxy.password}`;
      info.proxyAuthorizationHeader = `Basic ${btoa(unescape(encodeURIComponent(pair)))}`;
    }
    return info;
  }

  const api = {
    parseLine, parseList, label, routeOf, acceptLanguage, pacScript, firefoxProxyInfo,
    GEO_LOOKUP_HOSTS, isValidIp, parseGeoProfile,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.proxies = api;
})(typeof self !== 'undefined' ? self : globalThis);
