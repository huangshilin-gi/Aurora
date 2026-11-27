const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name.startsWith('@/') ? load(path.join(root, 'src', name.slice(2) + '.ts'))
    : name.startsWith('.') ? load(path.resolve(path.dirname(file), name + '.ts')) : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}

const { distributeImageBatchResults } = load(path.join(root, 'src/features/image-generation/batch-results.ts'));
const media = (name) => ({ name: name + '.png', mimeType: 'image/png', kind: 'image', url: 'https://fixture.invalid/' + name });

test('batch results become independent nodes in one group with copied config and incoming connections', () => {
  const source = {
    id: 'image-source', type: 'image', position: { x: 300, y: 100 }, width: 360, height: 250,
    data: {
      kind: 'image', title: '产品图', body: '生成 @产品', accent: '',
      imageConfig: { prompt: '生成 @产品', aspectRatio: '1:1', size: '2K', model: 'gpt-image-2', count: 3 },
      imageGenerationStatus: 'generating', referenceName: '产品图',
    },
  };
  const material = {
    id: 'material', position: { x: 0, y: 100 }, width: 200, height: 180,
    data: { kind: 'material', title: '产品素材', body: '', accent: '', referenceName: '产品', media: media('product') },
  };
  const edges = [{ id: 'input', source: 'material', target: source.id, sourceHandle: 'out', targetHandle: 'in', type: 'workflow' }];
  const result = distributeImageBatchResults(source.id, [media('result-1'), media('result-2'), media('result-3')], [material, source], edges,
    { ...source.data, generatedAt: 100 });

  assert.ok(result);
  const outputs = [result.firstNode, ...result.addedNodes];
  assert.equal(outputs.length, 3);
  assert.equal(result.firstNode.id, source.id);
  assert.deepEqual(outputs.map((item) => item.data.title), ['产品图-1', '产品图-2', '产品图-3']);
  assert.deepEqual(outputs.map((item) => item.data.media.name), ['result-1.png', 'result-2.png', 'result-3.png']);
  assert.ok(outputs.every((item) => !item.data.generatedImages));
  assert.ok(outputs.every((item) => item.data.group.id === result.firstNode.data.group.id));
  assert.ok(outputs.every((item) => item.data.imageConfig.prompt === '生成 @产品' && item.data.imageConfig.size === '2K'));
  assert.ok(outputs.every((item) => item.data.imageConfig.count === 3));
  assert.notEqual(outputs[0].data.imageConfig, outputs[1].data.imageConfig);
  outputs[1].data.imageConfig.prompt = '单独修改';
  assert.equal(outputs[0].data.imageConfig.prompt, '生成 @产品');
  assert.equal(result.addedEdges.length, 2);
  assert.ok(result.addedEdges.every((edge) => edge.source === 'material' && edge.target !== source.id));
});
