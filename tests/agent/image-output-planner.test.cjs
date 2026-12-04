const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');

function createLoader() {
  const cache = new Map();
  return function load(file) {
    if (cache.has(file)) return cache.get(file);
    const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} };
    const localRequire = (name) => name.startsWith('@/') ? load(path.join(root, 'src', `${name.slice(2)}.ts`))
      : name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name);
    new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
    cache.set(file, module.exports);
    return module.exports;
  };
}

test('skill output profiles infer image format while honoring explicit user specifications', async () => {
  const load = createLoader();
  const { loadAgentSkills } = load(path.join(root, 'src/features/agent/skill-registry.ts'));
  const { resolveImageOutput } = load(path.join(root, 'src/features/agent/image-output-planner.ts'));
  const skills = await loadAgentSkills();
  const creative = skills.find(({ id }) => id === 'creative-design');
  const ecommerce = skills.find(({ id }) => id === 'ecommerce-image-set');
  const selection = { kind: 'image', model: 'preferred', aspectRatio: '4:3', size: '2K',
    modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto' };
  const modelOptions = ['preferred', 'portrait'].map((value) => ({ value, label: value, capabilities: {
    aspectRatios: ['16:9', '9:16', '4:3', '3:4', '1:1', '3:2', '2:3', '21:9', '2:1'],
    resolutions: ['1K', '2K', '4K'], referenceImages: true,
  } }));
  const resolve = (overrides) => resolveImageOutput({
    userPrompt: '', itemDescription: '', model: 'preferred', aspectRatio: '4:3', size: '2K', referenceNames: [],
    sourceImages: [], selection, skill: creative, models: ['preferred', 'portrait'], modelOptions, preferredModel: 'preferred',
    ...overrides,
  });

  const whiteBackground = resolve({ userPrompt: '生成商品白底图', itemDescription: '白底商品主图', skill: ecommerce,
    referenceNames: ['product'], sourceImages: [{ referenceName: 'product', aspectRatio: '4:3' }] });
  assert.equal(whiteBackground.aspectRatio, '1:1');
  assert.equal(whiteBackground.size, '2K');

  assert.equal(resolve({ userPrompt: '做一张音乐节海报', itemDescription: '音乐节主视觉' }).aspectRatio, '3:4');
  assert.equal(resolve({ userPrompt: '做一张抖音竖版宣传海报' }).aspectRatio, '9:16');
  assert.equal(resolve({ userPrompt: '把图片改成水彩风', itemDescription: '素材改绘', referenceNames: ['image1'],
    sourceImages: [{ referenceName: 'image1', aspectRatio: '4:3' }] }).aspectRatio, '4:3');
  assert.equal(resolve({ userPrompt: '白底主图，比例 9:16', itemDescription: '白底商品主图', skill: ecommerce }).aspectRatio, '9:16');
  assert.equal(resolve({ userPrompt: '做一张 A3 印刷海报' }).size, '4K');
  assert.equal(resolve({ userPrompt: '做一张3K海报' }).size, '4K');
  assert.equal(resolve({ userPrompt: '白底主图2K，商品细节图4K', itemDescription: '商品细节图', skill: ecommerce }).size, '4K');
});

test('automatic model selection chooses a configured model that supports the resolved output', () => {
  const { resolveImageOutput } = createLoader()(path.join(root, 'src/features/agent/image-output-planner.ts'));
  const models = [
    { value: 'square-only', label: 'Square only', capabilities: { aspectRatios: ['1:1'], resolutions: ['2K'], referenceImages: true } },
    { value: 'portrait-ready', label: 'Portrait ready', capabilities: { aspectRatios: ['3:4'], resolutions: ['2K'], referenceImages: true } },
  ];
  const resolved = resolveImageOutput({ userPrompt: '做一张音乐节海报', itemDescription: '活动海报', model: 'square-only', aspectRatio: '1:1', size: '2K',
    referenceNames: [], sourceImages: [], skill: { imageOutputProfiles: [{ taskType: '海报', keywords: ['海报'], aspectRatio: '3:4', size: '2K', fallback: false }] },
    selection: { kind: 'image', model: 'square-only', aspectRatio: '1:1', size: '2K', modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto' },
    models: ['square-only', 'portrait-ready'], modelOptions: models, preferredModel: 'square-only' });
  assert.deepEqual(resolved, { model: 'portrait-ready', aspectRatio: '3:4', size: '2K' });
});

test('manual generation fields remain fixed independently from automatic fields', () => {
  const { resolveImageOutput } = createLoader()(path.join(root, 'src/features/agent/image-output-planner.ts'));
  const resolved = resolveImageOutput({ userPrompt: '做一张海报', itemDescription: '活动海报', model: 'manual', aspectRatio: '21:9', size: '1K',
    referenceNames: [], sourceImages: [], models: ['manual'], modelOptions: [{ value: 'manual', label: 'Manual' }], preferredModel: 'other',
    skill: { imageOutputProfiles: [{ taskType: '海报', keywords: ['海报'], aspectRatio: '3:4', size: '4K', fallback: false }] },
    selection: { kind: 'image', model: 'manual', aspectRatio: '21:9', size: '1K', modelMode: 'manual', aspectRatioMode: 'manual', sizeMode: 'manual' } });
  assert.deepEqual(resolved, { model: 'manual', aspectRatio: '21:9', size: '1K' });
});
