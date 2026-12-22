'use strict';

const test = require('node:test');
const assert = require('node:assert');
const activation = require('../lib/impervaActivation');

const HTML = '<script src="/_Incapsula_Resource?SWCGHOEL=1"></script>';
const BASE = 'https://access.pokemon.com/login?edet=15';

test('activation is off unless explicitly enabled', () => {
  assert.deepStrictEqual(
    activation.planActivation({ enabled: false, errorCode: '15', html: HTML, url: BASE }),
    { activate: false, reason: 'disabled' },
  );
});

test('activation only plans Error 15 pages that reference the resource', () => {
  assert.deepStrictEqual(
    activation.planActivation({ enabled: true, errorCode: '16', html: HTML, url: BASE }),
    { activate: false, reason: 'not-error-15' },
  );
  assert.deepStrictEqual(
    activation.planActivation({ enabled: true, errorCode: '15', html: HTML, url: BASE, resourceSeen: true }),
    { activate: false, reason: 'resource-already-requested' },
  );
  assert.strictEqual(
    activation.planActivation({ enabled: true, errorCode: '15', html: '<html></html>', url: BASE }).reason,
    'no /_Incapsula_Resource reference',
  );
});

test('activation accepts a validated resource URL or finds one in the page HTML', () => {
  const fromHtml = activation.planActivation({ enabled: true, errorCode: '15', html: HTML, url: BASE });
  assert.deepStrictEqual(fromHtml, {
    activate: true,
    resource: 'https://access.pokemon.com/_Incapsula_Resource?SWCGHOEL=1',
  });
  const explicit = activation.planActivation({
    enabled: true, errorCode: '15', url: BASE,
    resourceUrl: '/_Incapsula_Resource?x=1',
  });
  assert.deepStrictEqual(explicit, {
    activate: true,
    resource: 'https://access.pokemon.com/_Incapsula_Resource?x=1',
  });
  // An untrusted explicit URL is ignored rather than injected.
  const untrusted = activation.planActivation({
    enabled: true, errorCode: '15', url: BASE,
    resourceUrl: 'https://evil.example/_Incapsula_Resource',
    html: '',
  });
  assert.strictEqual(untrusted.activate, false);
});

test('reasonText turns skip reasons into readable log text', () => {
  assert.match(activation.reasonText('resource-already-requested'), /already requested/);
  assert.match(activation.reasonText('no /_Incapsula_Resource reference'), /did not reference/);
});
