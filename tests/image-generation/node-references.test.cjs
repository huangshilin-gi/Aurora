const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
process.env.NEXT_PUBLIC_VIDEO_GENERATION_ENABLED = 'true';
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
const feature = (name) => load(path.join(root, 'src/features', `${name}.ts`));
const { prepareReferenceUploads, uploadReferenceFiles } = feature('node-references/uploads');
const { getImageReferencePreviewCandidates, getImageReferences, runImageNodeGeneration, imageWorkflowSignature } = feature('image-generation/workflow');
const { runVideoNodeGeneration, videoWorkflowSignature } = feature('video-generation/workflow');
const { getVideoReferences } = feature('video-generation/references');
const { duplicateWorkflowSelection, isCanvasAssetDraggable, canvasAssetDragType } = load(path.join(root, 'src/lib/workflow-operations.ts'));
const { clearCanvasAssetDrag, readCanvasAssetDrag, registerCanvasAssetDrag } = load(path.join(root, 'src/lib/canvas-asset-drag.ts'));
const { getConnectedWorkflowNodeIds, syncWorkflowReferenceAssets } = load(path.join(root, 'src/lib/workflow-reference-assets.ts'));
const { getNextTextNodeTitle, renameWorkflowNode, replaceReferenceName } = load(path.join(root, 'src/lib/workflow-node-names.ts'));
const { createStoryboardFrameName, referenceNamePattern } = feature('image-generation/references');
const { getPresetReferencePrompt, multiAngleGridPresetId, multiAngleGridPresetLabel, characterThreeViewPresetId,
  characterThreeViewPresetLabel, productThreeViewPresetId, productThreeViewPresetLabel, updatePromptForImagePreset, withImagePresetTag } = feature('image-generation/presets');
const asset = (name, kind = 'image') => ({ id: `ref-${name}`, referenceName: name,
  media: { name: `${name}.${kind === 'image' ? 'png' : 'mp4'}`, kind, mimeType: `${kind}/${kind === 'image' ? 'png' : 'mp4'}`,
    url: `https://fixture.invalid/${name}`, storageUrl: `https://fixture.invalid/${name}`, ...(kind === 'video' ? { durationSeconds: 8 } : {}) } });
const node = (kind, refs = [asset('cat')]) => ({ id: kind, type: kind, position: { x: 0, y: 0 },
  data: { kind, title: kind, body: '保持主体外观，镜头缓慢前移', accent: '', referenceAssets: refs,
    imageConfig: { prompt: '保持主体外观', model: 'gpt-image-2', size: '2K', aspectRatio: '16:9', count: 1 },
    videoConfig: { provider: 'xcmapi', model: 'minimax-h3', resolution: '768p', aspectRatio: '16:9', duration: 8 } } });
function flowFor(nodes, edges = []) {
  return { getNodes: () => nodes, getEdges: () => edges,
    updateNodeData: (id, data) => { nodes = nodes.map((entry) => entry.id === id ? { ...entry, data: { ...entry.data, ...data } } : entry); } };
}

test('asset reference filtering follows both ends of a workflow and stops at disconnected or missing nodes', () => {
  const nodes = [
    { id: 'source', data: {} },
    { id: 'middle', data: {} },
    { id: 'output', data: {} },
    { id: 'sibling', data: { drawSourceNodeId: 'source' } },
    { id: 'isolated', data: { storyboardSourceNodeId: 'missing' } },
  ];
  const edges = [
    { source: 'source', target: 'middle' },
    { source: 'middle', target: 'output', data: { imageReferences: [] } },
    { source: 'output', target: 'source' },
    { source: 'middle', target: 'missing' },
  ];
  assert.deepEqual(getConnectedWorkflowNodeIds(nodes, edges, 'middle'), new Set(['source', 'middle', 'output', 'sibling']));
  assert.deepEqual(getConnectedWorkflowNodeIds(nodes, edges, 'isolated'), new Set(['isolated']));
  assert.deepEqual(getConnectedWorkflowNodeIds(nodes, edges, 'missing'), new Set());
});

test('storyboard names use the custom material alias and one-based row-column coordinates', () => {
  const source = { kind: 'material', title: '旧节点名', referenceName: '主角定稿' };
  const names = Array.from({ length: 3 }, (_, row) =>
    Array.from({ length: 3 }, (_, column) => createStoryboardFrameName(source, row + 1, column + 1))).flat();
  assert.deepEqual(names, [
    '主角定稿_1-1', '主角定稿_1-2', '主角定稿_1-3',
    '主角定稿_2-1', '主角定稿_2-2', '主角定稿_2-3',
    '主角定稿_3-1', '主角定稿_3-2', '主角定稿_3-3',
  ]);
  for (const kind of ['image', 'draw', 'panorama']) {
    assert.equal(createStoryboardFrameName({ kind, title: '新场景', referenceName: '旧引用' }, 2, 1), '新场景_2-1');
  }
});

test('storyboard aliases preserve coordinates within the reference limit and handle custom title punctuation', () => {
  for (const title of ['主'.repeat(32), '𠮷'.repeat(32)]) {
    const name = createStoryboardFrameName({ kind: 'image', title }, 6, 6);
    assert.ok(referenceNamePattern.test(name));
    assert.equal(Array.from(name).length, 32);
    assert.ok(name.endsWith('_6-6'));
    assert.notEqual(name, createStoryboardFrameName({ kind: 'image', title }, 6, 5));
  }
  assert.equal(createStoryboardFrameName({ kind: 'draw', title: '  场景 A · 夜景  ' }, 1, 2), '场景-A-夜景_1-2');
  assert.equal(createStoryboardFrameName({ kind: 'draw', title: '🎬' }, 1, 2), 'image_1-2');
});

test('storyboard source selection supports connected images and a directly uploaded original', () => {
  const { directStoryboardSourceValue, getSelectedStoryboardSource, getStoryboardSourceNodes, getStoryboardSourceOptions } =
    load(path.join(root, 'src/features/storyboard/source.ts'));
  const connectedImage = { id: 'image-node', data: { kind: 'image', title: '生成图', media: asset('generated').media } };
  const connectedVideo = { id: 'video-node', data: { kind: 'video', title: '视频', media: asset('movie', 'video').media } };
  const edges = [
    { id: 'image-edge', source: 'image-node', target: 'storyboard-node' },
    { id: 'video-edge', source: 'video-node', target: 'storyboard-node' },
  ];
  const sourceNodes = getStoryboardSourceNodes([connectedImage, connectedVideo], edges, 'storyboard-node');
  assert.deepEqual(sourceNodes.map(({ id }) => id), ['image-node']);

  const uploadedMedia = { name: 'MacBook.png', mimeType: 'image/png', url: 'https://fixture.invalid/uploaded', kind: 'image' };
  const data = { kind: 'storyboard', media: uploadedMedia, storyboardSourceNodeId: 'image-node', storyboardSourceIsDirect: false };
  const options = getStoryboardSourceOptions(data, sourceNodes);
  assert.deepEqual(options.map(({ value }) => value), ['image-node', directStoryboardSourceValue]);
  assert.equal(getSelectedStoryboardSource(data, options).value, 'image-node');
  assert.equal(getSelectedStoryboardSource({ ...data, storyboardSourceNodeId: undefined, storyboardSourceIsDirect: true }, options).media.name, 'MacBook.png');
  assert.equal(getSelectedStoryboardSource({ kind: 'storyboard' }, getStoryboardSourceOptions({ kind: 'storyboard' }, []) ), undefined);
});

test('connecting a storyboard exposes all cropped frames as image references', () => {
  const frames = Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3) + 1;
    const column = (index % 3) + 1;
    const referenceName = `原图_${row}-${column}`;
    return {
      id: `storyboard-frame-${row}-${column}`,
      referenceName,
      media: { name: `${referenceName}.png`, kind: 'image', mimeType: 'image/png',
        url: `https://fixture.invalid/${referenceName}`, storageUrl: `https://fixture.invalid/${referenceName}` },
      row,
      column,
      width: 640,
      height: 360,
    };
  });
  const storyboard = { ...node('storyboard', []), id: 'storyboard-source', data: {
    ...node('storyboard', []).data,
    media: { name: 'original.png', kind: 'image', mimeType: 'image/png',
      url: 'https://fixture.invalid/original', storageUrl: 'https://fixture.invalid/original' },
    storyboardFrames: frames,
  } };
  const image = { ...node('image', []), id: 'image-target' };
  const edges = [{ id: 'storyboard-image', source: storyboard.id, target: image.id }];
  const nodes = syncWorkflowReferenceAssets([storyboard, image], edges);
  const references = getImageReferences(image.id, nodes, edges);

  assert.equal(references.length, 9);
  assert.deepEqual(references.map(({ referenceName }) => referenceName), frames.map(({ referenceName }) => referenceName));
  assert.ok(references.every(({ canReference }) => canReference));
  assert.ok(references.every(({ fileName }) => fileName.endsWith('.png')));

  const previews = getImageReferencePreviewCandidates(references, nodes);
  assert.equal(previews.length, 1);
  assert.equal(previews[0].url, '/api/storage/read?url=https%3A%2F%2Ffixture.invalid%2Foriginal');
  assert.deepEqual(previews[0].storyboardGridPreview, { title: 'storyboard', rows: 3, columns: 3, frameCount: 9 });
});

test('the multi-angle preset keeps user descriptions and selected asset mentions', () => {
  const prompt = '多机位九宫格 这段创作文字需要保留 @主角 @场景';
  assert.equal(withImagePresetTag(prompt, multiAngleGridPresetId), '多机位九宫格 这段创作文字需要保留 @主角 @场景');
  assert.equal(getPresetReferencePrompt(prompt, multiAngleGridPresetId), '这段创作文字需要保留 @主角 @场景');
  assert.equal(updatePromptForImagePreset('普通文字 @主角', undefined, multiAngleGridPresetId), '多机位九宫格 普通文字 @主角');
  assert.equal(updatePromptForImagePreset(prompt, multiAngleGridPresetId, undefined), '这段创作文字需要保留 @主角 @场景');
  assert.equal(withImagePresetTag('普通描述 @主角', undefined), '普通描述 @主角');
  assert.equal(withImagePresetTag('角色保持原样 @人物', characterThreeViewPresetId), `${characterThreeViewPresetLabel} 角色保持原样 @人物`);
  assert.equal(withImagePresetTag('产品保持原样 @产品', productThreeViewPresetId), `${productThreeViewPresetLabel} 产品保持原样 @产品`);
  assert.equal(updatePromptForImagePreset(`${characterThreeViewPresetLabel} 角色说明 @人物`, characterThreeViewPresetId, productThreeViewPresetId),
    `${productThreeViewPresetLabel} 角色说明 @人物`);
});

test('all node kinds accept custom titles without changing their outputs or reference aliases', () => {
  for (const kind of ['prompt', 'llm', 'image', 'draw', 'panorama', 'storyboard', 'motion', 'video', 'agent']) {
    const original = node(kind);
    original.data.referenceName = 'existing';
    original.data.media = asset('output').media;
    const before = structuredClone(original);
    const nodes = renameWorkflowNode([original], [], kind, '  我的创作 · 第一版  ');
    assert.equal(nodes[0].data.title, '我的创作 · 第一版');
    assert.equal(nodes[0].data.referenceName, 'existing');
    assert.deepEqual(nodes[0].data.media, before.data.media);
    assert.deepEqual(original, before);
    assert.equal(renameWorkflowNode(nodes, [], kind, nodes[0].data.title), nodes);
    assert.throws(() => renameWorkflowNode(nodes, [], kind, '   '), /不能为空/);
  }
});

test('new text nodes receive the next numbered title without colliding with existing text nodes', () => {
  const textNode = (id, title) => ({ id, type: 'prompt', position: { x: 0, y: 0 },
    data: { kind: 'prompt', title, body: '', accent: '' } });
  assert.equal(getNextTextNodeTitle([]), '文本1');
  assert.equal(getNextTextNodeTitle([textNode('legacy', '文本')]), '文本2');
  assert.equal(getNextTextNodeTitle([
    textNode('first', '文本1'), textNode('third', '文本3'),
    { ...textNode('image', '文本20'), data: { kind: 'image', title: '文本20', body: '', accent: '' } },
  ]), '文本4');
});

test('duplicated text nodes receive fresh sequential titles', () => {
  const textNode = (id, title) => ({ id, type: 'prompt', position: { x: 0, y: 0 },
    data: { kind: 'prompt', title, body: id, accent: '' } });
  const nodes = [textNode('first', '文本1'), textNode('third', '文本3')];
  const copies = duplicateWorkflowSelection(nodes, [], ['first', 'third']).nodes;

  assert.deepEqual(copies.map(({ data }) => data.title), ['文本4', '文本5']);
  assert.deepEqual(nodes.map(({ data }) => data.title), ['文本1', '文本3']);
});

test('material renaming updates exact downstream mentions through prompt nodes without mutating the original graph', () => {
  const source = { ...node('material', []), data: { ...node('material', []).data, title: '素材 · @image1', referenceName: 'image1', media: asset('original').media } };
  const prompt = node('prompt', []);
  prompt.data.body = '@image1 和 @IMAGE1，保留 @image10 和 @image1_more';
  const image = node('image', []);
  image.data.imageConfig.prompt = '@image1 特写';
  image.data.linkedPromptSnapshot = '@image1 提示';
  const video = node('video', []);
  video.data.body = '@image1 视频';
  const unrelated = { ...node('image', []), id: 'unrelated', data: { ...node('image', []).data, body: '@image1 不相连' } };
  const original = [source, prompt, image, video, unrelated];
  const before = structuredClone(original);
  const edges = [{ source: 'material', target: 'prompt' }, { source: 'prompt', target: 'image' }, { source: 'image', target: 'video' }, { source: 'video', target: 'prompt' }];
  const next = renameWorkflowNode(original, edges, 'material', ' @灰猫 ');
  assert.equal(next[0].data.referenceName, '灰猫');
  assert.equal(next[0].data.title, '灰猫');
  assert.deepEqual(next[0].data.media, source.data.media);
  assert.equal(next[1].data.body, '@灰猫 和 @灰猫，保留 @image10 和 @image1_more');
  assert.equal(next[2].data.imageConfig.prompt, '@灰猫 特写');
  assert.equal(next[2].data.linkedPromptSnapshot, '@灰猫 提示');
  assert.equal(next[3].data.body, '@灰猫 视频');
  assert.equal(next[4], unrelated);
  assert.deepEqual(original, before);
  assert.equal(replaceReferenceName('@image1suffix @image1', 'image1', '灰猫'), '@image1suffix @灰猫');
});

test('material names reject invalid syntax and collisions with nodes, direct references and storyboard frames', () => {
  const source = { ...node('material', []), data: { ...node('material', []).data, referenceName: 'image1' } };
  const other = { ...node('video', [asset('direct')]), data: { ...node('video', [asset('direct')]).data, referenceName: 'other', storyboardFrames: [{ referenceName: 'frame' }] } };
  for (const invalid of ['', 'name with spaces', 'a'.repeat(33), '含@字符', 'OTHER', 'Direct', 'FRAME']) {
    assert.throws(() => renameWorkflowNode([source, other], [], source.id, invalid));
    assert.equal(source.data.referenceName, 'image1');
  }
  assert.equal(renameWorkflowNode([source, other], [], source.id, '新的名称_2-版')[0].data.referenceName, '新的名称_2-版');
});

test('layer reference renaming preserves the node title and edits while updating downstream mentions', () => {
  const source = node('draw', []);
  source.data.title = '图层编辑';
  source.data.referenceName = '标注图';
  source.data.media = asset('edited').media;
  source.data.drawCrop = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
  source.data.drawMarks = [{ tool: 'text', text: '注释', points: [{ x: 0.2, y: 0.3 }] }];
  const target = node('image', []);
  target.data.imageConfig.prompt = '@标注图 的特写，保留 @标注图2';
  const before = structuredClone(source);
  const next = renameWorkflowNode([source, target], [{ source: 'draw', target: 'image' }], 'draw', '@猫咪标注', 'referenceName');
  assert.deepEqual(next[0].data, { ...before.data, referenceName: '猫咪标注' });
  assert.equal(next[1].data.imageConfig.prompt, '@猫咪标注 的特写，保留 @标注图2');
  assert.deepEqual(source, before);
  assert.throws(() => renameWorkflowNode([source, node('image', [asset('已占用')])], [], 'draw', '已占用', 'referenceName'), /已被使用/);
  assert.throws(() => renameWorkflowNode([source], [], 'draw', 'invalid name', 'referenceName'), /1–32/);
});

test('node uploads validate files before upload, reserve unique aliases and do not create canvas nodes', async (t) => {
  const files = [new File(['png'], 'cat.png', { type: 'image/png' }), new File(['png'], 'cat.png', { type: 'image/png' })];
  const nodes = [node('image')];
  const pending = prepareReferenceUploads(files, 'image', nodes, 16, 1);
  assert.deepEqual(pending.map((entry) => entry.referenceName), ['cat-2', 'cat-3']);
  assert.equal(nodes.length, 1);
  assert.throws(() => prepareReferenceUploads([new File(['video'], 'dance.mp4', { type: 'video/mp4' })], 'image', nodes, 16, 1), /格式/);
  assert.throws(() => prepareReferenceUploads(files, 'image', nodes, 2, 1), /最多添加/);
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, '/api/storage/upload');
    assert.equal(options.body.getAll('files').length, 2);
    return Response.json({ assets: files.map((file, index) => ({ name: file.name, mimeType: file.type, kind: 'image', url: `https://fixture.invalid/${index}.png` })) });
  });
  const uploaded = await uploadReferenceFiles(files, new AbortController().signal);
  assert.ok(uploaded.every((media) => media.storageUrl === media.url));
});

test('multi-angle image generation sends user description and selected mentions plus the preset ID', async (t) => {
  const target = node('image');
  target.data.imagePresetId = multiAngleGridPresetId;
  target.data.imageConfig.prompt = `${multiAngleGridPresetLabel} 这是一只猫咪，@cat 是正面`;
  target.data.imageConfig.aspectRatio = '9:16';
  const flow = flowFor([target]);
  let submitted;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: 'gpt-image-2' }] });
    submitted = options.body;
    return Response.json({ images: [{ name: 'grid.png', mimeType: 'image/png', url: 'https://fixture.invalid/grid.png' }] });
  });
  await runImageNodeGeneration('image', flow, { config: target.data.imageConfig });
  assert.equal(submitted.get('prompt'), '这是一只猫咪，@cat 是正面');
  assert.equal(submitted.get('imagePresetId'), 'multi-angle-grid');
  assert.equal(submitted.get('aspectRatio'), '16:9');
  assert.deepEqual(JSON.parse(submitted.get('referenceNames')), ['cat']);
  assert.equal(flow.getNodes()[0].data.imageConfig.prompt, '多机位九宫格 这是一只猫咪，@cat 是正面');
  assert.equal(flow.getNodes()[0].data.imageConfig.aspectRatio, '16:9');
});

for (const [presetId, label, expectedRatio] of [
  [characterThreeViewPresetId, characterThreeViewPresetLabel, '16:9'],
  [productThreeViewPresetId, productThreeViewPresetLabel, '16:9'],
  ['continuous-storyboard', '连续分镜图', '9:16'],
]) {
  test(`${label} generation keeps the description and requires a selected reference`, async (t) => {
    const target = node('image');
    target.data.imagePresetId = presetId;
    target.data.imageConfig.prompt = `${label} 保持设定不变，@cat`;
    target.data.imageConfig.aspectRatio = '9:16';
    target.data.imageConfig.count = 3;
    const flow = flowFor([target]);
    let submitted;
    t.mock.method(global, 'fetch', async (url, options) => {
      if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: 'gpt-image-2' }] });
      submitted = options.body;
      return Response.json({ images: [{ name: 'sheet.png', mimeType: 'image/png', url: 'https://fixture.invalid/sheet.png' }] });
    });
    await runImageNodeGeneration('image', flow, { config: target.data.imageConfig });
    assert.equal(submitted.get('prompt'), '保持设定不变，@cat');
    assert.equal(submitted.get('imagePresetId'), presetId);
    assert.equal(submitted.get('aspectRatio'), expectedRatio);
    assert.equal(submitted.get('count'), '3');
    assert.equal(flow.getNodes()[0].data.imageConfig.aspectRatio, expectedRatio);
    assert.deepEqual(JSON.parse(submitted.get('referenceNames')), ['cat']);
  });
}

for (const kind of ['image', 'video']) {
  test(`${kind} generation submits direct uploads without edges or explicit mentions and preserves the editable prompt`, async (t) => {
    const target = node(kind, [asset('cat'), ...(kind === 'video' ? [asset('motion', 'video')] : [])]);
    const flow = flowFor([target]);
    let submitted;
    t.mock.method(global, 'fetch', async (url, options) => {
      if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: 'gpt-image-2' }] });
      if (url === '/api/video/config') return Response.json({ supported: true, apiKeyConfigured: true, baseUrlConfigured: true, modelConfigured: true, provider: 'xcmapi', model: 'minimax-h3' });
      submitted = options.body;
      return kind === 'image' ? Response.json({ images: [{ name: 'out.png', mimeType: 'image/png', url: 'https://fixture.invalid/out.png' }] })
        : Response.json({ task: { id: 'task', status: 'succeeded', videoUrl: 'https://fixture.invalid/out.mp4' } });
    });
    if (kind === 'image') await runImageNodeGeneration(kind, flow);
    else await runVideoNodeGeneration(kind, flow);
    assert.match(submitted.get('prompt'), /参考素材：@cat/);
    if (kind === 'image') {
      assert.deepEqual(JSON.parse(submitted.get('referenceNames')), ['cat']);
      assert.deepEqual(JSON.parse(submitted.get('referenceUrls')), ['https://fixture.invalid/cat']);
      assert.equal(flow.getNodes()[0].data.imageConfig.prompt, target.data.imageConfig.prompt);
    } else {
      const manifest = JSON.parse(submitted.get('referenceManifest'));
      assert.deepEqual(manifest.map((ref) => ref.referenceName), ['cat', 'motion']);
      assert.equal(manifest[1].durationSeconds, 8);
      assert.equal(flow.getNodes()[0].data.body, target.data.body);
    }
    assert.equal(flow.getNodes()[0].data.referenceAssets.length, target.data.referenceAssets.length);
    assert.equal(flow.getNodes().length, 1);
  });
}

test('direct and connected image references mix in mention order without submitting a direct upload twice', async (t) => {
  const target = node('image');
  target.data.imageConfig.prompt = '@scene 中放入 @cat';
  const source = { ...node('material', []), data: { kind: 'material', title: 'scene', body: '', accent: '', referenceName: 'scene', media: asset('scene').media } };
  const flow = flowFor([source, target], [{ id: 'edge', source: 'material', target: 'image' }]);
  assert.equal(getImageReferences('image', flow.getNodes(), flow.getEdges()).length, 2);
  let form;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/image/config') return Response.json({ supported: true, apiKeyConfigured: true, models: [{ value: 'gpt-image-2' }] });
    form = options.body;
    return Response.json({ images: [{ name: 'out.png', mimeType: 'image/png', url: 'https://fixture.invalid/out.png' }] });
  });
  await runImageNodeGeneration('image', flow);
  assert.equal(form.get('prompt'), '@scene 中放入 @cat');
  assert.deepEqual(JSON.parse(form.get('referenceNames')), ['scene', 'cat']);
});

test('incomplete uploads prevent generation requests and source changes invalidate confirmation', async (t) => {
  const request = t.mock.method(global, 'fetch', async () => { throw new Error('must not request'); });
  for (const kind of ['image', 'video']) {
    const target = node(kind);
    const signature = kind === 'image' ? imageWorkflowSignature : videoWorkflowSignature;
    const before = signature(kind, [target], []);
    target.data.referenceAssets[0].media.storageUrl = 'https://fixture.invalid/replaced';
    assert.notEqual(signature(kind, [target], []), before);
    for (const status of ['uploading', 'failed']) {
      target.data.referenceAssets[0].media.uploadStatus = status;
      const runner = kind === 'image' ? runImageNodeGeneration : runVideoNodeGeneration;
      await assert.rejects(runner(kind, flowFor([target])), /上传/);
    }
  }
  assert.equal(request.mock.callCount(), 0);
});

test('node duplication copies uploads with fresh IDs and rewrites local references without changing the original', () => {
  const original = node('image');
  original.data.imageConfig.prompt = '保留 @cat 的外观';
  const copied = duplicateWorkflowSelection([original], [], ['image']).nodes[0];
  assert.notEqual(copied.data.referenceAssets[0].id, original.data.referenceAssets[0].id);
  assert.equal(copied.data.imageConfig.prompt, '保留 @cat-2 的外观');
  assert.equal(original.data.imageConfig.prompt, '保留 @cat 的外观');
});

test('asset drops place copied image, video, and text nodes at the pointer and retain their prompt settings', () => {
  const dropPosition = { x: 640, y: 480 };
  const text = { ...node('prompt', []), width: 400, height: 200 };
  text.data.body = '文本节点的完整提示词';
  text.data.analysis = '保留文本分析结果';
  text.data.attachments = [asset('参考图').media];

  const image = { ...node('image'), width: 400, height: 200 };
  image.data.body = '图片节点正文';
  image.data.imagePresetId = 'multi-angle-grid';
  image.data.imageConfig = { ...image.data.imageConfig, prompt: '保留面板里的图片提示词', size: '4K', count: 2 };

  const video = { ...node('video'), width: 400, height: 200 };
  video.data.body = '保留面板里的视频提示词';
  video.data.linkedPromptSnapshot = '保留关联提示词快照';
  video.data.videoConfig = { ...video.data.videoConfig, model: 'minimax-hailuo-02', duration: 10 };

  for (const original of [text, image, video]) {
    assert.equal(isCanvasAssetDraggable(original), true);
    const copied = duplicateWorkflowSelection([original], [], [original.id], dropPosition).nodes[0];
    assert.notEqual(copied.id, original.id);
    assert.equal(copied.position.x + 200, dropPosition.x);
    assert.equal(copied.position.y + 100, dropPosition.y);
    assert.equal(copied.data.kind, original.data.kind);
    assert.equal(copied.data.configOpen, false);
    assert.notEqual(copied.data, original.data);
  }

  const copiedText = duplicateWorkflowSelection([text], [], [text.id], dropPosition).nodes[0];
  assert.equal(copiedText.data.body, '文本节点的完整提示词');
  assert.equal(copiedText.data.analysis, '保留文本分析结果');
  assert.deepEqual(copiedText.data.attachments, text.data.attachments);

  const copiedImage = duplicateWorkflowSelection([image], [], [image.id], dropPosition).nodes[0];
  assert.equal(copiedImage.data.imageConfig.prompt, '保留面板里的图片提示词');
  assert.equal(copiedImage.data.imageConfig.size, '4K');
  assert.equal(copiedImage.data.imageConfig.count, 2);
  assert.equal(copiedImage.data.imagePresetId, 'multi-angle-grid');

  const copiedVideo = duplicateWorkflowSelection([video], [], [video.id], dropPosition).nodes[0];
  assert.equal(copiedVideo.data.body, '保留面板里的视频提示词');
  assert.equal(copiedVideo.data.linkedPromptSnapshot, '保留关联提示词快照');
  assert.equal(copiedVideo.data.videoConfig.model, 'minimax-hailuo-02');
  assert.equal(copiedVideo.data.videoConfig.duration, 10);
});

test('canvas asset drag payloads are removed after a read and can be cleared when dragging is cancelled', () => {
  const transferData = new Map();
  const transfer = {
    getData: (type) => transferData.get(type) ?? '',
    setData: (type, value) => transferData.set(type, value),
  };
  const original = node('image');
  const token = registerCanvasAssetDrag(original);
  transfer.setData(canvasAssetDragType, token);

  assert.deepEqual(readCanvasAssetDrag(transfer), original);
  assert.equal(readCanvasAssetDrag(transfer), undefined);

  const cancelledToken = registerCanvasAssetDrag(original);
  clearCanvasAssetDrag(cancelledToken);
  transfer.setData(canvasAssetDragType, cancelledToken);
  assert.equal(readCanvasAssetDrag(transfer), undefined);
});

test('connected material URLs are stored on the downstream node and removed when the edge is disconnected', () => {
  const material = {
    ...node('material', []),
    id: 'source-material',
    position: { x: 40, y: 80 },
    data: { ...node('material', []).data, body: '', referenceName: 'hero', media: asset('hero').media },
  };
  const prompt = { ...node('prompt', []), id: 'source-prompt', position: { x: 440, y: 80 } };
  prompt.data.body = '参考 @hero 的脸部特征';
  const image = { ...node('image'), id: 'source-image', position: { x: 840, y: 80 } };
  image.data.referenceAssets = [asset('manual')];
  image.data.imageConfig.prompt = '生成 @hero 的三视图';
  const video = { ...node('video', []), id: 'source-video', position: { x: 840, y: 400 } };
  video.data.body = '沿用 @hero';
  const unrelated = { ...node('material', []), id: 'unrelated-material', data: { ...node('material', []).data, media: asset('unrelated').media } };
  const sourceNodes = [material, prompt, image, video, unrelated];
  const sourceEdges = [
    { id: 'material-prompt', source: material.id, target: prompt.id },
    { id: 'prompt-image', source: prompt.id, target: image.id },
    { id: 'prompt-video', source: prompt.id, target: video.id },
  ];
  const connectedNodes = syncWorkflowReferenceAssets(sourceNodes, sourceEdges);
  assert.equal(syncWorkflowReferenceAssets(connectedNodes, sourceEdges), connectedNodes);
  const connectedImage = connectedNodes.find(({ id }) => id === image.id);
  assert.equal(connectedImage.data.referenceAssets.length, 2);
  const linkedReference = connectedImage.data.referenceAssets.find((reference) => reference.sourceNodeId);
  assert.equal(linkedReference.sourceNodeId, material.id);
  assert.equal(linkedReference.referenceName, material.data.referenceName);
  assert.deepEqual(linkedReference.media, material.data.media);
  assert.equal(connectedImage.data.imageConfig.prompt, image.data.imageConfig.prompt);
  assert.equal(getImageReferences(image.id, connectedNodes, sourceEdges).filter(({ referenceName }) => referenceName === 'hero').length, 1);
  assert.equal(getVideoReferences(video.id, connectedNodes, sourceEdges).filter(({ referenceName }) => referenceName === 'hero').length, 1);

  const dropPosition = { x: 1200, y: 800 };
  const copies = duplicateWorkflowSelection(connectedNodes, [], [image.id], dropPosition);
  assert.equal(copies.nodes.length, 1);
  assert.equal(copies.edges.length, 0);
  const copiedImage = copies.nodes[0];
  assert.equal(copiedImage.position.x + 180, dropPosition.x);
  assert.equal(copiedImage.position.y + 123, dropPosition.y);
  const copiedLinkedReference = copiedImage.data.referenceAssets.find((reference) => reference.media.url === material.data.media.url);
  assert.deepEqual(copiedLinkedReference.media, material.data.media);
  assert.equal(copiedLinkedReference.sourceNodeId, undefined);
  assert.notEqual(copiedLinkedReference.referenceName, material.data.referenceName);
  assert.equal(copiedImage.data.imageConfig.prompt, `生成 @${copiedLinkedReference.referenceName} 的三视图`);

  const disconnectedNodes = syncWorkflowReferenceAssets(connectedNodes, sourceEdges.filter((edge) => edge.id !== 'prompt-image'));
  const disconnectedImage = disconnectedNodes.find(({ id }) => id === image.id);
  assert.deepEqual(disconnectedImage.data.referenceAssets.map(({ referenceName }) => referenceName), ['manual']);
  assert.equal(disconnectedImage.data.imageConfig.prompt, image.data.imageConfig.prompt);
});
