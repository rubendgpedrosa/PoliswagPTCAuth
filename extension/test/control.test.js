'use strict';

// Runs control.js and content.js as the browser does (classic scripts in one global
// scope) with a fake chrome API, to test the parts that depend on that API.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Answers every property and call with another stub, except the given real parts.
function stub(real = {}) {
  const cache = { ...real };
  return new Proxy(function () {}, {
    get(target, key) {
      if (key === 'then') return undefined;
      if (typeof key === 'symbol') return target[key];
      if (!(key in cache)) cache[key] = stub();
      return cache[key];
    },
    set(target, key, value) { cache[key] = value; return true; },
    apply: () => stub(),
  });
}

function loadControl() {
  const commands = [];
  const sockets = [];
  const elements = {};
  let onCompleted = null;
  const context = vm.createContext({
    console, URL, crypto, setTimeout, clearTimeout, AbortController,
    fetch: async () => ({ ok: false }),
    WebSocket: class {
      static OPEN = 1;
      constructor(url) { this.url = url; this.readyState = 1; this.sent = []; sockets.push(this); }
      send(text) { this.sent.push(JSON.parse(text)); }
      close() {}
    },
    setInterval: () => 0,
    navigator: { userAgent: 'Chrome/158.0.0.0' },
    document: stub({
      getElementById: (id) => {
        if (!elements[id]) {
          const on = {};
          elements[id] = stub({ on, addEventListener: (type, listener) => { on[type] = listener; } });
        }
        return elements[id];
      },
    }),
    addEventListener() {},
    chrome: stub({
      debugger: stub({
        attach: async () => {},
        sendCommand: async (target, method, params) => { commands.push({ method, params }); },
      }),
      webRequest: stub({
        onCompleted: { addListener: (listener) => { onCompleted = listener; } },
      }),
    }),
  });
  vm.runInContext('var window = globalThis; var self = globalThis;', context);
  for (const [, file] of read('control.html').matchAll(/<script src="([^"]+)"/g)) {
    vm.runInContext(read(file), context, { filename: file });
  }
  return { context, commands, sockets, elements, onCompleted: (details) => onCompleted(details) };
}

test('a 403 ends the login only when it is the page itself', () => {
  const { context, onCompleted } = loadControl();
  vm.runInContext('var asked = 0; readBlockPage = () => { asked += 1; return new Promise(() => {}); };'
    + 'tabJobs.set(7, { id: "job", username: "u" });', context);
  const details = { tabId: 7, frameId: 0, statusCode: 403, url: 'https://access.pokemon.com/x' };
  onCompleted({ ...details, type: 'xmlhttprequest' });
  onCompleted({ ...details, type: 'image' });
  assert.strictEqual(context.asked, 0);
  onCompleted({ ...details, type: 'main_frame' });
  assert.strictEqual(context.asked, 1);
});

test('the saved storage script is sent after Page.enable, or Chrome never runs it', async () => {
  const { context, commands } = loadControl();
  await context.applyRouteEmulation(7, null, 'job', { reese84: 'TOKEN' });
  assert.deepStrictEqual(commands.map((c) => c.method),
    ['Page.enable', 'Page.addScriptToEvaluateOnNewDocument']);
  assert.match(commands[1].params.source, /TOKEN/);
});

test('a LANG= hint sets the header and navigator.languages together', async () => {
  const { context, commands } = loadControl();
  await context.applyRouteEmulation(7, context.proxies.parseLine('h:1 LANG=pt-PT'), 'job', null);
  const ua = commands.find((c) => c.method === 'Emulation.setUserAgentOverride');
  assert.strictEqual(ua.params.acceptLanguage, 'pt-PT,pt'); // Chrome adds the q values
  assert.strictEqual(ua.params.userAgent, ''); // keeps the browser's own
});

for (const moved of [false, true]) {
  test(`a saved helper URL that ${moved ? 'changed stops the logins and drops the proxies' : 'did not change keeps the logins and the proxies'}`, async () => {
    const { context, sockets, elements } = loadControl();
    const run = (code) => vm.runInContext(code, context);
    run('applySettings({ helperUrl: "ws://old:5090" }); connect(); setProxyList("h:1");'
      + 'tabJobs.set(7, { id: "open", username: "u", startedAt: 0, route: null });');
    run('startingJobs.add("starting"); waitingJobs.push({ id: "waiting", username: "u" });');
    elements.helperUrlInput.value = moved ? 'ws://new:5090' : 'http://old:5090/ws';
    elements.workerTokenInput.value = '';
    await elements.helperForm.on.submit({ preventDefault() {} });
    assert.strictEqual(sockets.length, 2);
    assert.strictEqual(run('waitingJobs.length'), moved ? 0 : 1);
    assert.strictEqual(run('cancelledBeforeStart.has("starting")'), moved);
    assert.strictEqual(run('usingProxies()'), !moved);
    run('finishJob(7, { status: "SUCCESS", login_code: "CODE" })');
    assert.deepStrictEqual(sockets[1].sent.map((m) => m.login_code), moved ? [] : ['CODE']);
  });
}

for (const leaving of [false, true]) {
  test(`the login form is ${leaving ? 'not sent again while the page is leaving' : 'sent again after a dead click'}`, async () => {
    const listeners = {};
    const timers = [];
    let fills = 0;
    const context = vm.createContext({
      URL,
      navigator: { userAgent: '' },
      location: { href: 'https://access.pokemon.com/login' },
      localStorage: { getItem: () => null },
      document: stub({
        querySelector: () => stub(),
        documentElement: { outerHTML: '<input type="password">' },
        body: { innerText: '' },
      }),
      MutationObserver: class { observe() {} disconnect() {} },
      setInterval: () => 0,
      clearInterval() {},
      setTimeout: (run, ms) => timers.push({ run, ms }),
      clearTimeout() {},
      addEventListener: (type, listener) => { listeners[type] = listener; },
      chrome: stub({
        runtime: stub({
          sendMessage: (msg, reply) => {
            if (msg.type === 'need-credentials') reply({ job: true, username: 'u', password: 'p' });
            else if (reply) reply({});
          },
        }),
      }),
    });
    vm.runInContext('var window = globalThis; var self = globalThis;', context);
    vm.runInContext(read('lib/pageLogic.js'), context);
    context.inputSim = {
      humanDelay: async () => {},
      findSubmit: () => null,
      fillLoginForm: async () => { fills += 1; return true; },
    };
    vm.runInContext(read('content.js'), context, { filename: 'content.js' });
    for (let i = 0; i < 5; i++) await tick();
    assert.strictEqual(fills, 1);
    if (leaving) listeners.beforeunload();
    timers.find((t) => t.ms === 6500).run();
    for (let i = 0; i < 5; i++) await tick();
    assert.strictEqual(fills, leaving ? 1 : 2);
  });
}
