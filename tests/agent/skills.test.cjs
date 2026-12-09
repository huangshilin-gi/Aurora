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

test('the Agent registry loads design skills from Markdown frontmatter', async () => {
  const { loadAgentSkills } = createLoader()(path.join(root, 'src/features/agent/skill-registry.ts'));
  const skills = await loadAgentSkills();
  const creative = skills.find((skill) => skill.id === 'creative-design');
  const imageSet = skills.find((skill) => skill.id === 'ecommerce-image-set');
  const videoAnalysis = skills.find((skill) => skill.id === 'video-antianalytic');
  const marketingVideo = skills.find((skill) => skill.id === 'marketing-video');
  assert.equal(creative.name, '创意设计');
  assert.equal(creative.executor, 'image-workflow');
  assert.deepEqual(creative.requires, []);
  assert.deepEqual(creative.tools.map((tool) => tool.id), ['visual-analysis']);
  assert.equal(creative.imageOutputProfiles.find(({ taskType }) => taskType === '活动海报').aspectRatio, '3:4');
  assert.equal(creative.imageOutputProfiles.find(({ taskType }) => taskType === '素材改绘').aspectRatio, 'preserve-source');
  assert.match(creative.body, /^## 生成结果总结$/m);
  assert.equal(imageSet.name, '电商素材设计');
  assert.equal(imageSet.executor, 'image-set-workflow');
  assert.equal(imageSet.supportsImageRevision, true);
  assert.deepEqual(imageSet.requires, ['product-image']);
  assert.deepEqual(imageSet.tools.map((tool) => tool.id), ['web-search', 'visual-analysis']);
  assert.match(imageSet.tools[0].invocationTiming, /本轮要求展示的品牌、型号、性能、材质、尺寸等关键事实缺失/u);
  assert.equal(imageSet.webSearchFallback, 'visual-analysis');
  assert.equal(imageSet.maxImageSetItems, 8);
  assert.equal(imageSet.imageOutputProfiles.find(({ taskType }) => taskType === '白底商品主图').aspectRatio, '1:1');
  assert.deepEqual(imageSet.reusableProductFields, ['商品名称', '类目', '卖点池', '服务人群', '使用场景', '使用风格']);
  assert.ok(!skills.some(({ id }) => id === 'ecommerce-single-image'));
  assert.equal(videoAnalysis.executor, 'video-workflow');
  assert.deepEqual(videoAnalysis.tools.map((tool) => tool.id), ['visual-analysis', 'motion-capture']);
  assert.match(videoAnalysis.body, /useDepth=true/u);
  assert.equal(marketingVideo.name, '营销视频创作');
  assert.equal(marketingVideo.executor, 'marketing-video-workflow');
  assert.deepEqual(marketingVideo.tools.map((tool) => tool.id), ['web-search', 'visual-analysis', 'motion-capture']);
  assert.match(marketingVideo.body, /每次回复最多提出一个关键问题/u);
  assert.match(marketingVideo.body, /没有确认时不得创建视频节点/u);
  assert.match(marketingVideo.body, /不能在同一提案阶段调用图片生成并把新图片自动保存/u);

  for (const [id, name, maxItems] of [['image-poster', '海报设计', 10], ['image-brand-design', '品牌设计', 12]]) {
    const skill = skills.find((entry) => entry.id === id);
    assert.equal(skill?.name, name);
    assert.equal(skill.executor, 'image-set-workflow');
    assert.equal(skill.maxImageSetItems, maxItems);
    assert.equal(skill.supportsImageRevision, true);
    assert.deepEqual(skill.requires, []);
    assert.deepEqual(skill.tools.map((tool) => tool.id), ['visual-analysis']);
  }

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

test('marketing video plans are reviewed before generation and only the matching proposal can be confirmed', async () => {
  const load = createLoader();
  const { createAgentResponseSchema, parseAgentResponse } = load(path.join(root, 'src/features/agent/responses.ts'));
  const { loadAgentSkills } = load(path.join(root, 'src/features/agent/skill-registry.ts'));
  const { parsePlanningContext } = load(path.join(root, 'src/features/agent/plans.ts'));
  const skill = (await loadAgentSkills()).find(({ id }) => id === 'marketing-video');
  const model = 'minimax-h3';
  const context = {
    images: [{ referenceName: 'image1', fileName: 'product.png' }],
    generation: { kind: 'video', model, aspectRatio: '9:16', resolution: '768p' },
    generationEnabled: true,
  };
  const response = {
    kind: 'marketing_video_proposal', message: null,
    plan: {
      title: '耳机通勤种草', objective: '引导用户了解产品', format: 'UGC 口播', platform: '抖音', market: '中国大陆',
      audience: '通勤人群', keySellingPoints: ['佩戴轻便'], callToAction: '查看商品详情', continuityNotes: '耳机保持与商品参考图相同。',
      summary: '用通勤场景展示耳机佩戴体验。',
      shots: [{ durationSeconds: 4, visual: '人物在车站佩戴耳机。', camera: '手机中景轻微推进。',
        productAction: '展示佩戴前后状态。', dialogue: '通勤路上戴着很轻松。', onScreenText: '通勤随身听',
        sound: '车站环境声轻微，口播清楚。', sourceNames: ['image1'] }],
      videoPlan: { kind: 'video', title: '耳机通勤种草', summary: '生成一段竖屏 UGC 视频。',
        prompt: '一段 4 秒竖屏 UGC，使用 @image1 中的耳机，展示通勤佩戴场景。', referenceNames: ['image1'],
        aspectRatio: '9:16', resolution: '768p', duration: 4, model, useDepth: false, sourceVideoName: null },
    },
  };
  const schema = createAgentResponseSchema(context, [], model, skill);
  assert.ok(schema.properties.kind.enum.includes('marketing_video_proposal'));
  assert.ok(!schema.properties.kind.enum.includes('video_workflow'));
  const proposal = parseAgentResponse(response, context, [], ['image1'], model, skill);
  assert.equal(proposal.kind, 'marketing_video_proposal');
  assert.equal(proposal.plan.status, 'awaiting_confirmation');
  assert.equal(proposal.plan.shots[0].durationSeconds, 4);
  assert.equal(proposal.plan.shots[0].sound, '车站环境声轻微，口播清楚。');
  assert.deepEqual(proposal.plan.shots[0].sourceNames, ['image1']);
  assert.deepEqual(proposal.plan.videoPlan.referenceNames, ['image1']);
  assert.equal(parseAgentResponse({ kind: 'video_workflow', message: null, plan: response.plan.videoPlan }, context, [], ['image1'], model, skill), null);

  const mismatchedDuration = structuredClone(response);
  mismatchedDuration.plan.shots[0].durationSeconds = 3;
  assert.equal(parseAgentResponse(mismatchedDuration, context, [], ['image1'], model, skill), null);
  const unlinkedShotSource = structuredClone(response);
  unlinkedShotSource.plan.videoPlan.prompt = '一段 4 秒竖屏 UGC，在车站进行口播。';
  unlinkedShotSource.plan.videoPlan.referenceNames = [];
  unlinkedShotSource.plan.shots[0].sourceNames = ['image1'];
  assert.equal(parseAgentResponse(unlinkedShotSource, context, [], [], model, skill), null);

  const pendingContext = { ...context, pendingMarketingVideoProposal: proposal.plan };
  const confirmationSchema = createAgentResponseSchema(pendingContext, [], model, skill);
  assert.ok(confirmationSchema.properties.kind.enum.includes('marketing_video_confirmation'));
  assert.equal(parseAgentResponse({ kind: 'marketing_video_confirmation', message: null,
    plan: { proposalId: proposal.plan.id } }, pendingContext, [], [], model, skill).proposalId, proposal.plan.id);
  assert.equal(parseAgentResponse({ kind: 'marketing_video_confirmation', message: null,
    plan: { proposalId: 'another-proposal' } }, pendingContext, [], [], model, skill), null);

  const restored = parsePlanningContext({ images: context.images, pendingMarketingVideoProposal: proposal.plan }, [], model);
  assert.equal(restored.pendingMarketingVideoProposal.id, proposal.plan.id);
  assert.equal(restored.pendingMarketingVideoProposal.status, 'awaiting_confirmation');
});

test('routing accepts a new skill through its metadata and reserves the body for planning', () => {
  const { agentRoutingPrompts, agentSkillPrompt } = createLoader()(path.join(root, 'src/features/agent/prompt.ts'));
  const metadata = { id: 'map-illustration', name: '地图插画', description: '根据位置与地标绘制手绘导览图。' };
  const skill = { ...metadata, executor: 'image-workflow', requires: [], tools: [], body: '# 地图插画\n按用户行程自西向东排列地标。' };
  const prompts = agentRoutingPrompts([skill], true);
  const [rules, index] = prompts[0].split('\n候选技能（JSON）：\n');
  assert.match(rules, /主要交付物/u);
  assert.deepEqual(JSON.parse(index), [metadata]);
  assert.doesNotMatch(prompts.join('\n'), /自西向东|creative-design|image-poster|image-brand-design|ecommerce-image-set/u);
  assert.ok(agentSkillPrompt(skill).includes(skill.body));
});

test('editing a poster proposal updates the design brief along with the image prompt', async () => {
  const load = createLoader();
  const { loadAgentSkills } = load(path.join(root, 'src/features/agent/skill-registry.ts'));
  const { parseAgentResponse } = load(path.join(root, 'src/features/agent/responses.ts'));
  const skill = (await loadAgentSkills()).find(({ id }) => id === 'image-poster');
  const model = 'gpt-image-2';
  const response = { kind: 'image_set_proposal', message: null, plan: {
    title: '陶艺工作坊海报', summary: '请确认海报方案。', globalStyle: '纸张肌理、暖色调。',
    productInfo: [{ label: '主标题', values: ['周末陶艺课'] }, { label: '渠道', values: ['小红书'] }],
    items: [{ slot: '招生海报', direction: '突出课程主标题', title: '陶艺工作坊招生海报',
      prompt: '标题为「周末陶艺课」', referenceNames: [], aspectRatio: '3:4', size: '2K', model }],
  } };
  const context = { images: [] };
  const pendingProposal = parseAgentResponse(response, context, [model], [], '', skill).plan;
  const amended = structuredClone(response);
  amended.plan.productInfo = [{ label: '主标题', values: ['手作陶艺课'] }];
  amended.plan.items[0].prompt = '标题为「手作陶艺课」';
  const result = parseAgentResponse(amended, { ...context, pendingProposal }, [model], [], '', skill);
  assert.deepEqual(result.plan.productInfo, [amended.plan.productInfo[0], response.plan.productInfo[1]]);
  assert.equal(result.plan.items[0].plan.prompt, amended.plan.items[0].prompt);
});

test('a draft with a mismatched title does not disable the valid skills', async (t) => {
  const fs = require('node:fs/promises');
  const readFile = fs.readFile;
  t.mock.method(fs, 'readdir', async () => ['creative-design.md', 'invalid-draft.md']);
  t.mock.method(fs, 'readFile', async (filename, encoding) => filename.endsWith('/invalid-draft.md')
    ? '---\nname: 草稿\ndescription: 待完成\n---\n# 旧标题\n\n草稿正文' : readFile(filename, encoding));
  const warning = t.mock.method(console, 'warn', () => {});
  const { loadAgentSkills } = createLoader()(path.join(root, 'src/features/agent/skill-registry.ts'));
  assert.deepEqual((await loadAgentSkills()).map(({ id }) => id), ['creative-design']);
  assert.deepEqual(warning.mock.calls[0].arguments, ['[agent] 技能文件加载失败', 'invalid-draft.md']);
});

test('a skill can revise a single known image using its original options, independently of composer settings', async () => {
  const load = createLoader();
  const { loadAgentSkills } = load(path.join(root, 'src/features/agent/skill-registry.ts'));
  const { parseAgentResponse } = load(path.join(root, 'src/features/agent/responses.ts'));
  const skill = (await loadAgentSkills()).find(({ id }) => id === 'ecommerce-image-set');
  const model = 'gpt-image-2';
  const plan = { title: '生活场景图', summary: '桌上耳机', prompt: '@product 的原木桌场景', referenceNames: ['product'], model, size: '2K', aspectRatio: '1:1', count: 1 };
  const target = { id: 'target', label: plan.title, referenceName: 'generated1', plan };
  const context = {
    images: ['product', 'generated1'].map((referenceName) => ({ referenceName, fileName: referenceName + '.png' })),
    imageRevisionTargets: [target],
    generation: { kind: 'image', model, size: '4K', aspectRatio: '16:9', count: 8 },
  };
  const submit = { kind: 'image_revision', message: null, plan: { targetId: 'target', prompt: '将 @product 挂在电脑屏幕上，保留原木桌。', referenceNames: ['product'], summary: '修改生活场景图' } };
  const result = parseAgentResponse(submit, context, [model], ['generated1'], '', skill);
  assert.equal(result.targetId, 'target');
  assert.equal(result.plan.count, 1);
  assert.equal(result.plan.size, '2K');
  assert.equal(result.plan.aspectRatio, '1:1');
  assert.deepEqual(result.plan.referenceNames, ['product']);
  assert.equal(parseAgentResponse({ ...submit, plan: { ...submit.plan, targetId: 'unlisted' } }, context, [model], [], '', skill), null);
  assert.equal(parseAgentResponse(submit, context, [model], [], '', { ...skill, supportsImageRevision: false }), null);
});

test('Agent tools can use selected reference images without being declared by the active skill', async () => {
  const { agentToolDeclarations, getAgentToolDeclaration, loadAgentSkills, selectAgentToolReferenceImages } = createLoader()(path.join(root, 'src/features/agent/skill-registry.ts'));
  const skills = await loadAgentSkills();
  const imageSet = skills.find((skill) => skill.id === 'ecommerce-image-set');
  const creative = skills.find((skill) => skill.id === 'creative-design');
  const assets = [
    { referenceName: 'image1', fileName: 'product.png', mimeType: 'image/png', url: 'https://assets.example/1.png', selected: false },
    { referenceName: 'image2', fileName: 'scene.png', mimeType: 'image/png', url: 'https://assets.example/2.png', selected: true },
  ];
  const canvas = { images: assets.map(({ referenceName, fileName }) => ({ referenceName, fileName })), visualAssets: assets };
  assert.equal(agentToolDeclarations['web-search'].id, 'web-search');
  assert.equal(getAgentToolDeclaration(creative, 'web-search').id, 'web-search');
  assert.deepEqual(selectAgentToolReferenceImages([], canvas, []), []);
  assert.deepEqual(selectAgentToolReferenceImages(['visual-analysis'], canvas, []), [assets[1]]);
  assert.deepEqual(selectAgentToolReferenceImages(['web-search'], canvas, ['image1']), [assets[0]]);
  assert.deepEqual(selectAgentToolReferenceImages(['web-search'], { images: canvas.images, visualAssets: [] }, []), []);
  assert.equal(imageSet.tools.some(({ id }) => id === 'web-search'), true);
});

test('storyboard and motion capture are common Agent tools, independent of skill and generation settings', async () => {
  const load = createLoader();
  const { createAgentResponseSchema, parseAgentResponse } = load(path.join(root, 'src/features/agent/responses.ts'));
  const skill = { id: 'conversation', executor: 'conversation' };
  const context = {
    images: [{ referenceName: 'image1', fileName: 'grid.png' }],
    videos: [{ referenceName: 'video1', fileName: 'dance.mp4', durationSeconds: 8 }],
    generationEnabled: false,
  };
  const schema = createAgentResponseSchema(context, ['gpt-image-2'], 'minimax-h3', skill);
  assert.deepEqual(schema.properties.kind.enum, [
    'reply', 'clarification', 'storyboard_workflow', 'motion_capture_workflow',
  ]);

  const storyboard = parseAgentResponse({ kind: 'storyboard_workflow', message: null, plan: {
    kind: 'storyboard', title: '九宫格裁切', summary: '按 3×3 网格裁切。', sourceImageName: 'image1', rows: 3, columns: 3,
  } }, context, ['gpt-image-2'], [], 'minimax-h3', skill);
  assert.equal(storyboard.kind, 'storyboard_workflow');
  assert.equal(storyboard.plan.rows * storyboard.plan.columns, 9);

  const motion = parseAgentResponse({ kind: 'motion_capture_workflow', message: null, plan: {
    kind: 'motion-capture', title: '舞蹈视频深度捕捉', summary: '使用默认参数处理视频。',
    sourceVideoName: 'video1', quality: 'medium', contrast: 1, invert: false,
  } }, context, ['gpt-image-2'], [], 'minimax-h3', skill);
  assert.equal(motion.kind, 'motion_capture_workflow');
  assert.deepEqual([motion.plan.quality, motion.plan.contrast, motion.plan.invert], ['medium', 1, false]);

  const clarification = parseAgentResponse({ kind: 'clarification', message: '要按几行几列裁切？', plan: null }, context, [], [], '', skill);
  assert.equal(clarification.kind, 'clarification');
});

test('ecommerce proposals enforce the skill limit, use the selected image settings, and wait for confirmation', async () => {
  const load = createLoader();
  const { createAgentResponseSchema, parseAgentResponse } = load(path.join(root, 'src/features/agent/responses.ts'));
  const { loadAgentSkills } = load(path.join(root, 'src/features/agent/skill-registry.ts'));
  const skill = (await loadAgentSkills()).find(({ id }) => id === 'ecommerce-image-set');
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
  assert.ok(schema.properties.kind.enum.includes('image_set_workflow'));
  const fullSetContext = { ...context, requiresImageSetConfirmation: true };
  const fullSetSchema = createAgentResponseSchema(fullSetContext, ['gpt-image-2'], '', skill);
  assert.ok(fullSetSchema.properties.kind.enum.includes('image_set_proposal'));
  assert.ok(!fullSetSchema.properties.kind.enum.includes('image_set_workflow'));
  const conversationSchema = createAgentResponseSchema(context, ['gpt-image-2'], '', { id: 'copywriting', executor: 'conversation' });
  assert.deepEqual(conversationSchema.properties.kind.enum, ['reply', 'clarification', 'storyboard_workflow']);
  const defaultContext = { images: context.images };
  const defaultSchema = createAgentResponseSchema(defaultContext, ['gpt-image-2'], '', skill);
  const defaultProposal = defaultSchema.properties.plan.anyOf.find((entry) => entry.properties?.items);
  assert.equal(defaultProposal.properties.items.minItems, 1);
  assert.equal(defaultProposal.properties.items.maxItems, 8);
  const productInfoSchema = defaultProposal.properties.productInfo;
  assert.equal(productInfoSchema.type, 'array');
  assert.deepEqual(productInfoSchema.items.required, ['label', 'values']);
  assert.equal(productInfoSchema.items.properties.product, undefined);
  assert.match(skill.body, /默认 8 张/u);
  const parsed = parseAgentResponse(proposal, context, ['gpt-image-2'], [], '', skill);
  assert.equal(parsed.kind, 'image_set_proposal');
  assert.equal(parsed.plan.status, 'awaiting_confirmation');
  assert.equal(parsed.plan.items.length, 2);
  assert.ok(parsed.plan.items.every((item) => item.plan.count === 1 && item.plan.aspectRatio === '1:1' && item.plan.size === '2K'));
  assert.notEqual(parsed.plan.items[0].id, parsed.plan.items[1].id);
  const directWorkflow = { ...structuredClone(proposal), kind: 'image_set_workflow' };
  assert.equal(parseAgentResponse(directWorkflow, context, ['gpt-image-2'], [], '', skill).kind, 'image_set_workflow');
  assert.equal(parseAgentResponse(directWorkflow, fullSetContext, ['gpt-image-2'], [], '', skill), null);
  for (const count of [1, 5, 8, 9]) {
    const sizedProposal = { ...proposal, plan: { ...proposal.plan,
      items: Array.from({ length: count }, () => proposal.plan.items[1]) } };
    const sizedResult = parseAgentResponse(sizedProposal, context, ['gpt-image-2'], ['image1'], '', skill);
    if (count === 9) assert.equal(sizedResult, null);
    else assert.equal(sizedResult.plan.items.length, count);
  }
  const customFields = structuredClone(proposal);
  customFields.plan.productInfo = [
    { label: '品牌调性', values: ['克制、轻盈'] },
    { label: '拍摄氛围', values: ['安静的通勤清晨'] },
  ];
  const customFieldsParsed = parseAgentResponse(customFields, context, ['gpt-image-2'], [], '', skill);
  assert.deepEqual(customFieldsParsed.plan.productInfo, customFields.plan.productInfo);
});

test('automatic image settings resolve per-item aspect ratio from the matched skill type', async () => {
  const load = createLoader();
  const { createAgentResponseSchema, parseAgentResponse } = load(path.join(root, 'src/features/agent/responses.ts'));
  const { loadAgentSkills } = load(path.join(root, 'src/features/agent/skill-registry.ts'));
  const skill = (await loadAgentSkills()).find(({ id }) => id === 'ecommerce-image-set');
  const context = {
    images: [{ referenceName: 'image1', fileName: '耳机.png', aspectRatio: '4:3' }],
    generation: { kind: 'image', model: 'gpt-image-2', aspectRatio: '16:9', size: '2K',
      modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto' },
  };
  const schema = createAgentResponseSchema(context, ['gpt-image-2'], '', skill);
  const proposalSchema = schema.properties.plan.anyOf.find((entry) => entry.properties?.items);
  assert.deepEqual(proposalSchema.properties.items.items.properties.aspectRatio.enum,
    ['16:9', '9:16', '4:3', '3:4', '1:1', '3:2', '2:3', '21:9', '2:1']);

  const result = parseAgentResponse({
    kind: 'image_set_proposal', message: null,
    plan: { title: '耳机白底图', summary: '生成一张商品白底主图。', globalStyle: '干净的商业摄影。',
      productInfo: [{ label: '商品', values: ['头戴式耳机'] }],
      items: [{ slot: '白底主图', direction: '白底主图，商品完整展示。', title: '耳机白底主图',
        prompt: '以 @image1 为商品参考，生成一张白底商品主图，完整展示耳机。', referenceNames: ['image1'],
        model: 'gpt-image-2', aspectRatio: '4:3', size: '2K' }] },
  }, context, ['gpt-image-2'], ['image1'], '', skill, ['image1'], {
    preferredImageModel: 'gpt-image-2', userPrompt: '生成这件商品的白底图。',
  });
  assert.equal(result.kind, 'image_set_proposal');
  assert.equal(result.plan.items[0].plan.aspectRatio, '1:1');
  assert.equal(result.plan.items[0].plan.size, '2K');
});

test('product research can answer immediately and merge confirmed facts into the matching product profile', async () => {
  const load = createLoader();
  const { createAgentResponseSchema, parseAgentResponse } = load(path.join(root, 'src/features/agent/responses.ts'));
  const { loadAgentSkills } = load(path.join(root, 'src/features/agent/skill-registry.ts'));
  const skill = (await loadAgentSkills()).find(({ id }) => id === 'ecommerce-image-set');
  const source = { title: '官方耳机资料', url: 'https://brand.example/headphones' };
  const excerpt = { ...source, excerpt: '官方页面显示该耳机支持主动降噪。' };
  const context = {
    images: [{ referenceName: 'image1', fileName: '耳机.png' }],
    productProfile: { skillId: skill.id, referenceNames: ['image1'],
      productInfo: [{ label: '类目', values: ['耳机'] }], productSources: [], productEvidence: [] },
    productResearchTarget: { skillId: skill.id, referenceNames: ['image1'] },
    productSearchResults: [excerpt], productSearchArchive: [excerpt],
  };
  const schema = createAgentResponseSchema(context, ['gpt-image-2'], '', skill);
  assert.ok(schema.properties.kind.enum.includes('product_research_reply'));
  const result = parseAgentResponse({
    kind: 'product_research_reply', message: '查到这款耳机支持主动降噪。',
    plan: { productInfo: [{ label: '卖点池', values: ['支持主动降噪'] }] },
  }, context, ['gpt-image-2'], ['image1'], '', skill);
  assert.equal(result.kind, 'product_research_reply');
  assert.equal(result.profile.referenceNames[0], 'image1');
  assert.deepEqual(result.profile.productInfo, [
    { label: '类目', values: ['耳机'] },
    { label: '卖点池', values: ['支持主动降噪'], referenceNames: ['image1'] },
  ]);
  assert.deepEqual(result.profile.productSources, [source]);
  assert.deepEqual(result.profile.productEvidence, [excerpt]);
});
