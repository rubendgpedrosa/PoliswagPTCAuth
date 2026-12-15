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
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.pageLogic = api;
})(typeof self !== 'undefined' ? self : globalThis);
