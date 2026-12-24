const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ASSET = path.join(
  __dirname, '..', '..', 'android', 'app', 'src', 'main', 'assets', 'proxy_align.js'
);
const SOURCE = fs.readFileSync(ASSET, 'utf8');
function makeSandbox() {
  const sandbox = {
    console,
    Math,
    Date,
    Intl,
    Proxy,
    Reflect,
    Object,
    Array,
    String,
    Number,
    Map,
    WeakMap,
    Promise,
    isFinite,
    __root: {},
  };
  vm.createContext(sandbox);
  vm.runInContext('globalThis.window = globalThis;', sandbox);
  return sandbox;
}

function runShim(sandbox, config) {
  const code = `
    (function (self, globalThis, module, exports) {
${SOURCE}
    })(__root, __root, undefined, undefined);
    __root.proxyAlign.installProxyShim(${JSON.stringify(config)});
  `;
  vm.runInContext(code, sandbox);
}

function installInSandbox(config) {
  const sandbox = makeSandbox();
  runShim(sandbox, config);
  return sandbox;
}

test('proxyAlign aligns Intl timezone and Date offsets with the proxy timezone', () => {
  const sandbox = installInSandbox({ timezone: 'America/New_York' });
  const tz = vm.runInContext('Intl.DateTimeFormat().resolvedOptions().timeZone', sandbox);
  assert.strictEqual(tz, 'America/New_York');
  const explicit = vm.runInContext("Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }).resolvedOptions().timeZone", sandbox);
  assert.strictEqual(explicit, 'UTC');
  const winterOffset = vm.runInContext('new Date(Date.UTC(2025, 0, 15, 12, 0, 0)).getTimezoneOffset()', sandbox);
  assert.strictEqual(winterOffset, 300);
  const summerOffset = vm.runInContext('new Date(Date.UTC(2025, 6, 15, 12, 0, 0)).getTimezoneOffset()', sandbox);
  assert.strictEqual(summerOffset, 240);
  const text = vm.runInContext('new Date(Date.UTC(2025, 0, 15, 12, 0, 0)).toString()', sandbox);
  assert.ok(text.includes('Wed Jan 15 2025 07:00:00 GMT-0500'), text);
  const formatted = vm.runInContext("new Date(Date.UTC(2025, 0, 15, 12, 0, 0)).toLocaleString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })", sandbox);
  assert.strictEqual(formatted, '07:00');
});

test('proxyAlign applies the route locale to Intl by default', () => {
  const sandbox = installInSandbox({ timezone: 'Europe/Lisbon', locale: 'pt-BR' });
  const locale = vm.runInContext('Intl.DateTimeFormat().resolvedOptions().locale', sandbox);
  assert.strictEqual(locale, 'pt-BR');
  const explicit = vm.runInContext("Intl.DateTimeFormat('en-US').resolvedOptions().locale", sandbox);
  assert.strictEqual(explicit, 'en-US');
});
