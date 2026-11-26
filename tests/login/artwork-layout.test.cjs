const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function loadTypeScript(file) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(require, module, module.exports);
  return module.exports;
}

const { getArtworkLayout } = loadTypeScript(path.resolve(__dirname, '../../src/components/login/artwork-layout.ts'));
const { loginArtworks, loginScene } = loadTypeScript(path.resolve(__dirname, '../../src/components/login/login-scene.ts'));
const field = { width: 742.4, height: 720 };

function assertValidLayout(layout) {
  for (const section of ['drift', 'still', 'from']) {
    for (const value of Object.values(layout[section])) assert.ok(Number.isFinite(value), `${section} must have finite coordinates`);
  }
  for (const placement of [layout.drift, layout.still]) {
    assert.ok(placement.x > 0 && placement.x < field.width);
    assert.ok(placement.y > 0 && placement.y < field.height);
  }
  assert.ok(layout.drift.vx !== 0 && layout.drift.vy !== 0);
  assert.ok(layout.from.x < 0 || layout.from.x > field.width || layout.from.y < 0 || layout.from.y > field.height, 'entrance must start outside the field');
}

test('every configured artwork, including the seventh, has drift, entrance and static placements', () => {
  for (const [index, artwork] of loginArtworks.entries()) {
    assertValidLayout(getArtworkLayout(index, field, {
      width: artwork.width * loginScene.artworkScale,
      height: artwork.height * loginScene.artworkScale,
    }));
  }
});

test('additional artwork counts do not exhaust placement presets or stack at a repeated position', () => {
  const positions = new Set();
  for (let index = 0; index < 50; index++) {
    const layout = getArtworkLayout(index, field, { width: 128, height: 170 });
    assertValidLayout(layout);
    positions.add(`${layout.drift.x.toFixed(3)},${layout.drift.y.toFixed(3)}`);
  }
  assert.equal(positions.size, 50);
});
