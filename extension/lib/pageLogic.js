// Pure page logic. Loads both as a classic browser script (sets globalThis.pageLogic)
// and as a CommonJS module (module.exports) for unit tests.
(function (root) {
  'use strict';

  function extractLoginCode(html) {
    if (typeof html !== 'string') return null;
    // PTC embeds the code as pokemongo://state=<state>,code=<code> inside HTML.
    // Stop each value at the first delimiter (quote, whitespace, tag, &, comma, #, or end) so
    // this works whether the URL sits in a single- or double-quoted attribute.
    const m = html.match(/pokemongo:\/\/state=[^,'"\s<]*,code=([^'"\s<&,#]+)/);
    if (!m || !m[1]) return null;
    let code = m[1];
    try { code = decodeURIComponent(code); } catch {}
    return code;
  }

  // Wording of a bot-check page that a person can solve. Several wordings carry none of
  // the others. A hard block ("Error 15", "Access denied") is not here: nobody can solve
  // it, so it stays unknown and the login times out without calling a person.
  const CHALLENGE_MARKERS = [
    'pardon our interruption',
    'request unsuccessful',
    'incapsula incident',
    'incident id',
    'please verify you are a human',
    'verify you are human',
    'checking your browser',
    'browsing activity seemed unusual',
    'bot protection',
    'we apologize for the interruption',
  ];

  // Imperva's hard block: "Access denied — Error 15 — This request was blocked by
  // our security service", with an incident id. Nobody can solve it, so it must not
  // be reported as a challenge that a person could clear.
  // Only phrases unique to that page: "access denied" alone also appears in ordinary
  // error copy, so it is deliberately not a marker.
  const HARD_BLOCK_MARKERS = [
    'error 15',
    'blocked by our security service',
  ];

  // Imperva reports its edge error code as edet=<n> in the block URL/HTML. The
  // codes below follow the Incapsula error table; the categories tell a worker
  // whether a failure is an IP/WAF refusal, rate limiting, a captcha or a proxy
  // problem, so route handling and logs do not treat every block the same.
  const IMPERVA_ERROR_CODES = {
    3: { reason: 'error processing the request', category: 'edge' },
    4: { reason: 'the request could not be fully read', category: 'edge' },
    5: { reason: 'error processing the server response', category: 'edge' },
    8: { reason: 'the proxy failed to connect (TCP reset)', category: 'proxy' },
    9: { reason: 'error code 9', category: 'edge' },
    12: { reason: 'captcha', category: 'challenge' },
    14: { reason: 'blocked by the security service', category: 'blocked' },
    15: { reason: 'general bot protection', category: 'blocked' },
    16: { reason: 'IP permanently blocked', category: 'blocked' },
    17: { reason: 'IP rate-limited', category: 'rate_limited' },
    18: { reason: 'the site cannot be served', category: 'edge' },
    20: { reason: 'the proxy failed to connect (TCP timeout)', category: 'proxy' },
    22: { reason: 'the proxy failed to resolve the site', category: 'proxy' },
    23: { reason: 'the proxy failed to resolve the site (duplicate host names)', category: 'proxy' },
    24: { reason: 'the proxy failed to resolve the site (invalid CNAME)', category: 'proxy' },
    26: { reason: 'the proxy failed to connect (SSL failed)', category: 'proxy' },
    29: { reason: 'SSL is not supported', category: 'proxy' },
    30: { reason: 'the proxy has no web server IP', category: 'proxy' },
    31: { reason: 'port not supported', category: 'proxy' },
    32: { reason: 'the proxy failed to connect', category: 'proxy' },
    33: { reason: 'timeout reading the request body', category: 'proxy' },
    35: { reason: 'the origin certificate is not valid', category: 'edge' },
    36: { reason: 'the site needs IPv6', category: 'edge' },
    37: { reason: 'the origin server is reserved for another account', category: 'edge' },
    38: { reason: 'the domain was blacklisted', category: 'edge' },
    39: { reason: 'the domain points to the wrong DNS records', category: 'edge' },
    40: { reason: 'the origin SSL certificate is for a different domain', category: 'edge' },
    41: { reason: 'the site does not support non-SNI connections', category: 'edge' },
    42: { reason: 'the site requires a client certificate', category: 'edge' },
    43: { reason: 'too many simultaneous connections', category: 'edge' },
    44: { reason: 'CDN loop detected', category: 'edge' },
  };

  // Pull the Imperva/Incapsula error code out of a URL, page HTML or visible text.
  // Returns null when the page is not an Imperva error page, so callers can keep
  // normal block wording unchanged when no edet= code is present.
  function parseImpervaError(html, url, visibleText) {
    const sources = [url, html, visibleText]
      .filter((value) => typeof value === 'string' && value.length > 0);
    let code = '';
    for (const source of sources) {
      const match = /(?:[?&]|\b)edet=(\d+)/i.exec(source);
      if (match) { code = match[1]; break; }
    }
    if (!code) {
      // Errors 15, 16 and 17 share the "security service" sentence: read the number first.
      const text = sources.join('\n');
      const match = /\berror\s*(1[567])\b/i.exec(text);
      if (match) code = match[1];
      else if (/blocked by our security service/i.test(text)) code = '15';
    }
    if (!code) return null;
    const known = IMPERVA_ERROR_CODES[code];
    return {
      code,
      reason: known ? known.reason : 'unknown Imperva error',
      category: known ? known.category : 'edge',
    };
  }

  // PTC's own 403 (bad account) also passes through Imperva and carries x-iinfo, but only
  // an edge block has B15 there and no charset. Same rule as Protocol.blockReason (Android).
  function isPtcRefusal(status, headers) {
    const iinfo = (headers && headers['x-iinfo']) || '';
    const type = (headers && headers['content-type']) || '';
    return status === 403 && iinfo !== '' && !(/\bB15\b/.test(iinfo) && !/charset/i.test(type));
  }

  // Error 15 is sometimes Imperva's JS-check interstitial rather than a final
  // refusal. Workers may reload once after the challenge script runs; other codes
  // (permanent IP block, rate limit, captcha) are handled without an automatic retry.
  function isRetryableImpervaError(info) {
    return !!(info && info.code === '15');
  }

  // hCaptcha draws its widget and its challenge inside a cross-origin
  // newassets.hcaptcha.com iframe, so none of its wording reaches visibleText or this
  // document's HTML: a page carrying one cannot be recognised by text at all. What this
  // document does hold is the frame's own src and the response field the form submits.
  // The loader script (js.hcaptcha.com/1/api.js) carries neither, so these markers mean
  // the widget itself is on the page.
  const HCAPTCHA_MARKERS = [
    'hcaptcha.html',
    'h-captcha',
  ];

  // True for the hCaptcha frame request. It is rendered inside a cross-origin
  // Imperva iframe, so the top document can neither see its text nor reliably see
  // this request from page script. Workers watch network requests for it instead.
  function isHCaptchaRequest(rawUrl) {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return false;
    }
    const host = url.hostname.toLowerCase();
    if (host !== 'hcaptcha.com' && !host.endsWith('.hcaptcha.com')) return false;
    return url.pathname.includes('hcaptcha.html');
  }

  // Imperva's activation script/resource lives on the login origin at
  // /_Incapsula_Resource (case-insensitive). Workers only ever load that exact
  // same-origin path; anything else is refused so a page cannot make us inject an
  // arbitrary script or follow a redirect to another host.
  function normalizeImpervaResourceUrl(rawUrl, baseUrl) {
    if (typeof rawUrl !== 'string') return '';
    const candidate = rawUrl.trim().replace(/&amp;/g, '&');
    if (!candidate || candidate.length > 1200) return '';
    let parsed;
    try {
      parsed = new URL(candidate, baseUrl || 'https://access.pokemon.com/');
    } catch {
      return '';
    }
    if (parsed.protocol !== 'https:') return '';
    if (parsed.hostname.toLowerCase() !== 'access.pokemon.com') return '';
    if (parsed.username || parsed.password) return '';
    const path = parsed.pathname.toLowerCase();
    if (path !== '/_incapsula_resource' && !path.startsWith('/_incapsula_resource/')) return '';
    return parsed.href;
  }

  function isImpervaResourceUrl(rawUrl, baseUrl) {
    return normalizeImpervaResourceUrl(rawUrl, baseUrl) !== '';
  }

  // Finds the first same-origin /_Incapsula_Resource reference in page HTML (for
  // example a script src or an inline string). Returns the absolute URL or ''.
  function findImpervaResource(html, baseUrl) {
    if (typeof html !== 'string' || html.length === 0) return '';
    const re = /(?:https?:\/\/[^\s"'<>]+)?\/_incapsula_resource(?:\?[^"'\s<>]*)?/ig;
    let match;
    let seen = 0;
    while ((match = re.exec(html)) && seen < 5) {
      seen += 1;
      let candidate = match[0].replace(/&amp;/g, '&').replace(/[),;]+$/, '');
      if (candidate.startsWith('//')) candidate = `https:${candidate}`;
      const url = normalizeImpervaResourceUrl(candidate, baseUrl);
      if (url) return url;
    }
    return '';
  }

  // A short, value-free summary of an unrecognized or failed page for worker logs.
  // Never includes form field values, cookies, or query strings.
  function describePage(html, visibleText) {
    const h = typeof html === 'string' ? html : '';
    const text = (typeof visibleText === 'string' ? visibleText : '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
    const titleMatch = h.match(/<title[^>]*>([^<]*)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const flags = [];
    if (/type\s*=\s*["']?password/i.test(h)) flags.push('password');
    if (/name\s*=\s*["']?(username|email)|id\s*=\s*["']?username/i.test(h)) flags.push('username');
    if (/h-captcha|hcaptcha/i.test(h)) flags.push('hcaptcha');
    if (/allow_submit|id\s*=\s*["']?accept/i.test(h)) flags.push('consent');
    if (/aria-invalid\s*=\s*["']?true/i.test(h)) flags.push('invalid-field');
    return `title="${title}" text="${text}" fields=${flags.join(',') || '-'}`;
  }

  function classifyPage(html, visibleText) {
    const h = typeof html === 'string' ? html : '';
    const low = h.toLowerCase();
    const text = typeof visibleText === 'string' ? visibleText.toLowerCase() : low;
    if (extractLoginCode(h)) return 'success';
    if (HARD_BLOCK_MARKERS.some((marker) => text.includes(marker))) return 'blocked';
    if (CHALLENGE_MARKERS.some((marker) => text.includes(marker))) return 'challenge';
    // Keep these phrases visible-text only: the HTML can carry unrelated strings in
    // embedded scripts. Wording varies; cover common variants without matching the
    // ordinary "forgot password" copy.
    if (
      text.includes('your username or password is incorrect') ||
      text.includes('your account has been disabled') ||
      text.includes('incorrect username or password') ||
      text.includes('incorrect email or password') ||
      text.includes('invalid username or password') ||
      text.includes('invalid email or password') ||
      text.includes('wrong username or password') ||
      text.includes('username or password is incorrect') ||
      text.includes('email or password is incorrect') ||
      text.includes('incorrect password') ||
      text.includes('invalid password') ||
      text.includes('wrong password')
    ) return 'invalid';
    if (text.includes('unable to log you in to this account')) return 'banned';
    // The login form may be one page with both fields or two steps (username first,
    // password after submit). PTC marks them with name/type, id or classes.
    if (low.includes('name="password"') || low.includes("name='password'") || low.includes('type="password"') ||
        low.includes('password-input')) return 'login';
    if (low.includes('name="username"') || low.includes('id="username"') ||
        low.includes('name="email"') || low.includes('type="email"') || low.includes('id="email"') ||
        low.includes('username-input')) return 'login';
    // After the login checks: a login page can carry an id="accept" control (for
    // example a cookie banner), and the consent page has no username or password field.
    if (low.includes('allow_submit') || low.includes('id="accept"')) return 'consent';
    // After the form checks, so a page we can still work is submitted (PTC puts the
    // challenge after the submit). Reported as a challenge rather than unknown: a person
    // can clear it, and unknown is what the stuck detector fails the login on.
    if (HCAPTCHA_MARKERS.some((marker) => low.includes(marker))) return 'challenge';
    return 'unknown';
  }

  // Calls onStuck once when the page has stayed 'unknown' (no login form, no
  // recognizable answer) for ms. A block page with wording we do not know lands
  // here, so the login fails fast instead of hanging until the server timeout.
  // note(state) must be called on every classification; cancel() when done.
  function createStuckDetector(onStuck, ms) {
    let timer = null;
    const stop = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    return {
      note(state) {
        if (state === 'unknown') {
          if (timer === null) timer = setTimeout(() => { timer = null; onStuck(); }, ms);
        } else {
          stop();
        }
      },
      cancel: stop,
    };
  }

  // True when a main-frame load error ends the login: the proxy or the connection
  // failed. An aborted load does not (a redirect or a reload replaced it), and the
  // pokemongo:// link never loads in a browser. Firefox gives the abort as a number.
  function isLoadFailure(error, url) {
    if (/^pokemongo:/i.test(url || '')) return false;
    return !/ERR_ABORTED|NS_BINDING_ABORTED|2152398850/.test(error || '');
  }

  const api = {
    extractLoginCode, classifyPage, createStuckDetector, isLoadFailure, isHCaptchaRequest, describePage,
    parseImpervaError, isPtcRefusal, isRetryableImpervaError,
    normalizeImpervaResourceUrl, isImpervaResourceUrl, findImpervaResource,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.pageLogic = api;
})(typeof self !== 'undefined' ? self : globalThis);
