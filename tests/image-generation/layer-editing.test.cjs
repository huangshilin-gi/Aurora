const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function loadDrawing(document) {
  const file = path.resolve(__dirname, '../../src/features/layer-editing/drawing.ts');
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('module', 'exports', 'document', compiled)(module, module.exports, document);
  return module.exports;
}

test('crop selection supports reverse drags, clips to the source and exports nonempty pixel bounds', () => {
  const { createDrawingCrop, getDrawingViewport } = loadDrawing();
  const crop = createDrawingCrop({ x: 0.9, y: 0.8 }, { x: 0.1, y: 0.2 });
  assert.deepEqual(getDrawingViewport({ width: 1000, height: 500 }, crop), { x: 100, y: 100, width: 800, height: 300 });
  assert.deepEqual(createDrawingCrop({ x: -1, y: 0.25 }, { x: 2, y: 1.5 }), { x: 0, y: 0.25, width: 1, height: 0.75 });
  assert.deepEqual(getDrawingViewport({ width: 101, height: 51 }, { x: 1, y: 1, width: 0, height: 0 }), { x: 100, y: 50, width: 1, height: 1 });
});

test('cropped PNGs composite the original image, legacy marks and multiline text in source coordinates', () => {
  const calls = [];
  const context = Object.fromEntries(['translate', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'strokeRect', 'ellipse', 'fillText']
    .map((name) => [name, (...args) => calls.push([name, ...args])]));
  const canvas = { getContext: () => context, toDataURL: () => 'data:image/png;base64,fixture' };
  const { compositeDrawingImage } = loadDrawing({ createElement: () => canvas });
  const source = { naturalWidth: 1000, naturalHeight: 500 };
  const marks = [
    { id: 'brush', tool: 'brush', color: '#ffffff', width: 0.01, points: [{ x: 0.2, y: 0.2 }] },
    { id: 'rect', tool: 'rectangle', color: '#ffffff', width: 0.01, points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }] },
    { id: 'circle', tool: 'circle', color: '#ffffff', width: 0.01, points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }] },
    { id: 'text', tool: 'text', color: '#ff0000', width: 0.01, points: [{ x: 0.3, y: 0.3 }], text: '猫咪\n第二行', fontSize: 0.06 },
  ];
  const before = structuredClone(marks);
  assert.equal(compositeDrawingImage(source, marks, { x: 0.1, y: 0.1, width: 0.5, height: 0.4 }), 'data:image/png;base64,fixture');
  assert.equal(canvas.width, 500);
  assert.equal(canvas.height, 200);
  assert.deepEqual(calls[0], ['translate', -100, -50]);
  assert.deepEqual(calls[1], ['drawImage', source, 0, 0]);
  assert.ok(calls.some(([name]) => name === 'strokeRect'));
  assert.ok(calls.some(([name]) => name === 'ellipse'));
  assert.deepEqual(calls.filter(([name]) => name === 'fillText'), [['fillText', '猫咪', 300, 150], ['fillText', '第二行', 300, 187.5]]);
  assert.match(context.font, /^30px /);
  assert.equal(context.fillStyle, '#ff0000');
  assert.deepEqual(marks, before);
  compositeDrawingImage(source, marks);
  assert.equal(canvas.width, 1000);
  assert.equal(canvas.height, 500);
});
