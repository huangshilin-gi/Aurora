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
  const localRequire = (name) => name.startsWith('@/') ? load(path.join(root, 'src', `${name.slice(2)}.ts`))
    : name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}
const { collectAgentImages, collectAgentProductProfiles, imageAssetKey } = load(path.join(root, 'src/features/agent/images.ts'));
const { getImplicitlySelectedImageNames } = load(path.join(root, 'src/features/agent/selection.ts'));
const { parseImagePlan, parsePlanningContext } = load(path.join(root, 'src/features/agent/plans.ts'));
const { parseProductEvidence } = load(path.join(root, 'src/lib/web-sources.ts'));
const { buildAgentImageRevision, buildAgentImageSetWorkflows, buildAgentImageWorkflow, buildAgentMotionCaptureWorkflow, buildAgentStoryboardWorkflow, getAgentTaskStatus } = load(path.join(root, 'src/features/agent/workflows.ts'));
const { syncWorkflowReferenceAssets } = load(path.join(root, 'src/lib/workflow-reference-assets.ts'));
const { imageWorkflowSignature, runImageNodeGeneration, getImageNodeConfig, getImageReferences, prepareMissingImageNodes } = load(path.join(root, 'src/features/image-generation/workflow.ts'));
const { duplicateWorkflowSelection } = load(path.join(root, 'src/lib/workflow-operations.ts'));
const { runAgentWorkflow } = load(path.join(root, 'src/features/agent/video-execution.ts'));

const media = (name) => ({ kind: 'image', name: `${name}.png`, mimeType: 'image/png', url: `https://assets.example/${name}.png`, storageUrl: `https://assets.example/${name}.png` });
const attachment = (name) => ({ id: name, ...media(name) });
const plan = { title: '背景与小狗合成', summary: '连接两张素材，准备方形 2K 图片，提交后自动生成。', prompt: '以 @image1 为背景，@image2 小狗坐在中央仰望天空。', referenceNames: ['image1', 'image2'], aspectRatio: '1:1', size: '2K', model: 'gpt-image-2', count: 1 };
const images = () => collectAgentImages([], [], [attachment('background'), attachment('dog')]);
const context = () => ({ images: images().map(({ referenceName, fileName }) => ({ referenceName, fileName })) });
const build = () => buildAgentImageWorkflow(plan, images(), [], [], 1);
const fakeFlow = (built) => {
  let nodes = structuredClone(built.nodes);
  let edges = structuredClone(built.edges);
  return { getNodes: () => nodes, getEdges: () => edges,
    setNodes: (next) => { nodes = typeof next === 'function' ? next(nodes) : next; },
    setEdges: (next) => { edges = typeof next === 'function' ? next(edges) : next; },
    addEdges: (added) => { edges = [...edges, ...added]; },
    updateNodeData: (id, data) => { nodes = nodes.map((node) => node.id === id ? { ...node, data: { ...node.data, ...data } } : node); } };
};

test('an explicit @ reference suppresses the separately selected canvas-image context', () => {
  const nodes = [
    { id: 'selected', selected: true, data: { kind: 'material', referenceName: 'product', media: media('shirt') } },
    { id: 'unselected', selected: false, data: { kind: 'material', referenceName: 'scene', media: media('beach') } },
  ];

  assert.deepEqual(getImplicitlySelectedImageNames(nodes, []), ['product']);
  assert.deepEqual(getImplicitlySelectedImageNames(nodes, ['product']), []);
  assert.deepEqual(getImplicitlySelectedImageNames(nodes, ['scene']), []);
});

test('Agent builds standalone storyboard and depth-capture nodes from directly uploaded materials', () => {
  const image = images()[0];
  const storyboard = buildAgentStoryboardWorkflow({ kind: 'storyboard', title: '九宫格分镜', summary: '均分为九张。',
    sourceImageName: image.referenceName, rows: 3, columns: 3 }, [image], [], [], 1);
  assert.equal(storyboard.nodes[0].data.kind, 'storyboard');
  assert.equal(storyboard.nodes[0].data.storyboardSourceIsDirect, true);
  assert.equal(storyboard.nodes[0].data.storyboardRows, 3);
  assert.equal(storyboard.nodes[0].data.storyboardColumns, 3);
  assert.deepEqual(storyboard.edges, []);
  assert.equal(getAgentTaskStatus(storyboard.task, storyboard.nodes, storyboard.edges), 'ready');

  const video = { kind: 'video', name: 'dance.mp4', mimeType: 'video/mp4', url: 'https://assets.example/dance.mp4',
    storageUrl: 'https://assets.example/dance.mp4', durationSeconds: 8 };
  const videoAsset = { referenceName: 'video1', fileName: video.name, mimeType: video.mimeType,
    mediaKind: 'video', canReference: true, durationSeconds: video.durationSeconds, media: video };
  const motion = buildAgentMotionCaptureWorkflow({ kind: 'motion-capture', title: '深度捕捉', summary: '采用默认参数处理视频。',
    sourceVideoName: 'video1', quality: 'medium', contrast: 1, invert: false }, [videoAsset], [], [], 2);
  assert.equal(motion.nodes[0].data.kind, 'motion');
  assert.equal(motion.nodes[0].data.motionCaptureSourceIsDirect, true);
  assert.deepEqual(motion.nodes[0].data.motionCaptureInputMedia, video);
  assert.deepEqual(motion.nodes[0].data.motionCaptureConfig, { quality: 'medium', contrast: 1, invert: false });
  assert.deepEqual(motion.edges, []);
  assert.equal(getAgentTaskStatus(motion.task, motion.nodes, motion.edges), 'ready');
});

test('Agent result cards receive every storyboard frame produced by the shared runner', async (t) => {
  const image = images()[0];
  const built = buildAgentStoryboardWorkflow({ kind: 'storyboard', title: '四格分镜', summary: '按 2×2 裁切。',
    sourceImageName: image.referenceName, rows: 2, columns: 2 }, [image], [], [], 1);
  const flow = fakeFlow(built);
  const frames = Array.from({ length: 4 }, (_, index) => ({ id: `material-${index + 1}`, referenceName: `分镜${index + 1}`,
    media: { kind: 'image', name: `frame-${index + 1}.png`, mimeType: 'image/png', url: `https://assets.example/frame-${index + 1}.png` } }));
  const storyboard = load(path.join(root, 'src/features/storyboard/workflow.ts'));
  t.mock.method(storyboard, 'runStoryboardNode', async () => frames);
  const result = await runAgentWorkflow(built.task, flow, { signal: new AbortController().signal, flush: async () => true });
  assert.deepEqual(result.outputs.map(({ nodeId }) => nodeId), frames.map(({ id }) => id));
  assert.deepEqual(result.outputs.map(({ title, media }) => [title, media.name]), frames.map((frame) => [frame.referenceName, frame.media.name]));
});

test('confirming an ecommerce set builds one independently prompted image node per item', () => {
  const proposal = {
    id: 'proposal-1', skillId: 'ecommerce-image-set', title: '商品套图', summary: '两张商品图片。',
    productInfo: { product: '头戴耳机', category: '数码3C', sellingPoints: [], audience: '未提供', usageScenarios: [] },
    globalStyle: '白色商业摄影', status: 'awaiting_confirmation',
    items: [1, 2].map((index) => ({ id: `item-${index}`, slot: index === 1 ? '白底主图' : '详情图', direction: `图位 ${index}`,
      plan: { ...plan, title: `图位 ${index}`, prompt: `以 @image1 为商品参考，生成图位 ${index}。`, referenceNames: ['image1'], count: 1 } })),
  };
  const built = buildAgentImageSetWorkflows(proposal, images(), [], [], 1);
  const imageNodes = built.nodes.filter((node) => node.data.kind === 'image');
  assert.equal(imageNodes.length, 2);
  assert.equal(built.tasks.length, 2);
  assert.equal(built.nodes.filter((node) => node.data.kind === 'material').length, 0);
  assert.equal(built.edges.length, 0);
  assert.deepEqual(imageNodes.map((node) => node.data.body), proposal.items.map((item) => item.plan.prompt));
  assert.ok(imageNodes.every((node) => node.data.referenceAssets.length === 1 && node.data.referenceAssets[0].referenceName === 'image1'));
  assert.ok(imageNodes.every((node) => node.data.imageConfig.count === 1));
  assert.equal(new Set(imageNodes.map((node) => node.id)).size, 2);
  assert.ok(built.tasks.every((task) => task.status === 'ready' && task.kind === 'image'));
  const synced = load(path.join(root, 'src/lib/workflow-reference-assets.ts')).syncWorkflowReferenceAssets(built.nodes, built.edges);
  assert.ok(built.tasks.every((task) => imageWorkflowSignature(task.imageNodeId, synced, built.edges) === task.signature));
  const product = { id: 'existing-product', type: 'material', position: { x: 0, y: 0 },
    data: { kind: 'material', title: '商品', referenceName: 'image1', body: '', accent: '', media: media('product') } };
  const connected = buildAgentImageSetWorkflows(proposal, collectAgentImages([product], [], []), [product], [], 1);
  assert.deepEqual(connected.edges.map(({ source, target }) => [source, target]), connected.nodes.map(({ id }) => [product.id, id]));
  assert.ok(connected.nodes.every((node) => !node.data.referenceAssets.length));
});

test('catalogue includes old uploads, drafts, canvas results and frames; aliases survive reload and deletion', () => {
  const node = { id: 'result', position: { x: 0, y: 0 }, data: { kind: 'image', media: media('result'), referenceName: '成品', storyboardFrames: [{ referenceName: '分镜1', media: media('frame') }] } };
  const history = [{ role: 'user', text: 'old', attachments: [attachment('old')] }];
  const all = collectAgentImages([node], history, [attachment('draft'), attachment('old')]);
  assert.equal(all.length, 4);
  assert.deepEqual(new Set(all.map((asset) => asset.fileName)), new Set(['result.png', 'frame.png', 'old.png', 'draft.png']));
  assert.deepEqual(all.filter(({ menuGroup }) => menuGroup === 'direct').map(({ fileName }) => fileName), ['old.png', 'draft.png']);
  assert.deepEqual(all.filter(({ menuGroup }) => menuGroup === 'category').map(({ fileName }) => fileName), ['result.png', 'frame.png']);
  const aliases = Object.fromEntries(all.map((asset) => [imageAssetKey(asset.media), asset.referenceName]));
  const next = collectAgentImages([], history, [attachment('new')], aliases);
  assert.equal(next.find((asset) => asset.fileName === 'old.png').referenceName, aliases[media('old').url]);
  assert.ok(!Object.values(aliases).includes(next.find((asset) => asset.fileName === 'new.png').referenceName));
});

test('named image outputs expose the current canvas title while retaining saved reference aliases', () => {
  const output = media('macbook-display');
  const node = { id: 'output', data: { kind: 'image', title: '大屏卖点图', referenceName: '生成图', media: output, generatedImages: [output] } };
  const aliases = { [imageAssetKey(output)]: '生成图-9' };
  const display = (title) => collectAgentImages([{ ...node, data: { ...node.data, title } }], [], [], aliases)
    .map(({ referenceName, displayName, canvasNodeId }) => ({ referenceName, displayName, canvasNodeId }));

  assert.deepEqual(display('大屏卖点图'), [{ referenceName: '生成图-9', displayName: '大屏卖点图', canvasNodeId: 'output' }]);
  assert.deepEqual(display('15.3 英寸大屏'), [{ referenceName: '生成图-9', displayName: '15.3 英寸大屏', canvasNodeId: 'output' }]);
  assert.equal(display(' ')[0].displayName, undefined);
});

test('product evidence remains complete and reusable for the exact source product', () => {
  const product = attachment('macbook');
  const referenceName = collectAgentImages([], [], [product])[0].referenceName;
  const key = imageAssetKey(product);
  const excerpt = '官方商品页资料'.repeat(1800);
  const proposal = {
    id: 'research-plan',
    skillId: 'ecommerce-image-set',
    title: 'MacBook Air 白底图',
    summary: '白底图方案',
    productInfo: [
      { label: '商品名称', values: ['MacBook Air'] },
      { label: '类目', values: ['笔记本电脑'] },
      { label: '卖点池', values: ['窄边框全面屏', '全尺寸键盘', '长续航'] },
    ],
    productSources: [{ title: 'Apple 产品页面', url: 'https://www.apple.com/macbook-air/' }],
    productEvidence: [{ title: 'Apple 产品页面', url: 'https://www.apple.com/macbook-air/', excerpt }],
    productReferenceKeys: [key],
    globalStyle: '简洁', status: 'confirmed',
    items: [{ id: 'main', slot: '白底图', direction: '展示外观',
      plan: { ...plan, title: 'MacBook Air 白底图', referenceNames: [referenceName] } }],
  };
  const conversations = [
    { role: 'assistant', text: '第一次已经确认商品资料', imageSetProposal: proposal },
    { role: 'assistant', text: '后来新增的图位', imageSetProposal: {
      ...proposal, id: 'later-plan', productReferenceKeys: undefined, productEvidence: undefined,
      productSources: undefined, productInfo: [{ label: '商品名称', values: ['MacBook Air'] }],
    } },
  ];
  const profiles = collectAgentProductProfiles(conversations, collectAgentImages([], [], [product]));
  assert.equal(profiles.length, 1);
  assert.deepEqual(profiles[0].referenceNames, [referenceName]);
  assert.deepEqual(profiles[0].productInfo, proposal.productInfo);
  assert.equal(profiles[0].globalStyle, proposal.globalStyle);
  assert.equal(profiles[0].productEvidence[0].excerpt, excerpt);
  assert.equal(parseProductEvidence([{ ...proposal.productEvidence[0], excerpt: '再次出现的来源摘录' }])[0].excerpt, '再次出现的来源摘录');
  const repeated = parseProductEvidence([
    { ...proposal.productEvidence[0], excerpt: '前半段' },
    { ...proposal.productEvidence[0], excerpt: '后半段' },
  ]);
  assert.equal(repeated[0].excerpt, '前半段\n后半段');

  const anotherProduct = attachment('camera');
  const otherProfile = collectAgentProductProfiles([proposal], collectAgentImages([], [], [anotherProduct]));
  assert.deepEqual(otherProfile, [], 'a profile cannot cross to a different product image');

  const secondProduct = attachment('watch');
  const twoImages = collectAgentImages([], [], [product, secondProduct]);
  const [firstName, secondName] = twoImages.map(({ referenceName }) => referenceName);
  const multiProductProposal = {
    ...proposal,
    id: 'multi-product-plan',
    productReferenceKeys: twoImages.map(({ media }) => imageAssetKey(media)),
    productInfo: [
      { label: '商品名称', values: ['MacBook Air'], referenceNames: [firstName] },
      { label: '重量', values: ['120 克'], referenceNames: [firstName] },
      { label: '商品名称', values: ['运动手表'], referenceNames: [secondName] },
      { label: '重量', values: ['48 克'], referenceNames: [secondName] },
    ],
    productSources: [
      { title: '电脑官方页', url: 'https://brand.example/laptop', referenceNames: [firstName] },
      { title: '手表官方页', url: 'https://brand.example/watch', referenceNames: [secondName] },
    ],
    productEvidence: [
      { title: '电脑官方页', url: 'https://brand.example/laptop', excerpt: '电脑资料', referenceNames: [firstName] },
      { title: '手表官方页', url: 'https://brand.example/watch', excerpt: '手表资料', referenceNames: [secondName] },
    ],
    items: twoImages.map(({ referenceName }, index) => ({ id: `item-${index}`, slot: '卖点图', direction: '展示商品数据',
      plan: { ...plan, referenceNames: [referenceName] } })),
  };
  const separateProfiles = collectAgentProductProfiles([{ role: 'assistant', text: '分别制作两款商品', imageSetProposal: multiProductProposal }], twoImages);
  assert.equal(separateProfiles.length, 2);
  assert.deepEqual(separateProfiles.map(({ productInfo }) => productInfo.map(({ label }) => label)), [
    ['商品名称', '重量'], ['商品名称', '重量'],
  ]);
  assert.deepEqual(separateProfiles.map(({ productEvidence: evidence }) => evidence?.[0].excerpt), ['电脑资料', '手表资料']);
});

test('renamed material and layer aliases replace cached names and follow undo without renaming other gallery images', () => {
  for (const kind of ['material', 'draw']) {
    const uploaded = media('original');
    const material = { id: kind, data: { kind, media: uploaded, referenceName: '灰猫' } };
    const output = { id: 'output', data: { kind: 'image', media: uploaded, referenceName: '生成图' } };
    const aliases = { [imageAssetKey(uploaded)]: 'image1' };
    const renamed = collectAgentImages([output, material], [], [], aliases);
    assert.equal(renamed.length, 1);
    assert.equal(renamed[0].referenceName, '灰猫');
    const undone = collectAgentImages([{ ...material, data: { ...material.data, referenceName: 'image1' } }], [], [], { [imageAssetKey(uploaded)]: '灰猫' });
    assert.equal(undone[0].referenceName, 'image1');
  }
});

test('duplicate material aliases converge instead of allocating another name on every render', () => {
  const nodes = ['first', 'second', 'third'].map((id) => ({ id, data: { kind: 'material', media: media(id), referenceName: 'image1' } }));
  let aliases = {};
  let previous;
  for (let render = 0; render < 5; render += 1) {
    const assets = collectAgentImages(nodes, [], [], aliases);
    const next = Object.fromEntries(assets.map((asset) => [imageAssetKey(asset.media), asset.referenceName]));
    if (previous) assert.deepEqual(next, previous, 'the second and later renders must keep the same aliases');
    assert.equal(new Set(Object.values(next)).size, 3);
    previous = next;
    aliases = { ...aliases, ...next };
  }
});

test('invalid and case-insensitive legacy material names retain stable fallbacks after reload', () => {
  for (const names of [['image1', 'IMAGE1'], ['invalid name', 'invalid name'], ['@old', 'a'.repeat(33)]]) {
    const nodes = names.map((referenceName, index) => ({ id: `legacy-${index}`, data: { kind: 'material', media: media(`legacy-${index}`), referenceName } }));
    const original = structuredClone(nodes);
    let aliases = {};
    const first = collectAgentImages(nodes, [], [], aliases);
    const expected = first.map((asset) => asset.referenceName);
    for (let render = 0; render < 5; render += 1) {
      aliases = Object.fromEntries(collectAgentImages(nodes, [], [], aliases).map((asset) => [imageAssetKey(asset.media), asset.referenceName]));
      assert.deepEqual(Object.values(aliases), expected);
      assert.equal(new Set(Object.values(aliases).map((name) => name.toLowerCase())).size, names.length);
    }
    assert.deepEqual(nodes, original, 'opening an old canvas must not rewrite its nodes');
  }
});

test('plans reject fabricated references, omitted explicit mentions, invalid sizes and unavailable models', () => {
  assert.deepEqual(parseImagePlan(plan, context(), [plan.model], ['image1', 'image2']), plan);
  for (const invalid of [
    { ...plan, referenceNames: ['image1'] }, { ...plan, referenceNames: ['image1', 'image1'] },
    { ...plan, prompt: '@missing', referenceNames: ['missing'] }, { ...plan, size: '8K' },
    { ...plan, model: 'unavailable' }, { ...plan, aspectRatio: 'auto' },
    { ...plan, prompt: '@image1', referenceNames: ['image1'] },
    { ...plan, autoGenerate: true }, { ...plan, nodes: [] }, { ...plan, size: 2 },
    { ...plan, title: '   ' }, { ...plan, summary: '' }, { ...plan, referenceNames: null },
  ]) assert.equal(parseImagePlan(invalid, context(), [plan.model], ['image1', 'image2']), null);
  assert.equal(parsePlanningContext({ images: [context().images[0], context().images[0]] }, [plan.model]), null);
  assert.deepEqual(parsePlanningContext({ ...context(), previousPlan: plan }, [plan.model]).previousPlan, plan);
});

test('canvas setup stores both references in one image node without creating links; new versions preserve old results', (t) => {
  const request = t.mock.method(global, 'fetch', async () => { throw new Error('unexpected paid call'); });
  const first = build();
  assert.equal(first.nodes.length, 1);
  assert.equal(first.edges.length, 0);
  assert.deepEqual(first.task.materialNodeIds, []);
  assert.equal(first.task.status, 'ready');
  const output = first.nodes.find((node) => node.id === first.task.imageNodeId);
  assert.deepEqual(output.data.referenceAssets.map(({ referenceName, media }) => [referenceName, media.url]), images().map(({ referenceName, media }) => [referenceName, media.url]));
  assert.ok(output.data.referenceAssets.every((asset) => asset.sourceNodeId === undefined));
  assert.deepEqual(output.data.imageConfig, { prompt: plan.prompt, size: '2K', aspectRatio: '1:1', model: plan.model, count: 1 });
  first.nodes[first.nodes.length - 1].data.media = media('first-result');
  first.nodes[first.nodes.length - 1].data.imageGenerationStatus = 'succeeded';
  const original = structuredClone(first);
  const revision = buildAgentImageWorkflow({ ...plan, prompt: `${plan.prompt} 把小狗移到左边。` }, images(), first.nodes, first.edges, 2);
  assert.deepEqual(first, original);
  assert.ok(revision.nodes.every((node) => !first.nodes.some((old) => old.id === node.id)));
  assert.ok(revision.nodes[0].position.x > first.nodes.at(-1).position.x);
  assert.equal(revision.task.version, 2);
  assert.equal(request.mock.callCount(), 0);
});

test('automatic reference snapshots preserve direct Agent references and do not invalidate the signature', () => {
  const built = build();
  const syncedNodes = syncWorkflowReferenceAssets(built.nodes, built.edges);
  const output = syncedNodes.find((node) => node.id === built.task.imageNodeId);
  assert.equal(output.data.referenceAssets.length, 2);
  assert.ok(output.data.referenceAssets.every((asset) => asset.sourceNodeId === undefined));
  assert.equal(imageWorkflowSignature(output.id, syncedNodes, built.edges), built.task.signature);
});

test('Agent generation uses the original canvas node for a connected reference and an embedded copy for a chat upload', async (t) => {
  const background = { id: 'existing', type: 'image', position: { x: 0, y: 0 },
    data: { kind: 'image', title: '既有背景', referenceName: '生成图-3', body: '', accent: '', media: media('background') } };
  const assets = collectAgentImages([background], [], [attachment('dog')], {
    [imageAssetKey(background.data.media)]: 'image1', [media('dog').storageUrl]: 'dog',
  });
  const mixedPlan = { ...plan, prompt: '以 @image1 为背景，加入 @dog。', referenceNames: ['image1', 'dog'] };
  const built = buildAgentImageWorkflow(mixedPlan, assets, [background], [], 1);
  const [output] = built.nodes;
  assert.equal(built.nodes.length, 1);
  assert.deepEqual(built.edges.map(({ source, target }) => [source, target]), [[background.id, output.id]]);
  assert.deepEqual(output.data.referenceAssets.map(({ referenceName }) => referenceName), ['dog']);
  const nodes = syncWorkflowReferenceAssets([background, output], built.edges);
  assert.equal(imageWorkflowSignature(output.id, nodes, built.edges), built.task.signature);
  assert.deepEqual(getImageReferences(output.id, nodes, []).map(({ referenceName }) => referenceName), ['dog']);
  const nextPlan = { ...mixedPlan, prompt: '以 @image1 为背景。', referenceNames: ['image1'] };
  const revised = buildAgentImageRevision(nextPlan, nodes[1], assets, nodes, built.edges, 2);
  assert.deepEqual(revised.edges, built.edges);
  assert.deepEqual(revised.target.data.referenceAssets, []);
  const standalone = duplicateWorkflowSelection(nodes, built.edges, [output.id]);
  assert.equal(standalone.edges.length, 0);
  assert.equal(getImageReferences(standalone.nodes[0].id, standalone.nodes, standalone.edges).length, 2);
  const pair = duplicateWorkflowSelection(nodes, built.edges, [background.id, output.id]);
  assert.deepEqual(getImageReferences(pair.nodes[1].id, pair.nodes, pair.edges).map(({ storageUrl }) => storageUrl).sort(),
    [media('background').storageUrl, media('dog').storageUrl].sort());

  const flow = fakeFlow({ nodes, edges: built.edges });
  const fetch = t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: plan.model }] });
    assert.equal(url, '/api/image/generate');
    assert.deepEqual(JSON.parse(options.body.get('referenceNames')), ['image1', 'dog']);
    assert.deepEqual(JSON.parse(options.body.get('referenceUrls')), [media('background').storageUrl, media('dog').storageUrl]);
    return Response.json({ image: media('result') });
  });
  await runAgentWorkflow(built.task, flow, { signal: new AbortController().signal, flush: async () => true });
  assert.equal(fetch.mock.callCount(), 2);
});

test('Agent image edges carry only the requested storyboard frames', () => {
  const story = { id: 'story', type: 'storyboard', position: { x: 0, y: 0 },
    data: { kind: 'storyboard', title: '分镜', body: '', accent: '',
      storyboardFrames: [1, 2, 3].map((column) => ({ id: `frame-${column}`, row: 1, column, referenceName: `分镜${column}`, media: media(`frame-${column}`) })) } };
  const currentPlan = { ...plan, prompt: '结合 @分镜2 和 @分镜3 。', referenceNames: ['分镜2', '分镜3'] };
  const built = buildAgentImageWorkflow(currentPlan, collectAgentImages([story], [], []), [story], [], 1);
  const [output] = built.nodes;
  assert.equal(built.edges.length, 1);
  assert.equal(built.edges[0].source, story.id);
  const nodes = syncWorkflowReferenceAssets([story, output], built.edges);
  const names = ['分镜2', '分镜3'];
  assert.deepEqual(getImageReferences(output.id, nodes, built.edges).map(({ referenceName }) => referenceName), names);
  assert.deepEqual(nodes[1].data.referenceAssets.map(({ referenceName }) => referenceName), names);
});

test('workflow signatures become stale when prompt, size, image or connection changes; moving a node is safe', () => {
  const built = build();
  assert.equal(getAgentTaskStatus(built.task, built.nodes, built.edges), 'ready');
  assert.equal(getAgentTaskStatus(built.task, built.nodes.map((node) => ({ ...node, position: { x: 999, y: 111 } })), built.edges), 'ready');
  for (const change of [
    (flow) => flow.updateNodeData(built.task.imageNodeId, { imageConfig: { ...plan, prompt: 'different' } }),
    (flow) => flow.updateNodeData(built.task.imageNodeId, { imageConfig: { ...plan, size: '4K' } }),
    (flow) => flow.updateNodeData(built.task.imageNodeId, { imageConfig: { ...plan, count: 3 } }),
    (flow) => flow.updateNodeData(built.task.imageNodeId, { referenceAssets: built.nodes[0].data.referenceAssets.map((asset) => ({ ...asset, media: media('changed') })) }),
    (flow) => flow.updateNodeData(built.task.imageNodeId, { referenceAssets: [] }),
  ]) { const flow = fakeFlow(built); change(flow); assert.equal(getAgentTaskStatus(built.task, flow.getNodes(), flow.getEdges()), 'stale'); }
  assert.equal(getAgentTaskStatus({ ...built.task, status: 'cancelled' }, built.nodes, built.edges), 'cancelled');
});

test('shared generation runner checks its pre-submit guard and submits ordered references once', async (t) => {
  const built = build();
  const flow = fakeFlow(built);
  let approve;
  const gate = new Promise((resolve) => { approve = resolve; });
  const submitted = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: plan.model }] });
    assert.equal(url, '/api/image/generate');
    submitted.push(options.body);
    return Response.json({ image: media('generated') });
  });
  let reachedGate;
  const atGate = new Promise((resolve) => { reachedGate = resolve; });
  const running = runImageNodeGeneration(built.task.imageNodeId, flow, { beforeSubmit: () => { reachedGate(); return gate; } });
  await atGate;
  assert.equal(submitted.length, 0);
  await assert.rejects(runImageNodeGeneration(built.task.imageNodeId, flow), /重复提交/);
  approve();
  await running;
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].get('prompt'), plan.prompt);
  assert.equal(submitted[0].get('size'), '2K');
  assert.equal(submitted[0].get('count'), '1');
  assert.deepEqual(JSON.parse(submitted[0].get('referenceNames')), ['image1', 'image2']);
  assert.deepEqual(JSON.parse(submitted[0].get('referenceUrls')), images().map((image) => image.media.storageUrl));
  assert.equal(getAgentTaskStatus(built.task, flow.getNodes(), flow.getEdges()), 'succeeded');
});

test('Agent automatically submits a prepared image workflow after the canvas saves', async (t) => {
  const built = build();
  const flow = fakeFlow(built);
  let saves = 0;
  let submissions = 0;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: plan.model }] });
    assert.equal(url, '/api/image/generate');
    submissions += 1;
    assert.equal(options.body.get('prompt'), plan.prompt);
    return Response.json({ image: media('automatic-image') });
  });

  await runAgentWorkflow(built.task, flow, { signal: new AbortController().signal, flush: async () => { saves += 1; return true; } });

  assert.equal(saves, 1);
  assert.equal(submissions, 1);
  assert.equal(flow.getNodes().at(-1).data.imageGenerationStatus, 'succeeded');
  assert.equal(getAgentTaskStatus(built.task, flow.getNodes(), flow.getEdges()), 'succeeded');
});

test('rejected pre-submit guards, missing images and interrupted requests never submit or retry', async (t) => {
  const built = build();
  const flow = fakeFlow(built);
  let paid = 0;
  t.mock.method(global, 'fetch', async (url) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: plan.model }] });
    paid++;
    throw new Error('network');
  });
  await assert.rejects(runImageNodeGeneration(built.task.imageNodeId, flow, { beforeSubmit: async () => { throw new Error('canvas changed'); } }), /canvas changed/);
  assert.equal(paid, 0);
  assert.equal(getAgentTaskStatus({ ...built.task, status: 'generating' }, flow.getNodes(), flow.getEdges()), 'failed');
  const missing = fakeFlow(built);
  missing.updateNodeData(built.task.imageNodeId, { referenceAssets: [] });
  await assert.rejects(runImageNodeGeneration(built.task.imageNodeId, missing), /找不到/);
  assert.equal(paid, 0);
  assert.equal(imageWorkflowSignature('deleted', [], []), '');
});

test('manual generation still merges linked prompt nodes and checks their references', () => {
  const built = build();
  const output = built.nodes.at(-1);
  const prompt = { id: 'prompt', position: { x: 0, y: 0 }, data: { kind: 'prompt', body: '增加暖色光线' } };
  const analyzedText = { id: 'prompt-analysis', position: { x: 0, y: 0 }, data: {
    kind: 'prompt', title: '文本1', body: '视觉分析请求', analysis: '保留耳机的软垫和银灰色外壳。',
  } };
  const config = getImageNodeConfig(output, [...built.nodes, prompt, analyzedText], [...built.edges,
    { source: prompt.id, target: output.id }, { source: analyzedText.id, target: output.id }]);
  assert.ok(config.prompt.includes('增加暖色光线'));
  assert.ok(config.prompt.includes('保留耳机的软垫和银灰色外壳。'));
  assert.ok(!config.prompt.includes('视觉分析请求'));
  assert.ok(config.prompt.includes(plan.prompt));
});

test('three-image plans use one request then split into independent grouped result nodes with copied inputs', async (t) => {
  const threePlan = { ...plan, count: 3, aspectRatio: '9:16' };
  const built = buildAgentImageWorkflow(threePlan, images(), [], [], 1);
  assert.equal(built.nodes.filter((node) => node.data.kind === 'image').length, 1);
  assert.equal(built.nodes.at(-1).data.imageConfig.count, 3);
  assert.equal(built.nodes.at(-1).data.imageConfig.aspectRatio, '9:16');
  const flow = fakeFlow(built);
  const returned = [media('result1'), media('result2'), media('result3')];
  let calls = 0;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: plan.model }] });
    assert.equal(url, '/api/image/generate');
    calls++;
    assert.equal(options.body.get('count'), '3');
    assert.equal(options.body.get('aspectRatio'), '9:16');
    assert.equal(options.body.get('size'), '2K');
    assert.deepEqual(JSON.parse(options.body.get('referenceNames')), ['image1', 'image2']);
    return Response.json({ image: returned[0], images: returned });
  });
  await runImageNodeGeneration(built.task.imageNodeId, flow);
  assert.equal(calls, 1);
  const outputs = flow.getNodes().filter((node) => node.data.kind === 'image');
  assert.equal(outputs.length, 3);
  assert.deepEqual(outputs.map((node) => node.data.media.name), returned.map((image) => image.name));
  assert.ok(outputs.every((node) => node.data.generatedImages === undefined));
  assert.ok(outputs.every((node) => node.data.group?.id === outputs[0].data.group?.id));
  assert.ok(outputs.every((node) => node.data.imageConfig.count === 3 && node.data.imageConfig.size === '2K'));
  assert.notEqual(outputs[0].data.imageConfig, outputs[1].data.imageConfig);
  assert.equal(flow.getEdges().length, 0);
  assert.ok(outputs.every((node) => node.data.referenceAssets.length === 2));
  assert.notEqual(outputs[0].data.referenceAssets[0].id, outputs[1].data.referenceAssets[0].id);
  const catalogue = collectAgentImages(flow.getNodes(), [], []);
  assert.equal(catalogue.length, 5, 'selected image is not duplicated in the catalogue');
  assert.equal(new Set(outputs.map((node) => node.data.referenceName)).size, 3);
});

test('partial image responses report only the generated node IDs and actual points, leaving the missing node for a later retry', async (t) => {
  const { count: _count, ...legacy } = plan;
  assert.equal(parseImagePlan(legacy, context(), [plan.model]).count, 1);
  const built = buildAgentImageWorkflow({ ...plan, count: 3 }, images(), [], [], 1);
  const flow = fakeFlow(built);
  let calls = 0;
  t.mock.method(global, 'fetch', async (url) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: plan.model }] });
    calls++;
    return Response.json({ images: [media('partial1'), media('partial2')], pointsSpent: 40 });
  });
  let receipt;
  await runImageNodeGeneration(built.task.imageNodeId, flow, { onResult: (result) => { receipt = result; } });
  assert.equal(calls, 1);
  const outputs = flow.getNodes().filter((node) => node.data.kind === 'image');
  assert.equal(outputs.length, 3);
  assert.deepEqual(outputs.map((node) => node.data.media?.name), ['partial1.png', 'partial2.png', undefined]);
  assert.equal(outputs[2].data.imageGenerationStatus, 'failed');
  assert.equal(outputs[2].data.imageConfig.count, 1);
  assert.equal(outputs[2].data.generationId, undefined);
  assert.deepEqual(receipt.outputs.map(({ nodeId }) => nodeId), [outputs[0].id, outputs[1].id]);
  assert.equal(receipt.pointsSpent, 40);
  assert.equal(flow.getEdges().length, 0);
  assert.deepEqual(outputs[2].data.referenceAssets.map(({ referenceName }) => referenceName), plan.referenceNames);
  assert.ok(outputs.every((node) => node.data.group?.id === outputs[0].data.group?.id));
  assert.equal(getAgentTaskStatus(built.task, flow.getNodes(), flow.getEdges()), 'succeeded');
  for (const count of [0, 11, 1.5, '3', NaN]) {
    const invalid = fakeFlow(buildAgentImageWorkflow({ ...plan, count }, images(), [], [], 1));
    await assert.rejects(runImageNodeGeneration(invalid.getNodes().at(-1).id, invalid), /生成张数/);
  }
  assert.equal(calls, 1);
});

test('revising a completed image changes only that node and keeps its output until replacement', () => {
  const built = buildAgentImageWorkflow(plan, images(), [], [], 1);
  const original = built.nodes.find((node) => node.id === built.task.imageNodeId);
  original.data.media = media('old-output');
  original.data.imageGenerationStatus = 'succeeded';
  const neighbor = { ...original, id: 'another-node' };
  const nodes = [...built.nodes, neighbor];
  const revised = buildAgentImageRevision({ ...plan, prompt: plan.prompt + ' 背景加一台笔记本电脑。' },
    original, images(), nodes, built.edges, 2);
  assert.equal(revised.task.imageNodeId, original.id);
  assert.equal(revised.target.data.media, original.data.media);
  assert.equal(revised.target.data.imageConfig.count, 1);
  assert.match(revised.target.data.imageConfig.prompt, /笔记本电脑/);
  assert.equal(revised.nodes.find((node) => node.id === neighbor.id), neighbor);
  assert.equal(revised.nodes.length, nodes.length);
  assert.equal(getAgentTaskStatus(revised.task, revised.nodes, built.edges), 'ready');
});

test('a saved one-of-two result can add and fill a second node without replacing the first image', async (t) => {
  const built = buildAgentImageWorkflow({ ...plan, count: 2 }, images(), [], [], 1);
  const flow = fakeFlow(built);
  const id = built.task.imageNodeId;
  const first = media('saved-first');
  flow.updateNodeData(id, { media: first, generatedImages: [first], generationId: 'saved-generation', generatedAt: 100, imageGenerationStatus: 'succeeded' });
  let submitted = 0;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: plan.model }] });
    assert.equal(url, '/api/image/generate');
    assert.equal(options.body.get('count'), '1');
    assert.deepEqual(JSON.parse(options.body.get('referenceNames')), ['image1', 'image2']);
    submitted++;
    return Response.json({ images: [media('saved-second')] });
  });

  prepareMissingImageNodes(id, flow);
  prepareMissingImageNodes(id, flow);
  const nodes = flow.getNodes().filter((node) => node.data.kind === 'image');
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].data.generationId, 'saved-generation');
  assert.equal(nodes[0].data.generatedAt, 100);
  assert.equal(nodes[1].data.media, undefined);
  assert.equal(submitted, 0);
  await runImageNodeGeneration(nodes[1].id, flow);
  const results = flow.getNodes().filter((node) => node.data.kind === 'image');
  assert.equal(submitted, 1);
  assert.deepEqual(results.map((node) => node.data.media.name), ['saved-first.png', 'saved-second.png']);
  assert.equal(results[0].data.group.id, results[1].data.group.id);
});
