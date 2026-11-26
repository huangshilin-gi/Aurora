const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function load(file) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name.startsWith('@/') ? load(path.resolve(__dirname, '../../src', `${name.slice(2)}.ts`))
    : name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  return module.exports;
}
const { collectGenerationHistory, findHistoryNode, historyMedia, restoreHistoryNode } = load(path.resolve(__dirname, '../../src/features/generation-history/history.ts'));
const image = (name) => ({ kind: 'image', name, mimeType: 'image/png', url: `https://example.com/${name}.png`, storageUrl: `https://example.com/${name}.png` });
const video = { kind: 'video', name: 'result.mp4', mimeType: 'video/mp4', url: 'https://example.com/result.mp4' };
const node = (kind, data = {}) => ({ id: kind, type: kind, position: { x: 50, y: 70 }, data: { kind, title: kind, body: '', accent: '', ...data } });
const imageNode = () => node('image', { media: image('one'), generatedImages: [image('one'), image('two')],
  imageConfig: { prompt: 'original prompt', count: 2, model: 'gpt-image-2', aspectRatio: '9:16', size: '2K' },
  imageGenerationStatus: 'succeeded', generationId: 'batch-1', generatedAt: 12345 });

test('history records successful batches, generated video and depth output, excluding uploads and unfinished nodes', () => {
  const sources = [imageNode(), node('video', { media: video, videoGenerationStatus: 'succeeded', videoConfig: { model: 'minimax-h3' } }),
    node('motion', { media: video, motionCaptureStatus: 'succeeded', motionCaptureOutputMode: 'depth' }),
    node('material', { media: image('upload') }), node('draw', { media: image('drawing') }),
    node('image', { media: image('partial'), imageGenerationStatus: 'generating' }),
    node('video', { media: video, videoGenerationStatus: 'failed' }),
    node('image', { media: { ...image('uploading'), uploadStatus: 'uploading' } })];
  const entries = collectGenerationHistory([], sources);
  assert.equal(entries.length, 3);
  assert.equal(historyMedia(entries[0].node).length, 2);
  assert.equal(entries[0].createdAt, 12345);
  assert.equal(entries[0].model, 'gpt-image-2');
  assert.equal(entries[1].model, 'minimax-h3');
  assert.equal(entries[2].model, '深度动作捕捉');
});

test('history snapshots survive edits, regeneration, deletion and undo without duplicate entries', () => {
  const source = imageNode();
  const first = collectGenerationHistory([], [source]);
  source.data.imageConfig.prompt = 'changed prompt';
  source.position.x = 300;
  assert.equal(first[0].node.data.imageConfig.prompt, 'original prompt');
  assert.equal(first[0].node.position.x, 50);
  assert.equal(collectGenerationHistory(first, [source]), first);
  const regenerated = { ...source, data: { ...source.data, media: image('new'), generatedImages: [image('new')], generationId: 'batch-2', generatedAt: 54321 } };
  const second = collectGenerationHistory(first, [regenerated]);
  assert.equal(second.length, 2);
  assert.equal(findHistoryNode(first[0], [regenerated]), undefined);
  assert.equal(findHistoryNode(second[1], [regenerated]), regenerated);
  assert.equal(collectGenerationHistory(second, []), second);
  assert.equal(collectGenerationHistory(second, [source]), second);
  assert.equal(collectGenerationHistory(second, [restoreHistoryNode(first[0], [])]), second);
});

test('legacy results backfill once with an unknown date, including copies and panorama nodes absent from palette', () => {
  const source = node('panorama', { media: image('panorama') });
  const entries = collectGenerationHistory([], [source]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].createdAt, undefined);
  assert.equal(collectGenerationHistory(entries, [source, { ...source, id: 'copy' }]), entries);
  assert.equal(findHistoryNode(entries[0], [source]), source);
  const restored = restoreHistoryNode(entries[0], []);
  assert.equal(restored.data.kind, 'panorama');
  assert.equal(findHistoryNode(entries[0], [restored]), restored);
});

test('restoring a batch preserves parameters and chosen image while allocating a unique node and reference name', () => {
  const source = imageNode();
  source.data.referenceName = '生成图';
  source.data.referenceAssets = [{ id: 'ref', referenceName: '场景', media: image('scene') }];
  const entry = collectGenerationHistory([], [source])[0];
  const restored = restoreHistoryNode(entry, [source], 1);
  assert.notEqual(restored.id, source.id);
  assert.notEqual(restored.data.referenceName, '生成图');
  assert.equal(restored.selected, true);
  assert.equal(restored.data.configOpen, false);
  assert.deepEqual(restored.data.media, source.data.generatedImages[1]);
  assert.deepEqual(restored.data.generatedImages, source.data.generatedImages);
  assert.deepEqual(restored.data.imageConfig, source.data.imageConfig);
  assert.deepEqual(restored.data.referenceAssets, source.data.referenceAssets);
});

test('restored videos and depth nodes cannot resume task polling or retain missing upstream links', () => {
  for (const kind of ['video', 'motion']) {
    const source = node(kind, { media: video, videoGenerationStatus: 'succeeded', motionCaptureStatus: 'succeeded',
      videoTaskId: 'old-task', motionCaptureSourceNodeId: 'deleted-input', linkedPromptSnapshot: 'old input',
      motionCaptureProgress: 100, motionCaptureStage: '处理完成', videoGenerationStage: 'old stage' });
    const entry = collectGenerationHistory([], [source])[0];
    const restored = restoreHistoryNode(entry, []);
    assert.equal(restored.data.videoTaskId, undefined);
    assert.equal(restored.data.motionCaptureSourceNodeId, undefined);
    assert.equal(restored.data.linkedPromptSnapshot, undefined);
    assert.equal(restored.data.videoGenerationStage, undefined);
    assert.equal(restored.data.motionCaptureStage, undefined);
    assert.deepEqual(restored.data.media, video);
  }
});
