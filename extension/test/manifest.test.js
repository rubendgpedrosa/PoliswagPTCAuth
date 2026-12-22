'use strict';

// Guards the extension fingerprint surface: a page must not be able to probe our
// files through web_accessible_resources or see main-world content scripts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));

test('manifest exposes no web_accessible_resources', () => {
  assert.strictEqual(manifest.web_accessible_resources, undefined);
});

test('content scripts stay isolated and limited to the PTC login origin', () => {
  assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length > 0);
  for (const script of manifest.content_scripts) {
    assert.notStrictEqual(script.world, 'MAIN');
    assert.deepStrictEqual(script.matches, ['https://access.pokemon.com/*']);
    assert.notStrictEqual(script.all_frames, true);
  }
});

test('manifest grants nativeMessaging for the optional OS input host', () => {
  assert.ok(manifest.permissions.includes('nativeMessaging'));
});
