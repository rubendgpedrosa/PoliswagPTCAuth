const test = require('node:test');
const assert = require('node:assert');
const { parseLine, parseList, label, pacScript, firefoxProxyInfo } = require('../lib/proxies');

test('parseLine reads every accepted form', () => {
  assert.deepStrictEqual(parseLine('1.2.3.4:8080'), { scheme: 'http', host: '1.2.3.4', port: 8080, username: '', password: '' });
  assert.deepStrictEqual(parseLine('p.example.com:3128:user:pa:ss'), { scheme: 'http', host: 'p.example.com', port: 3128, username: 'user', password: 'pa:ss' });
  assert.deepStrictEqual(parseLine('http://user:p@ss:word@host:80/'), { scheme: 'http', host: 'host', port: 80, username: 'user', password: 'p@ss:word' });
  assert.deepStrictEqual(parseLine('HTTPS://host:443'), { scheme: 'https', host: 'host', port: 443, username: '', password: '' });
  assert.deepStrictEqual(parseLine('socks5://10.0.0.1:1080'), { scheme: 'socks5', host: '10.0.0.1', port: 1080, username: '', password: '' });
  assert.deepStrictEqual(parseLine('u:p@[::1]:8080'), { scheme: 'http', host: '::1', port: 8080, username: 'u', password: 'p' });
});

test('ROTATING in front marks the proxy and keeps every form', () => {
  assert.deepStrictEqual(parseLine('ROTATING gate.example.com:7000:user:pass'),
    { scheme: 'http', host: 'gate.example.com', port: 7000, username: 'user', password: 'pass', rotating: true });
  assert.strictEqual(parseLine('rotating  socks5://h:1080').scheme, 'socks5');
  assert.strictEqual(label(parseLine('Rotating user:secret@h:1')), 'proxy http h:1 (rotating)');
  assert.strictEqual(parseLine('rotating.example.com:80').rotating, undefined);
  assert.strictEqual(parseList('ROTATING h:1').routes.length, 1);
});

test('parseList skips blanks, reports line numbers only, and reads LOCAL', () => {
  const r = parseList('\n# comment\nLOCAL\n1.2.3.4:8080\nuser:secret@nope\nftp://h:1\nsocks5://u:secret@h:1080\nh:99999\n');
  assert.strictEqual(r.proxies.length, 1);
  assert.strictEqual(r.errors.length, 4);
  assert.ok(r.errors[0].startsWith('line 5:'));
  assert.ok(!r.errors.some((e) => e.includes('secret')));
  assert.deepStrictEqual(r.routes, [null, r.proxies[0]]);
});

test('routes: no proxies is the own connection; without LOCAL only the proxies', () => {
  assert.deepStrictEqual(parseList('').routes, [null]);
  assert.deepStrictEqual(parseList('LOCAL').routes, [null]);
  assert.strictEqual(parseList('a:1\nb:2').routes.length, 2);
  assert.ok(!parseList('a:1').routes.includes(null));
});

test('label never shows the password', () => {
  assert.strictEqual(label(parseLine('user:secret@host:8080')), 'proxy http host:8080');
  assert.strictEqual(label(null), "the browser's own connection");
});

test('optional timezone and locale annotations are parsed', () => {
  const p = proxies.parseLine('user:pass@host:8080 TZ=Europe/London LANG=en-GB');
  assert.strictEqual(p.timezone, 'Europe/London');
  assert.strictEqual(p.locale, 'en-GB');
  assert.doesNotThrow(() => proxies.parseLine('host:8080 TZ=UTC LANG=pt-BR'));
  assert.throws(() => proxies.parseLine('host:8080 TZ=Not/AZone'));
  assert.throws(() => proxies.parseLine('host:8080 LANG=en_US'));
  assert.throws(() => proxies.parseLine('host:8080 something'));
});

test('acceptLanguage builds a coherent header and does not repeat a bare language', () => {
  assert.strictEqual(proxies.acceptLanguage('en-GB'), 'en-GB,en;q=0.9');
  assert.strictEqual(proxies.acceptLanguage('pt-BR'), 'pt-BR,pt;q=0.9');
  assert.strictEqual(proxies.acceptLanguage('en'), 'en');
  assert.strictEqual(proxies.acceptLanguage(''), '');
});

test('pacScript sends only the PTC site through the proxy', () => {
  const pac = pacScript(parseLine('https://user:secret@[::1]:443'));
  assert.ok(pac.includes('"HTTPS [::1]:443"'));
  assert.ok(pac.includes('"access.pokemon.com"'));
  assert.ok(!pac.includes('secret'));
  // The script works as Chrome runs it.
  const FindProxyForURL = new Function(`${pac}; return FindProxyForURL;`)();
  assert.strictEqual(FindProxyForURL('https://access.pokemon.com/login', 'access.pokemon.com'), 'HTTPS [::1]:443');
  assert.strictEqual(FindProxyForURL('https://example.com/', 'example.com'), 'DIRECT');
  assert.strictEqual(new Function(`${pacScript(parseLine('socks5://h:1080'))}; return FindProxyForURL;`)()('', 'access.pokemon.com'), 'SOCKS5 h:1080');
});

test('pacScript optionally routes the geo-IP lookup hosts through the same proxy', () => {
  const proxy = parseLine('http://user:secret@host:8080');
  const pac = pacScript(proxy, { geoLookup: true });
  assert.ok(pac.includes('"access.pokemon.com"'));
  assert.ok(pac.includes('"ipwho.is"'));
  assert.ok(pac.includes('"ipinfo.io"'));
  assert.ok(!pac.includes('secret'));
  const FindProxyForURL = new Function(`${pac}; return FindProxyForURL;`)();
  assert.strictEqual(FindProxyForURL('https://ipwho.is/', 'ipwho.is'), 'PROXY host:8080');
  assert.strictEqual(FindProxyForURL('https://ipinfo.io/json', 'ipinfo.io'), 'PROXY host:8080');
  assert.strictEqual(FindProxyForURL('https://example.com/', 'example.com'), 'DIRECT');
  const plain = new Function(`${pacScript(proxy)}; return FindProxyForURL;`)();
  assert.strictEqual(plain('https://ipwho.is/', 'ipwho.is'), 'DIRECT');
});

test('parseGeoProfile reads ipwho.is and ipinfo.io shapes and rejects invalid values', () => {
  assert.deepStrictEqual(
    proxies.parseGeoProfile(JSON.stringify({
      ip: '203.0.113.10', success: true, timezone: { id: 'Europe/Lisbon' },
    })),
    { ip: '203.0.113.10', timezone: 'Europe/Lisbon' }
  );
  assert.deepStrictEqual(
    proxies.parseGeoProfile({ ip: '198.51.100.7', timezone: 'America/New_York' }),
    { ip: '198.51.100.7', timezone: 'America/New_York' }
  );
  assert.strictEqual(proxies.parseGeoProfile({ ip: '203.0.113.10', success: false, timezone: 'UTC' }), null);
  assert.strictEqual(proxies.parseGeoProfile({ ip: 'not-an-ip', timezone: 'UTC' }), null);
  assert.strictEqual(proxies.parseGeoProfile({ ip: '203.0.113.10', timezone: 'Not/AZone' }), null);
  assert.strictEqual(proxies.parseGeoProfile('not json'), null);
});

test('firefoxProxyInfo carries the password only in the proxy header', () => {
  assert.deepStrictEqual(firefoxProxyInfo(null), { type: 'direct' });
  assert.deepStrictEqual(firefoxProxyInfo(parseLine('host:8080')), { type: 'http', host: 'host', port: 8080 });
  const info = firefoxProxyInfo(parseLine('user:pässwörd@host:8080'));
  assert.strictEqual(Buffer.from(info.proxyAuthorizationHeader.slice(6), 'base64').toString('utf8'), 'user:pässwörd');
  assert.deepStrictEqual(firefoxProxyInfo(parseLine('socks5://h:1080')), { type: 'socks', host: 'h', port: 1080, proxyDNS: true });
});
