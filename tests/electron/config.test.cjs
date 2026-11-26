const assert = require('node:assert/strict');
const test = require('node:test');
const { desktopConfig, resolveDesktopUrl } = require('../../electron/config.cjs');

test('development app targets the local Next server', () => {
  assert.equal(resolveDesktopUrl(false), 'http://127.0.0.1:3101/');
});

test('packaged app targets the production field', () => {
  assert.equal(resolveDesktopUrl(true, {
    ...desktopConfig,
    productionUrl: 'https://vc.example.com',
  }), 'https://vc.example.com/');
});

test('packaging refuses a missing or insecure production address', () => {
  assert.throws(() => resolveDesktopUrl(true), /填写 productionUrl/);
  assert.throws(() => resolveDesktopUrl(true, { productionUrl: 'http://vc.example.com' }), /HTTPS/);
});
