const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ASSET = path.join(
  __dirname, '..', '..', 'android', 'app', 'src', 'main', 'assets', 'proxy_align.js'
);
const SOURCE = fs.readFileSync(ASSET, 'utf8');
const proxyAlign = require(ASSET);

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

test('proxyAlign rewrites srflx and host candidates without leaking the real IP', () => {
  const exitIp = '203.0.113.10';
  const mdns = 'abcdef0123456789abcdef0123456789.local';
  const srflx = 'candidate:1 1 udp 1677722111 198.51.100.7 54321 typ srflx raddr 192.168.1.5 rport 54321 generation 0';
  const rewritten = proxyAlign.rewriteCandidateString(srflx, exitIp, mdns);
  assert.ok(rewritten.includes(' 203.0.113.10 54321 typ srflx '));
  assert.ok(!rewritten.includes('198.51.100.7'));
  assert.ok(!rewritten.includes('192.168.1.5'));

  const host = 'candidate:2 1 udp 2122260223 192.168.1.5 40000 typ host generation 0';
  const hostOut = proxyAlign.rewriteCandidateString(host, exitIp, mdns);
  assert.ok(hostOut.includes(' ' + mdns + ' 40000 typ host '));
  assert.ok(!hostOut.includes('192.168.1.5'));

  const mdnsHost = 'candidate:3 1 udp 2122260223 aaaa-bbbb.local 40001 typ host';
  assert.strictEqual(proxyAlign.rewriteCandidateString(mdnsHost, exitIp, mdns), mdnsHost);

  const sdp = 'v=0\r\na=candidate:1 1 udp 1677722111 198.51.100.7 54321 typ srflx raddr 192.168.1.5 rport 54321\r\na=end';
  const sdpOut = proxyAlign.rewriteSdp(sdp, exitIp, mdns);
  assert.ok(sdpOut.includes('a=candidate:1 1 udp 1677722111 203.0.113.10 54321 typ srflx'));
  assert.ok(!sdpOut.includes('198.51.100.7'));
});

test('proxyAlign aligns Intl timezone and Date offsets with the proxy timezone', () => {
  const sandbox = installInSandbox({ timezone: 'America/New_York', exitIp: '203.0.113.10' });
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

test('proxyAlign rewrites RTCPeerConnection candidate events to the proxy exit IP', () => {
  const sandbox = makeSandbox();
  vm.runInContext(`
    class FakePC {
      constructor() { this.onicecandidate = null; this.__listeners = []; FakePC.last = this; }
      addEventListener(type, fn) { this.__listeners.push(fn); }
      removeEventListener(type, fn) { this.__listeners = this.__listeners.filter((x) => x !== fn); }
      emit(candidate) { this.onicecandidate({ candidate }); }
    }
    globalThis.RTCPeerConnection = FakePC;
    globalThis.__FakePC = FakePC;
  `, sandbox);
  runShim(sandbox, { timezone: 'Europe/Lisbon', exitIp: '203.0.113.10' });
  vm.runInContext(`
    globalThis.__realCandidate = { candidate: 'candidate:1 1 udp 1677722111 198.51.100.7 54321 typ srflx raddr 192.168.1.5 rport 54321', address: '198.51.100.7' };
    var __pc = new RTCPeerConnection();
    var __seen = null;
    __pc.onicecandidate = function (ev) { __seen = { candidate: ev.candidate.candidate, address: ev.candidate.address }; };
    __FakePC.last.emit(__realCandidate);
  `, sandbox);
  const seen = vm.runInContext('__seen', sandbox);
  assert.ok(seen.candidate.includes(' 203.0.113.10 54321 typ srflx '), seen.candidate);
  assert.strictEqual(seen.address, '203.0.113.10');
});

test('proxyAlign rewrites local-candidate getStats reports without leaking IPs', async () => {
  const sandbox = makeSandbox();
  vm.runInContext(`
    class FakePC {
      constructor() { this.onicecandidate = null; }
      addEventListener() {}
      removeEventListener() {}
      getStats() {
        return Promise.resolve(new Map([
          ['c1', {
            id: 'c1',
            type: 'local-candidate',
            candidateType: 'srflx',
            candidate: 'candidate:1 1 udp 1677722111 198.51.100.7 54321 typ srflx raddr 192.168.1.5 rport 54321',
            address: '198.51.100.7',
            relatedAddress: '192.168.1.5',
            ip: '198.51.100.7'
          }],
          ['c2', {
            id: 'c2',
            type: 'local-candidate',
            candidateType: 'host',
            candidate: 'candidate:2 1 udp 2122260223 192.168.1.5 40000 typ host',
            address: '192.168.1.5'
          }]
        ]));
      }
    }
    globalThis.RTCPeerConnection = FakePC;
  `, sandbox);
  runShim(sandbox, { timezone: 'Europe/Lisbon', exitIp: '203.0.113.10' });
  const result = await vm.runInContext(`
    new Promise(function (resolve) {
      var pc = new RTCPeerConnection();
      pc.getStats().then(function (report) {
        var srflx = report.get('c1');
        var host = report.get('c2');
        var forEachCount = 0;
        var forEachAddresses = [];
        report.forEach(function (stat) {
          forEachCount++;
          forEachAddresses.push(stat.address);
        });
        resolve({
          srflxCandidate: srflx.candidate,
          srflxAddress: srflx.address,
          srflxIp: srflx.ip,
          srflxRelated: srflx.relatedAddress,
          hostCandidate: host.candidate,
          hostAddress: host.address,
          forEachCount: forEachCount,
          forEachAddresses: forEachAddresses,
          entryCount: Array.from(report.entries()).length,
          size: report.size,
          isMapLike: typeof report.get === 'function' && typeof report.forEach === 'function'
        });
      });
    });
  `, sandbox);
  assert.ok(result.srflxCandidate.includes(' 203.0.113.10 54321 typ srflx '), result.srflxCandidate);
  assert.strictEqual(result.srflxAddress, '203.0.113.10');
  assert.strictEqual(result.srflxIp, '203.0.113.10');
  assert.ok(!result.srflxRelated.includes('192.168.1.5'));
  assert.ok(result.hostCandidate.includes('.local 40000 typ host'));
  assert.ok(!result.hostCandidate.includes('192.168.1.5'));
  assert.ok(result.hostAddress.endsWith('.local'));
  assert.strictEqual(result.forEachCount, 2);
  assert.ok(result.forEachAddresses.includes('203.0.113.10'));
  assert.strictEqual(result.entryCount, 2);
  assert.strictEqual(result.size, 2);
  assert.strictEqual(result.isMapLike, true);
});
