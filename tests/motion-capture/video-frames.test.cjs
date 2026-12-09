const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');

function load(file, overrides = {}) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => {
    if (overrides[name]) return overrides[name];
    return require(name);
  };
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  return module.exports;
}

test('captured video frames upload as connected image materials in canvas order', async () => {
  const uploadNames = [];
  const addedNodes = [];
  const addedEdges = [];
  let selectedIds = [];
  let historySaved = 0;
  const sourceMedia = { name: 'demo.mp4', mimeType: 'video/mp4', kind: 'video', url: 'video-url', storageUrl: 'video-url' };
  const source = {
    id: 'video-source', type: 'video', position: { x: 10, y: 20 }, measured: { width: 360, height: 240 },
    data: { kind: 'video', title: '演示视频', referenceName: 'demo', media: sourceMedia },
  };
  const workflow = load(path.join(root, 'src/features/video-frame-capture/workflow.ts'), {
    '@xyflow/react': { MarkerType: { ArrowClosed: 'arrowclosed' } },
    '@/components/canvas/node-palette': { createNodeData: () => ({ kind: 'material', title: '素材', body: '', accent: '#fff' }) },
    '@/features/image-generation/references': { createUniqueReferenceName: (name, existing) => {
      const base = name.replace(/\.png$/u, '').replace(/[^\p{L}\p{N}_-]+/gu, '-');
      return existing.includes(base) ? `${base}-2` : base;
    } },
    '@/components/canvas/nodes/material/material-import': { uploadMaterials: async (files) => {
      uploadNames.push(...files.map(({ name }) => name));
      return files.map((file, index) => ({ name: file.name, mimeType: 'image/png', kind: 'image', url: `image-${index}`, storageUrl: `image-${index}` }));
    } },
    '@/lib/workflow-groups': { createWorkflowGroup: () => null },
  });
  const flow = {
    getNode: (id) => id === source.id ? source : undefined,
    getNodes: () => [source],
    addNodes: (nodes) => addedNodes.push(...nodes),
    addEdges: (edges) => addedEdges.push(...edges),
    fitView: async () => true,
  };
  const frames = [
    { time: 2.4, blob: new Blob(['first']), width: 1920, height: 1080 },
    { time: 4.8, blob: new Blob(['second']), width: 1080, height: 1920 },
    { time: 7.2, blob: new Blob(['third']), width: 1080, height: 1080 },
    { time: 9.6, blob: new Blob(['fourth']), width: 1920, height: 1080 },
  ];
  await workflow.createVideoFrameMaterials('video-source', sourceMedia, frames, flow, new AbortController().signal, {
    beforeCreate: () => { historySaved += 1; },
    onCreated: (ids) => { selectedIds = ids; },
  });

  assert.equal(uploadNames.length, 4);
  assert.match(uploadNames[0], /demo_帧_00-02_1\.png$/u);
  assert.match(uploadNames[1], /demo_帧_00-04_2\.png$/u);
  assert.equal(addedNodes.length, 4);
  assert.deepEqual(addedNodes.map(({ data }) => data.media.kind), ['image', 'image', 'image', 'image']);
  assert.equal(addedNodes[0].position.x, source.position.x + 360 + 120);
  assert.ok(addedNodes[1].position.x > addedNodes[0].position.x);
  assert.ok(addedNodes[3].position.y > addedNodes[0].position.y);
  assert.deepEqual(addedEdges.map(({ source: edgeSource, target }) => ({ edgeSource, target })),
    addedNodes.map(({ id }) => ({ edgeSource: source.id, target: id })));
  assert.deepEqual(selectedIds, addedNodes.map(({ id }) => id));
  assert.equal(historySaved, 1);
});

test('changed video sources prevent frame nodes from being added after upload', async () => {
  let additions = 0;
  const media = { name: 'old.mp4', mimeType: 'video/mp4', kind: 'video', url: 'old-url' };
  const workflow = load(path.join(root, 'src/features/video-frame-capture/workflow.ts'), {
    '@xyflow/react': { MarkerType: { ArrowClosed: 'arrowclosed' } },
    '@/components/canvas/node-palette': { createNodeData: () => ({ kind: 'material', title: '素材', body: '', accent: '#fff' }) },
    '@/features/image-generation/references': { createUniqueReferenceName: (name) => name },
    '@/components/canvas/nodes/material/material-import': { uploadMaterials: async () => [{ name: 'frame.png', mimeType: 'image/png', kind: 'image', url: 'image-url' }] },
    '@/lib/workflow-groups': { createWorkflowGroup: () => null },
  });
  const flow = {
    getNode: () => ({ id: 'source', type: 'material', position: { x: 0, y: 0 }, data: { kind: 'material', title: 'New', media: { ...media, url: 'new-url' } } }),
    getNodes: () => [],
    addNodes: () => { additions += 1; },
    addEdges: () => { additions += 1; },
  };
  await assert.rejects(workflow.createVideoFrameMaterials('source', media,
    [{ time: 0, blob: new Blob(['frame']), width: 1, height: 1 }], flow, new AbortController().signal, {
      beforeCreate: () => {}, onCreated: () => {},
    }), /视频素材已变化/u);
  assert.equal(additions, 0);
});
