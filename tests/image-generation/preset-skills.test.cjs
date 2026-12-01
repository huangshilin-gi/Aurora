const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name.startsWith('.')
    ? load(path.resolve(path.dirname(file), `${name}.ts`))
    : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}

test('all image Skills are prepended while preserving the user prompt verbatim', async () => {
  const { applyImagePresetSkill } = load(path.join(root, 'src/features/image-generation/preset-skills.ts'));
  const prompt = '  主体用 @人物；材质参考 @细节。\n\n要求 2 行 × 2 列，暖色光。  ';
  for (const imagePresetId of [
    'scene-top-view',
    'continuous-storyboard',
    'multi-angle-grid',
    'character-three-view',
    'face-three-view',
    'product-three-view',
  ]) {
    const skill = readFileSync(path.join(root, 'src/all-skills', `${imagePresetId}.md`), 'utf8').trim();
    const references = [{ referenceName: '人物' }, { referenceName: '细节' }];
    const input = { imagePresetId, prompt, references };
    const prepared = await applyImagePresetSkill(input);

    assert.notEqual(prepared, input);
    assert.equal(skill.split('{USER_EXTRA}').length - 1, 1);
    assert.equal(prepared.prompt, skill.replace('{USER_EXTRA}', prompt));
    assert.equal(prepared.prompt.includes('{USER_EXTRA}'), false);
    assert.ok(prepared.prompt.includes(`用户的额外要求：${prompt}`));
    assert.deepEqual(prepared.references, references);
    assert.equal(prepared.aspectRatio, undefined);
  }
});

test('ordinary image prompts bypass preset loading unchanged', async () => {
  const { applyImagePresetSkill } = load(path.join(root, 'src/features/image-generation/preset-skills.ts'));
  const input = { prompt: '保持原样 @素材', imagePresetId: undefined };
  assert.equal(await applyImagePresetSkill(input), input);
});

test('preset-tag removal preserves user spacing and line breaks', () => {
  const { getPresetReferencePrompt, withImagePresetTag, updatePromptForImagePreset } =
    load(path.join(root, 'src/features/image-generation/presets.ts'));
  const prompt = '  第一行 @主角\n\n第二行要求。  ';
  const tagged = withImagePresetTag(prompt, 'multi-angle-grid');
  assert.equal(tagged, `多机位九宫格 ${prompt}`);
  assert.equal(getPresetReferencePrompt(tagged, 'multi-angle-grid'), prompt);
  assert.equal(updatePromptForImagePreset(tagged, 'multi-angle-grid', undefined), prompt);
});
