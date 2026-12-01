const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function load(file) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(require, module, module.exports);
  return module.exports;
}

const pricing = load(path.resolve(__dirname, '../src/features/points/pricing.ts'));

test('generation point prices match the supported image and video models', () => {
  assert.equal(pricing.getImagePointsCost('gpt-image-2', 1), 20);
  assert.equal(pricing.getImagePointsCost('gpt-image-2', 3), 60);
  assert.equal(pricing.getImagePointsCost('doubao-seedream-4-0-20260415', 2), 20);
  assert.equal(pricing.getVideoPointsCost('minimax-h3'), 60);
  assert.equal(pricing.getVideoPointsCost('other-model'), undefined);
});
