const test = require('node:test');
const assert = require('node:assert');
const { extractLoginCode, classifyPage, createStuckDetector, isLoadFailure } = require('../lib/pageLogic');

test('extractLoginCode pulls the code from a pokemongo redirect string', () => {
  const html = `<a href="pokemongo://state=abc,code=THE_CODE_123">continue</a>`;
  assert.strictEqual(extractLoginCode(html), 'THE_CODE_123');
});

test('extractLoginCode returns null when there is no code', () => {
  assert.strictEqual(extractLoginCode('<html>nothing here</html>'), null);
  assert.strictEqual(extractLoginCode(null), null);
});

test('extractLoginCode stops at &, comma, and # delimiters', () => {
  assert.strictEqual(extractLoginCode('pokemongo://state=abc,code=CODE1&extra=1'), 'CODE1');
  assert.strictEqual(extractLoginCode('pokemongo://state=abc,code=CODE2,other=2'), 'CODE2');
  assert.strictEqual(extractLoginCode('pokemongo://state=abc,code=CODE3#frag'), 'CODE3');
});

test('extractLoginCode decodes URI-encoded codes and tolerates malformed escapes', () => {
  assert.strictEqual(extractLoginCode('pokemongo://state=abc,code=ABC%2B123%3D'), 'ABC+123=');
  assert.strictEqual(extractLoginCode('pokemongo://state=abc,code=BAD%ZZCODE'), 'BAD%ZZCODE');
});

test('classifyPage detects success when a code is present', () => {
  assert.strictEqual(classifyPage(`x pokemongo://state=s,code=c '`), 'success');
});

test('classifyPage detects an Imperva challenge', () => {
  assert.strictEqual(classifyPage('Request unsuccessful. Incapsula incident ID: 123'), 'challenge');
});

test('classifyPage detects a visible human verification challenge', () => {
  assert.strictEqual(classifyPage('<html></html>', 'Please verify you are a human'), 'challenge');
});

test('classifyPage detects the "Pardon Our Interruption" block page', () => {
  const text = 'Pardon Our Interruption. As you were browsing something about your browser made us think you were a bot.';
  assert.strictEqual(classifyPage('<html></html>', text), 'challenge');
});

test('classifyPage detects the other live Imperva block wordings', () => {
  assert.strictEqual(classifyPage('<html></html>', 'Request unsuccessful. Incapsula incident ID: 123'), 'challenge');
  assert.strictEqual(classifyPage('<html></html>', 'Your browsing activity seemed unusual.'), 'challenge');
  assert.strictEqual(classifyPage('<html></html>', 'We apologize for the interruption'), 'challenge');
});

test('classifyPage marks the Imperva hard block and never calls a person for it', () => {
  // Its own state, so the worker fails fast instead of waiting out the timeout, and
  // no challenge notification is sent: nobody can solve Error 15.
  assert.strictEqual(classifyPage('<html></html>', 'Access denied. Error 15'), 'blocked');
  assert.strictEqual(classifyPage('<html></html>', 'You have been blocked'), 'unknown');
});

test('classifyPage detects the hCaptcha widget that renders outside the page text', () => {
  // The widget and its challenge live in a cross-origin newassets.hcaptcha.com iframe,
  // so no wording of it reaches this document. Only the frame's src and the response
  // field do, and that is all a page needs to be recognised as a challenge.
  const widget = '<div class="h-captcha" data-sitekey="dd6e16a7">' +
    '<iframe src="https://newassets.hcaptcha.com/captcha/v1/b6b44e85/static/hcaptcha.html#frame=checkbox"></iframe>' +
    '</div><textarea id="h-captcha-response" name="h-captcha-response"></textarea>';
  assert.strictEqual(classifyPage(`<html><body>${widget}</body></html>`, ''), 'challenge');
  assert.strictEqual(classifyPage('<html><body><textarea name="h-captcha-response"></textarea></body></html>', ''), 'challenge');
});

test('classifyPage still submits a login form that carries the hCaptcha loader', () => {
  // The loader script alone proves nothing, and a workable form is worth submitting:
  // PTC asks for the widget only after the credentials are in.
  const html = '<script src="https://js.hcaptcha.com/1/api.js"></script>' +
    '<input name="username"><input name="password" type="password">';
  assert.strictEqual(classifyPage(html, 'Username Password'), 'login');
});

test('classifyPage keeps the Imperva hard block ahead of hCaptcha', () => {
  const html = '<textarea name="h-captcha-response"></textarea>';
  assert.strictEqual(classifyPage(html, 'Access denied. Error 15'), 'blocked');
});

test('classifyPage does not flag normal pages that reference Incapsula resources', () => {
  const html = '<input name="email"><input name="password" type="password"><script src="/_Incapsula_Resource"></script>';
  assert.strictEqual(classifyPage(html, 'Username Password'), 'login');
});

test('classifyPage detects invalid credentials', () => {
  assert.strictEqual(classifyPage('<p>Your username or password is incorrect.</p>'), 'invalid');
});

test('classifyPage detects a banned account', () => {
  assert.strictEqual(classifyPage('We are unable to log you in to this account. Please contact Customer Service'), 'banned');
});

test('classifyPage uses visibleText for invalid/banned and ignores hidden HTML strings', () => {
  const loginHtml = '<input name="email"><input name="password" type="password">' +
    '<script>const errs = ["Your username or password is incorrect", "Your account has been disabled", "Unable to log you in to this account"];</script>';
  assert.strictEqual(classifyPage(loginHtml, 'Sign in Username Password'), 'login');
  assert.strictEqual(classifyPage('<html></html>', 'Your username or password is incorrect.'), 'invalid');
  assert.strictEqual(classifyPage('<html></html>', 'Your account has been disabled.'), 'invalid');
  assert.strictEqual(classifyPage('<html></html>', 'Unable to log you in to this account.'), 'banned');
});

test('classifyPage keeps consent and login detection on HTML even when visibleText is provided', () => {
  assert.strictEqual(classifyPage('<input type="submit" name="allow_submit" value="Allow">', 'Continue'), 'consent');
  assert.strictEqual(classifyPage('<input name="email"><input type="password">', 'Sign in'), 'login');
});

test('classifyPage detects the consent page', () => {
  assert.strictEqual(classifyPage('<input type="submit" name="allow_submit" value="Allow">'), 'consent');
});

test('classifyPage detects the login form', () => {
  assert.strictEqual(classifyPage('<input name="email"><input name="password" type="password">'), 'login');
});

test('classifyPage detects the Imperva hard block as blocked, not challenge', () => {
  const html = '<h1>Access denied</h1><h2>Error 15</h2><p>This request was blocked by our security service</p><p>Incident ID: 4559</p>';
  assert.strictEqual(pageLogic.classifyPage(html, 'Access denied Error 15 This request was blocked by our security service Incident ID: 4559'), 'blocked');
});

test('classifyPage does not treat ordinary error copy as a hard block', () => {
  const html = '<p>Access denied</p><input name="email" type="email"><input name="password" type="password">';
  assert.strictEqual(pageLogic.classifyPage(html, 'Access denied'), 'login');
});

test('classifyPage returns unknown for an unrecognized page', () => {
  assert.strictEqual(classifyPage('<html><body>loading…</body></html>'), 'unknown');
});

test('createStuckDetector fires once when the page stays unknown', async () => {
  let fired = 0;
  const d = createStuckDetector(() => { fired += 1; }, 30);
  d.note('unknown');
  d.note('unknown');
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(fired, 1);
});

test('createStuckDetector resets when the page becomes known, and cancel stops it', async () => {
  let fired = 0;
  const d = createStuckDetector(() => { fired += 1; }, 30);
  d.note('unknown');
  d.note('login'); // recovered before the timeout
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(fired, 0);
  d.note('unknown');
  d.cancel();
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(fired, 0);
});

test('classifyPage detects the login form by id/class markers (PTC two-step form)', () => {
  assert.strictEqual(classifyPage('<input id="email" class="username-input" type="text">', ''), 'login');
  assert.strictEqual(classifyPage('<input name="username" type="text">', ''), 'login');
  assert.strictEqual(classifyPage('<input id="username">', ''), 'login');
  assert.strictEqual(classifyPage('<button id="accept">OK</button><input name="username"><input type="password">', ''), 'login');
  assert.strictEqual(classifyPage('<button id="accept">Allow</button>', ''), 'consent');
  assert.strictEqual(classifyPage('<input class="password-input" type="password">', ''), 'login');
  assert.strictEqual(classifyPage('<input type="email" name="email">', ''), 'login');
});

test('classifyPage detects the consent checkbox #accept', () => {
  assert.strictEqual(classifyPage('<input id="accept" type="checkbox">', ''), 'consent');
});

test('isLoadFailure: a load error ends the login, an aborted load does not', () => {
  assert.strictEqual(isLoadFailure('net::ERR_PROXY_CONNECTION_FAILED', 'https://access.pokemon.com/oauth2/auth'), true);
  assert.strictEqual(isLoadFailure('net::ERR_TUNNEL_CONNECTION_FAILED', 'https://access.pokemon.com/login'), true);
  assert.strictEqual(isLoadFailure('Error code 2152398861', 'https://access.pokemon.com/login'), true);
  assert.strictEqual(isLoadFailure('net::ERR_ABORTED', 'https://access.pokemon.com/login'), false);
  assert.strictEqual(isLoadFailure('NS_BINDING_ABORTED', 'https://access.pokemon.com/login'), false);
  assert.strictEqual(isLoadFailure('Error code 2152398850', 'https://access.pokemon.com/login'), false);
  assert.strictEqual(isLoadFailure('net::ERR_UNKNOWN_URL_SCHEME', 'pokemongo://state=s,code=c'), false);
});

test('isHCaptchaRequest matches only the hCaptcha frame document', () => {
  assert.strictEqual(
    pageLogic.isHCaptchaRequest('https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html'),
    true
  );
  assert.strictEqual(pageLogic.isHCaptchaRequest('https://js.hcaptcha.com/1/api.js'), false);
  assert.strictEqual(pageLogic.isHCaptchaRequest('https://hcaptcha.com.example.net/x/hcaptcha.html'), false);
  assert.strictEqual(pageLogic.isHCaptchaRequest('https://access.pokemon.com/login'), false);
  assert.strictEqual(pageLogic.isHCaptchaRequest(null), false);
});

test('Imperva resource URLs must stay on the PTC login origin and exact resource path', () => {
  assert.strictEqual(
    pageLogic.normalizeImpervaResourceUrl('/_Incapsula_Resource?SWCGHOEL=abc&amp;x=1', 'https://access.pokemon.com/login'),
    'https://access.pokemon.com/_Incapsula_Resource?SWCGHOEL=abc&x=1',
  );
  assert.strictEqual(
    pageLogic.normalizeImpervaResourceUrl('https://access.pokemon.com/_incapsula_resource', 'https://access.pokemon.com/'),
    'https://access.pokemon.com/_incapsula_resource',
  );
  for (const bad of [
    'http://access.pokemon.com/_Incapsula_Resource',
    'https://evil.example/_Incapsula_Resource',
    'https://access.pokemon.com/other/_Incapsula_Resource',
    'https://user:pass@access.pokemon.com/_Incapsula_Resource',
    '/_Incapsula_Resource/../../other',
    '',
  ]) {
    assert.strictEqual(pageLogic.normalizeImpervaResourceUrl(bad, 'https://access.pokemon.com/'), '', bad);
  }
});

test('findImpervaResource finds a same-origin resource reference in HTML', () => {
  const html = '<div>blocked</div><script src="/_Incapsula_Resource?SWCGHOEL=abc&amp;d=access.pokemon.com"></script>';
  assert.strictEqual(
    pageLogic.findImpervaResource(html, 'https://access.pokemon.com/login'),
    'https://access.pokemon.com/_Incapsula_Resource?SWCGHOEL=abc&d=access.pokemon.com',
  );
  assert.strictEqual(
    pageLogic.findImpervaResource('<script src="https://evil.example/_Incapsula_Resource"></script>', 'https://access.pokemon.com/'),
    '',
  );
  assert.strictEqual(pageLogic.findImpervaResource('<html>no resource</html>', 'https://access.pokemon.com/'), '');
  assert.strictEqual(pageLogic.findImpervaResource('', 'https://access.pokemon.com/'), '');
});

test('parseImpervaError reads edet codes from page text, HTML, or the URL', () => {
  assert.deepStrictEqual(pageLogic.parseImpervaError('', 'https://access.pokemon.com/?edet=15&x=1', ''),
    { code: '15', reason: 'general bot protection', category: 'blocked' });
  assert.deepStrictEqual(pageLogic.parseImpervaError('<p>edet=17&amp;foo=1</p>'),
    { code: '17', reason: 'IP rate-limited', category: 'rate_limited' });
  assert.deepStrictEqual(pageLogic.parseImpervaError('<html></html>', '', 'edet=16 ...'),
    { code: '16', reason: 'IP permanently blocked', category: 'blocked' });
  assert.strictEqual(pageLogic.parseImpervaError('', '', 'edet=8').category, 'proxy');
  assert.strictEqual(pageLogic.parseImpervaError('', '', 'edet=12').category, 'challenge');
  assert.deepStrictEqual(pageLogic.parseImpervaError('<html></html>', '', 'Access denied. Error 15'),
    { code: '15', reason: 'general bot protection', category: 'blocked' });
  const refused = 'This request was blocked by our security service';
  assert.strictEqual(pageLogic.parseImpervaError('', '', `Access denied. Error 16. ${refused}`).code, '16');
  assert.strictEqual(pageLogic.parseImpervaError('', '', `${refused}. Error 17`).code, '17');
  assert.strictEqual(pageLogic.parseImpervaError('', '', refused).code, '15');
  assert.strictEqual(pageLogic.parseImpervaError('<p>Sign in</p>', 'https://access.pokemon.com/login', 'Sign in'), null);
});

test('isPtcRefusal separates a refused account from a blocked IP', () => {
  const iinfo = '9-123-0 0NNN RT(1 2) q(0 0 0 -1) r(0 0) ';
  const html = 'text/html; charset=utf-8';
  assert.strictEqual(pageLogic.isPtcRefusal(403, { 'x-iinfo': iinfo, 'content-type': html }), true);
  assert.strictEqual(pageLogic.isPtcRefusal(403, { 'x-iinfo': `${iinfo}B15(4,200,0) U18`, 'content-type': 'text/html' }), false);
  assert.strictEqual(pageLogic.isPtcRefusal(403, { 'content-type': html }), false);
  assert.strictEqual(pageLogic.isPtcRefusal(429, { 'x-iinfo': iinfo, 'content-type': html }), false);
});

test('isRetryableImpervaError allows only one JS-check candidate: Error 15', () => {
  assert.strictEqual(pageLogic.isRetryableImpervaError({ code: '15' }), true);
  assert.strictEqual(pageLogic.isRetryableImpervaError({ code: '16' }), false);
  assert.strictEqual(pageLogic.isRetryableImpervaError({ code: '17' }), false);
  assert.strictEqual(pageLogic.isRetryableImpervaError(null), false);
});

test('classifyPage recognizes additional invalid-credential wordings', () => {
  assert.strictEqual(classifyPage('<html></html>', 'Incorrect email or password.'), 'invalid');
  assert.strictEqual(classifyPage('<html></html>', 'Invalid password. Try again.'), 'invalid');
  assert.strictEqual(classifyPage('<p>Forgot password?</p><input type="password" name="password">', 'Forgot password?'), 'login');
});

test('describePage summarizes a failed page without field values', () => {
  const html = '<html><head><title>PTC Login</title></head><body>' +
    '<input name="username" value="secret-user"><input name="password" type="password" value="secret-pass">' +
    '<div aria-invalid="true">Try again</div></body></html>';
  const summary = pageLogic.describePage(html, 'Sign in Try again');
  assert.match(summary, /title="PTC Login"/);
  assert.match(summary, /text="Sign in Try again"/);
  assert.match(summary, /password/);
  assert.match(summary, /username/);
  assert.match(summary, /invalid-field/);
  assert.ok(!summary.includes('secret-user'));
  assert.ok(!summary.includes('secret-pass'));
});
