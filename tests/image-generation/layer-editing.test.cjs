const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function loadLayerEditing(name, document, dependencies = {}) {
  const file = path.resolve(__dirname, `../../src/features/layer-editing/${name}.ts`);
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const requireDependency = (id) => {
    assert.ok(id in dependencies, `Unexpected module ${id}`);
    return dependencies[id];
  };
  new Function('module', 'exports', 'document', 'require', compiled)(module, module.exports, document, requireDependency);
  return module.exports;
}

test('crop selection supports reverse drags, clips to the source and exports nonempty pixel bounds', () => {
  const { createDrawingCrop, getDrawingViewport } = loadLayerEditing('drawing');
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
  const { compositeDrawingImage } = loadLayerEditing('drawing', { createElement: () => canvas });
  const source = { naturalWidth: 1000, naturalHeight: 500 };
  const marks = [
    { id: 'brush', tool: 'brush', color: '#ffffff', width: 0.01, points: [{ x: 0.2, y: 0.2 }] },
    { id: 'rect', tool: 'rectangle', color: '#ffffff', width: 0.01, points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }] },
    { id: 'circle', tool: 'circle', color: '#ffffff', width: 0.01, points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }] },
    { id: 'arrow', tool: 'arrow', color: '#ff375f', width: 0.01, points: [{ x: 0.1, y: 0.4 }, { x: 0.6, y: 0.7 }] },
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
  assert.equal(calls.filter(([name]) => name === 'stroke').length, 3, 'arrow shafts and heads are composited into the exported image');
  assert.deepEqual(calls.filter(([name]) => name === 'fillText'), [['fillText', '猫咪', 300, 150], ['fillText', '第二行', 300, 187.5]]);
  assert.match(context.font, /^30px /);
  assert.equal(context.fillStyle, '#ff0000');
  assert.deepEqual(marks, before);
  compositeDrawingImage(source, marks);
  assert.equal(canvas.width, 1000);
  assert.equal(canvas.height, 500);
});

test('confirming image annotations uploads a new marked material and leaves the source unchanged', async () => {
  const calls = [];
  const context = Object.fromEntries(['translate', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'strokeRect', 'ellipse', 'fillText']
    .map((name) => [name, (...args) => calls.push([name, ...args])]));
  const canvas = { getContext: () => context,
    toBlob: (callback) => callback(new Blob(['fixture'], { type: 'image/png' })) };
  const drawing = loadLayerEditing('drawing', { createElement: () => canvas });
  const source = { name: 'shirt.png', url: '/shirt.png', storageUrl: '/shirt.png', kind: 'image', mimeType: 'image/png' };
  const parent = { id: 'parent', position: { x: 10, y: 20 }, data: { kind: 'material', title: '衬衫', referenceName: 'shirt', media: source } };
  const original = structuredClone(parent);
  const flow = { getNode: () => parent, getNodes: () => [parent], addNodes: (node) => calls.push(['node', node]), addEdges: (edge) => calls.push(['edge', edge]) };
  const { createImageAnnotationMaterial } = loadLayerEditing('image-crop-workflow', undefined, {
    './drawing': drawing,
    '@/components/canvas/node-palette': { createNodeData: (kind) => ({ kind }) },
    '@/features/image-generation/references': { createUniqueReferenceName: (fileName) => fileName.replace(/\.png$/, '') },
    '@/features/node-references/uploads': { uploadReferenceFiles: async ([file]) => {
      calls.push(['upload', file.name]);
      return [{ ...source, name: file.name, url: '/annotated.png', storageUrl: '/annotated.png' }];
    } },
  });
  const mark = { id: 'circle', tool: 'circle', color: '#ff375f', width: 0.01, points: [{ x: 0.2, y: 0.3 }, { x: 0.5, y: 0.6 }] };
  const child = await createImageAnnotationMaterial({ id: parent.id, source, image: { naturalWidth: 800, naturalHeight: 600 },
    marks: [mark], flow, signal: new AbortController().signal, beforeCreate: () => calls.push(['history']) });

  assert.equal(canvas.width, 800);
  assert.equal(canvas.height, 600);
  assert.deepEqual(parent, original);
  assert.ok(calls.some(([name]) => name === 'stroke'), 'the annotation is composited before upload');
  assert.ok(calls.some(([name, fileName]) => name === 'upload' && fileName === 'shirt-标注.png'));
  assert.equal(child.data.kind, 'material');
  assert.equal(child.data.media.storageUrl, '/annotated.png');
  assert.ok(calls.some(([name, edge]) => name === 'edge' && edge.source === parent.id && edge.target === child.id));
});

test('image crop presets, free drag and bounded resizing use the original pixel dimensions', () => {
  const drawing = loadLayerEditing('drawing');
  const { getCenteredImageCrop, resizeImageCrop, moveImageCrop, drawImageCrop } = loadLayerEditing('image-crop', undefined, { './drawing': drawing });
  const dimensions = { width: 1000, height: 500 };
  const viewport = (crop) => drawing.getDrawingViewport(dimensions, crop);
  const square = getCenteredImageCrop(0.5);
  assert.deepEqual(viewport(square), { x: 250, y: 0, width: 500, height: 500 });
  assert.deepEqual(viewport(resizeImageCrop(square, { x: 1, y: 1 }, { x: -0.2, y: 0 }, 0.5)), { x: 250, y: 0, width: 400, height: 400 });
  assert.deepEqual(viewport(moveImageCrop(square, { x: 0.9, y: 0.9 })), { x: 500, y: 0, width: 500, height: 500 });
  assert.deepEqual(viewport(drawImageCrop({ x: 0.8, y: 0.8 }, { x: 0.2, y: 0.3 })), { x: 200, y: 150, width: 600, height: 250 });
});

test('confirming image crop saves only the crop and attaches a new material after upload', async () => {
  const calls = [];
  const canvas = { getContext: () => ({ translate: (...xy) => calls.push(xy), drawImage() {} }),
    toBlob: (callback) => callback(new Blob(['fixture'], { type: 'image/png' })) };
  const drawing = loadLayerEditing('drawing', { createElement: () => canvas });
  const source = { name: 'original.png', url: '/original.png', kind: 'image', mimeType: 'image/png' };
  const parent = { id: 'parent', position: { x: 10, y: 20 }, data: { kind: 'image', title: '大屏卖点图', generatedImages: [source] } };
  const before = structuredClone(parent);
  const flow = { getNode: () => parent, getNodes: () => [parent], addNodes: (node) => calls.push(node), addEdges: (edge) => calls.push(edge) };
  const { createImageCropMaterial } = loadLayerEditing('image-crop-workflow', undefined, {
    './drawing': drawing,
    '@/components/canvas/node-palette': { createNodeData: (kind) => ({ kind }) },
    '@/features/image-generation/references': { createUniqueReferenceName: (fileName) => fileName.replace(/\.png$/, '') },
    '@/features/node-references/uploads': { uploadReferenceFiles: async ([file]) => {
      calls.push(file.name);
      if (failUpload) throw new Error('upload failed');
      return [{ ...source, name: file.name, url: '/crop.png', storageUrl: '/crop.png' }];
    } },
  });
  const options = { id: parent.id, source, image: { naturalWidth: 1000, naturalHeight: 500 },
    crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 }, flow, signal: new AbortController().signal,
    beforeCreate: () => calls.push('history') };
  let failUpload = true;
  await assert.rejects(createImageCropMaterial(options), /upload failed/);
  assert.deepEqual(calls.splice(0), [[-100, -50], '大屏卖点图-裁剪.png']);
  failUpload = false;
  const child = await createImageCropMaterial(options);
  assert.deepEqual([canvas.width, canvas.height], [500, 200]);
  assert.deepEqual(parent, before);
  assert.equal(child.data.kind, 'material');
  assert.equal(child.data.media.storageUrl, '/crop.png');
  assert.deepEqual(calls.slice(0, 4), [[-100, -50], '大屏卖点图-裁剪.png', 'history', child]);
  assert.equal(calls[4].source, parent.id);
  assert.equal(calls[4].target, child.id);
});
