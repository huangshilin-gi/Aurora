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

test('the Agent registry loads routable ecommerce skills from Markdown frontmatter', async () => {
  const { loadAgentSkills } = createLoader()(path.join(root, 'src/features/agent/skill-registry.ts'));
  const skills = await loadAgentSkills();
  assert.deepEqual(skills.map((skill) => skill.id), ['ecommerce-image-set', 'ecommerce-single-image']);
  assert.deepEqual(skills.map((skill) => skill.name), ['电商套图设计', '电商单图设计']);
  const imageSet = skills.find((skill) => skill.id === 'ecommerce-image-set');
  const singleImage = skills.find((skill) => skill.id === 'ecommerce-single-image');
  assert.equal(imageSet.executor, 'image-set-workflow');
  assert.deepEqual(imageSet.requires, ['product-image']);
  assert.deepEqual(imageSet.tools.map((tool) => tool.id), ['visual-analysis']);
  assert.match(imageSet.tools[0].invocationTiming, /没有描述商品可见特征/u);
  assert.equal(singleImage.executor, 'image-workflow');
  assert.deepEqual(singleImage.requires, ['product-image']);
  assert.deepEqual(singleImage.tools.map((tool) => tool.id), ['visual-analysis']);

  for (const skill of skills) {
    const source = readFileSync(path.join(root, `src/features/agent/skills/${skill.id}.md`), 'utf8');
    const frontmatter = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/)[1];
    const metadata = require('js-yaml').load(frontmatter);
    assert.deepEqual(Object.keys(metadata).sort(), ['description', 'name']);
    assert.ok(source.includes('## 工具使用规范'));
    assert.ok(source.includes('## 交互阶段'));
    assert.ok(source.includes('## 执行阶段'));
    assert.ok(source.includes('| 字段 | 必填 | 缺失时处理 |'));
  }
});

test('visual analysis assets are exposed only when the selected skill declares the tool and the router selects it', async () => {
  const { loadAgentSkills, selectSkillVisualAnalysisAssets } = createLoader()(path.join(root, 'src/features/agent/skill-registry.ts'));
  const skills = await loadAgentSkills();
  const imageSet = skills.find((skill) => skill.id === 'ecommerce-image-set');
  const assets = [
    { referenceName: 'image1', fileName: 'product.png', mimeType: 'image/png', url: 'https://assets.example/1.png', selected: false },
    { referenceName: 'image2', fileName: 'scene.png', mimeType: 'image/png', url: 'https://assets.example/2.png', selected: true },
  ];
  const canvas = { images: assets.map(({ referenceName, fileName }) => ({ referenceName, fileName })), visualAssets: assets };
  assert.deepEqual(selectSkillVisualAnalysisAssets(undefined, ['visual-analysis'], canvas, []), []);
  assert.deepEqual(selectSkillVisualAnalysisAssets({ ...imageSet, tools: [] }, ['visual-analysis'], canvas, []), []);
  assert.deepEqual(selectSkillVisualAnalysisAssets(imageSet, [], canvas, []), []);
  assert.deepEqual(selectSkillVisualAnalysisAssets(imageSet, { id: 'visual-analysis' }, canvas, []), []);
  assert.deepEqual(selectSkillVisualAnalysisAssets(imageSet, ['visual-analysis'], canvas, []), [assets[1]]);
  assert.deepEqual(selectSkillVisualAnalysisAssets(imageSet, ['visual-analysis'], canvas, ['image1']), [assets[0]]);
});

test('suite proposals are schema-validated, force the selected image settings, and wait for confirmation', () => {
  const { createAgentResponseSchema, parseAgentResponse } = createLoader()(path.join(root, 'src/features/agent/responses.ts'));
  const skill = { id: 'ecommerce-image-set', executor: 'image-set-workflow' };
  const context = { images: [{ referenceName: 'image1', fileName: '耳机.png' }], generation: {
    kind: 'image', model: 'gpt-image-2', aspectRatio: '1:1', size: '2K', count: 3,
  } };
  const direction = '白底主图，完整呈现商品外形';
  const proposal = {
    kind: 'image_set_proposal', message: null,
    plan: {
      title: '耳机详情图套装', summary: '规划两张独立商品图片，确认后生成。', globalStyle: '干净的商业摄影，浅灰与白色为主。',
      productInfo: [
        { label: '商品', values: ['头戴式耳机'] },
        { label: '类目', values: ['数码3C'] },
        { label: '卖点池', values: ['主动降噪'] },
        { label: '服务人群', values: ['通勤人群'] },
        { label: '使用场景', values: ['地铁通勤'] },
      ],
      items: [1, 2].map((index) => ({ slot: index === 1 ? '白底主图' : '详情图', direction, title: `耳机图 ${index}`,
        prompt: `以 @image1 为商品参考，生成第 ${index} 张电商图片。`, referenceNames: ['image1'],
        model: 'wrong', aspectRatio: '16:9', size: '4K' })),
    },
  };
  const schema = createAgentResponseSchema(context, ['gpt-image-2'], '', skill);
  assert.ok(schema.properties.kind.enum.includes('image_set_proposal'));
  const conversationSchema = createAgentResponseSchema(context, ['gpt-image-2'], '', { id: 'copywriting', executor: 'conversation' });
  assert.deepEqual(conversationSchema.properties.kind.enum, ['reply', 'clarification']);
  const defaultContext = { images: context.images };
  const defaultSchema = createAgentResponseSchema(defaultContext, ['gpt-image-2'], '', skill);
  const defaultProposal = defaultSchema.properties.plan.anyOf.find((entry) => entry.properties?.items);
  assert.equal(defaultProposal.properties.items.minItems, 1);
  assert.equal(defaultProposal.properties.items.maxItems, 12);
  const productInfoSchema = defaultProposal.properties.productInfo;
  assert.equal(productInfoSchema.type, 'array');
  assert.deepEqual(productInfoSchema.items.required, ['label', 'values']);
  assert.equal(productInfoSchema.items.properties.product, undefined);
  const skillText = readFileSync(path.join(root, 'src/features/agent/skills/ecommerce-image-set.md'), 'utf8');
  assert.match(skillText, /默认 8 张/u);
  const parsed = parseAgentResponse(proposal, context, ['gpt-image-2'], [], '', skill);
  assert.equal(parsed.kind, 'image_set_proposal');
  assert.equal(parsed.plan.status, 'awaiting_confirmation');
  assert.equal(parsed.plan.items.length, 2);
  assert.ok(parsed.plan.items.every((item) => item.plan.count === 1 && item.plan.aspectRatio === '1:1' && item.plan.size === '2K'));
  assert.notEqual(parsed.plan.items[0].id, parsed.plan.items[1].id);
  const customFields = structuredClone(proposal);
  customFields.plan.productInfo = [
    { label: '品牌调性', values: ['克制、轻盈'] },
    { label: '拍摄氛围', values: ['安静的通勤清晨'] },
  ];
  const customFieldsParsed = parseAgentResponse(customFields, context, ['gpt-image-2'], [], '', skill);
  assert.deepEqual(customFieldsParsed.plan.productInfo, customFields.plan.productInfo);
});
