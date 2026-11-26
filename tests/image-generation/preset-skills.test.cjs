const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const cache = new Map();
function load(file, mocks = {}) {
  if (!Object.keys(mocks).length && cache.has(file)) return cache.get(file);
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name in mocks ? mocks[name]
    : name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`), mocks) : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  if (!Object.keys(mocks).length) cache.set(file, module.exports);
  return module.exports;
}

test('the selected grid skill preserves user intent and uses it with the fixed prompt', async () => {
  let modelInput;
  process.env.CHAT_MODEL = 'test-model';
  const { applyImagePresetSkill } = load(path.join(root, 'src/features/image-generation/preset-skills.ts'), {
    'langchain/chat_models/universal': { initChatModel: async () => ({
      invoke: async (messages) => {
        modelInput = messages;
        return { content: '猫咪的正面视图使用 @图1，背面视图使用 @图2。' };
      },
    }) },
  });
  const input = { imagePresetId: 'multi-angle-grid', prompt: '猫咪，@图1 正面，@图2 背面', references: [{ referenceName: '图1' }, { referenceName: '图2' }] };
  const prepared = await applyImagePresetSkill(input);
  assert.notEqual(prepared, input);
  assert.match(prepared.prompt, /3×3 电影分镜网格/);
  assert.match(prepared.prompt, /4\. 中近景/);
  assert.match(prepared.prompt, /5\. 近景/);
  assert.match(prepared.prompt, /6\. 正面特写/);
  assert.match(prepared.prompt, /9\. 高角度镜头/);
  assert.match(prepared.prompt, /按上传顺序使用参考素材/);
  assert.match(prepared.prompt, /猫咪的正面视图使用 @图1，背面视图使用 @图2/);
  assert.match(JSON.parse(modelInput[1].content).userDescription, /猫咪，@图1 正面，@图2 背面/);
  assert.match(JSON.parse(modelInput[1].content).uploadedReferencesInOrder, /1\. @图1\n2\. @图2/);
  assert.deepEqual(prepared.references, input.references);

  const regular = { ...input, imagePresetId: undefined };
  assert.equal(await applyImagePresetSkill(regular), regular);
});

test('grid preset tags retain descriptions when selected and removed', () => {
  const { withImagePresetTag, updatePromptForImagePreset } = load(path.join(root, 'src/features/image-generation/presets.ts'));
  const tagged = withImagePresetTag('猫咪 @图1 正面，@图2 背面', 'multi-angle-grid');
  assert.equal(tagged, '多机位九宫格 猫咪 @图1 正面，@图2 背面');
  assert.equal(updatePromptForImagePreset(tagged, 'multi-angle-grid', undefined), '猫咪 @图1 正面，@图2 背面');
});

for (const [presetId, skillMarkers] of [
  ['character-three-view', ['角色全身三视图', '多角度面部特写', '不要更改角色设定']],
  ['product-three-view', ['Orthographic Turnaround', '同一水平基线', 'Logo 错位或错印']],
]) {
  test(`${presetId} loads its fixed Skill and retains user notes and reference names`, async () => {
    process.env.CHAT_MODEL = 'test-model';
    const { applyImagePresetSkill } = load(path.join(root, 'src/features/image-generation/preset-skills.ts'), {
      'langchain/chat_models/universal': { initChatModel: async () => ({
        invoke: async (messages) => ({ content: JSON.parse(messages[1].content).userDescription }),
      }) },
    });
    const input = { imagePresetId: presetId, prompt: '严格保持外观，@商品 作为参考图', references: [{ referenceName: '商品' }] };
    const prepared = await applyImagePresetSkill(input);
    for (const marker of skillMarkers) assert.ok(prepared.prompt.includes(marker), `missing fixed instruction: ${marker}`);
    assert.ok(prepared.prompt.includes('严格保持外观，@商品 作为参考图'));
    assert.deepEqual(prepared.references, input.references);
  });
}
