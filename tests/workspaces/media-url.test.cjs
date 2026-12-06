const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const sourcePath = path.resolve(__dirname, '../../src/lib/media-url.ts');
const compiled = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mediaUrls = { exports: {} };
new Function('require', 'module', 'exports', compiled)((name) => require(name), mediaUrls, mediaUrls.exports);
const { getImagePreviewUrl, getWorkflowMediaUrl } = mediaUrls.exports;

const originalUrl = 'https://t12.tos-cn-beijing.volces.com/llm-image/cat.png';
const previewUrl = originalUrl + '?x-tos-process=image/format,webp';

test('TOS image previews request WebP while edit and download URLs retain the original image', () => {
  const media = { kind: 'image', name: 'cat.png', mimeType: 'image/png', url: originalUrl, storageUrl: originalUrl };
  assert.equal(getImagePreviewUrl(media), previewUrl);
  assert.equal(getWorkflowMediaUrl(media), '/api/storage/read?url=' + encodeURIComponent(originalUrl));
});

test('TOS preset images use the shared WebP preview URL', () => {
  const url = 'https://t12.tos-cn-beijing.volces.com/create-img/c1.png';
  assert.equal(getImagePreviewUrl(url), url + '?x-tos-process=image/format,webp');
});

test('external assets, non-images and untrusted URLs are not transformed', () => {
  const external = 'https://images.example.invalid/cat.png';
  assert.equal(getImagePreviewUrl({ kind: 'image', url: external }), external);
  assert.equal(getImagePreviewUrl({ kind: 'video', url: originalUrl, storageUrl: originalUrl }), originalUrl);
  assert.equal(getImagePreviewUrl(originalUrl + '?download=1'), originalUrl + '?download=1');
  assert.equal(getImagePreviewUrl('https://evil.invalid/llm-image/cat.png'), 'https://evil.invalid/llm-image/cat.png');
});
