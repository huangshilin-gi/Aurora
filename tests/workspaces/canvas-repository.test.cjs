const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function loadRepository(indexedDB, session = { account: 'person@example.com' }) {
  const window = new EventTarget();
  window.localStorage = { getItem: (key) => key === 'aurora:account' ? session.account : null };
  function loadTypeScript(file) {
    const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const module = { exports: {} };
    const localRequire = (name) => name.startsWith('.')
      ? loadTypeScript(path.resolve(path.dirname(file), `${name}.ts`)) : require(name);
    new Function('require', 'module', 'exports', 'indexedDB', 'window', compiled)(
      localRequire, module, module.exports, indexedDB, window,
    );
    return module.exports;
  }
  return loadTypeScript(path.resolve(__dirname, '../../src/features/workspaces/canvas-repository.ts'));
}

// The repository only needs these IndexedDB operations. Requests run asynchronously;
// callbacks can queue more requests before the transaction commits its staged writes.
function memoryDatabase(canvases, summaries) {
  const stores = new Map([
    ['canvases', new Map(canvases.map((canvas) => [canvas.id, structuredClone(canvas)]))],
    ['summaries', new Map(summaries.map((summary) => [summary.id, structuredClone(summary)]))],
    ['assets', new Map()],
  ]);
  const database = {
    transaction(names, mode) {
      const scopedNames = Array.isArray(names) ? names : [names];
      const staged = new Map(scopedNames.map((name) => [name, new Map(stores.get(name))]));
      let pending = 0;
      let finished = false;
      const transaction = {
        abort() {
          if (finished) return;
          finished = true;
          setImmediate(() => transaction.onabort?.());
        },
        objectStore(name) {
          const records = staged.get(name);
          assert.ok(records, `Store ${name} belongs to this transaction`);
          const request = (operation) => {
            assert.equal(finished, false, 'The transaction is still active');
            const result = {};
            pending += 1;
            setImmediate(() => {
              if (finished) return;
              try {
                result.result = structuredClone(operation());
                result.onsuccess?.();
              } catch (error) {
                transaction.error = error;
                transaction.abort();
              }
              pending -= 1;
              if (!pending && !finished) {
                finished = true;
                if (mode === 'readwrite') staged.forEach((value, key) => stores.set(key, value));
                transaction.oncomplete?.();
              }
            });
            return result;
          };
          const write = (value, key, adding) => {
            const stored = structuredClone(value);
            const id = key ?? stored.id;
            return request(() => {
              if (adding && records.has(id)) throw new Error('Duplicate key');
              records.set(id, stored);
              return id;
            });
          };
          return {
            get: (key) => request(() => records.get(key)),
            getAll: () => request(() => [...records].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value)),
            put: (value, key) => write(value, key, false),
            add: (value, key) => write(value, key, true),
            delete: (key) => request(() => { records.delete(key); }),
          };
        },
      };
      return transaction;
    },
  };
  return {
    open() {
      const request = { result: database };
      setImmediate(() => request.onsuccess?.());
      return request;
    },
  };
}

test('the first authenticated account claims legacy canvases, while signed-out access and other owners stay blocked', async () => {
  const legacy = {
    id: 'legacy', title: '已有画布', createdAt: 1, updatedAt: 2,
    nodes: [], edges: [], messages: [], viewport: { x: 20, y: 30, zoom: 1 },
    agentPrompt: '已有草稿', agentOpen: true,
  };
  const other = { ...legacy, id: 'other', ownerId: 'other-owner' };
  const summaries = [legacy, other].map(({ id, title, createdAt, updatedAt, ownerId }) => ({
    id, title, createdAt, updatedAt, ownerId, nodeCount: 0, edgeCount: 0,
    preview: { nodes: [], edges: [] },
  }));
  const indexedDB = memoryDatabase([legacy, other], summaries);
  const session = { account: null };
  const repository = loadRepository(indexedDB, session);
  const media = new repository.CanvasMediaSession();

  await assert.rejects(repository.listCanvases(), { name: 'WorkspaceAuthenticationError' });
  await assert.rejects(repository.createCanvas(), { name: 'WorkspaceAuthenticationError' });
  await assert.rejects(repository.loadCanvas(legacy.id, media), { name: 'WorkspaceAuthenticationError' });

  session.account = 'person@example.com';
  await Promise.all([
    repository.claimLegacyCanvasesForAccount(session.account),
    repository.claimLegacyCanvasesForAccount(session.account),
  ]);
  assert.deepEqual((await repository.listCanvases()).map(({ id, ownerId }) => [id, ownerId]), [[legacy.id, 'person@example.com']]);
  const restored = await repository.loadCanvas(legacy.id, media);
  assert.equal(restored.agentPrompt, legacy.agentPrompt);
  assert.deepEqual(restored.viewport, legacy.viewport);
  assert.equal(await repository.loadCanvas(other.id, media), undefined);
  await assert.rejects(repository.duplicateCanvas(other.id), { name: 'CanvasOwnershipError' });
  await assert.rejects(repository.deleteCanvas(other.id), { name: 'CanvasOwnershipError' });
  await assert.rejects(repository.saveCanvas({ ...legacy, id: other.id }, media), { name: 'CanvasOwnershipError' });

  const created = await repository.createCanvas('来自首页的草稿');
  const copy = await repository.duplicateCanvas(legacy.id);
  session.account = null;
  await assert.rejects(repository.saveCanvas(restored, media), { name: 'WorkspaceAuthenticationError' });
  await assert.rejects(repository.duplicateCanvas(legacy.id), { name: 'WorkspaceAuthenticationError' });
  await assert.rejects(repository.deleteCanvas(legacy.id), { name: 'WorkspaceAuthenticationError' });

  session.account = 'person@example.com';
  const reopened = loadRepository(indexedDB, session);
  const reopenedMedia = new reopened.CanvasMediaSession();
  assert.equal((await reopened.loadCanvas(created.id, reopenedMedia)).agentPrompt, '来自首页的草稿');
  assert.deepEqual(new Set((await reopened.listCanvases()).map(({ id }) => id)), new Set([legacy.id, created.id, copy.id]));
});

test('layer crops and text survive reopening while old default titles become layer editing', async () => {
  const draw = (id, title) => ({ id, type: 'draw', position: { x: 0, y: 0 }, data: {
    kind: 'draw', title, body: '', accent: '', referenceName: '猫咪标注', drawSourceNodeId: 'material',
    drawCrop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 },
    drawMarks: [{ id: 'text', tool: 'text', text: '猫咪\n第二行', color: '#ffffff', width: 0.008, fontSize: 0.05, points: [{ x: 0.2, y: 0.3 }] }],
    media: { name: '编辑图.png', mimeType: 'image/png', kind: 'image', url: 'data:image/png;base64,fixture' },
  } });
  const canvas = { id: 'layer-edits', title: '图层编辑测试', createdAt: 1, updatedAt: 1, messages: [],
    nodes: [draw('legacy', '绘制'), draw('custom', '猫咪圈注')], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
  const repository = loadRepository(memoryDatabase([canvas], []));
  await repository.saveCanvas(canvas, new repository.CanvasMediaSession());
  const reopened = await repository.loadCanvas(canvas.id, new repository.CanvasMediaSession());
  assert.deepEqual(reopened.nodes[0].data, { ...canvas.nodes[0].data, configOpen: false, title: '图层编辑', generatedImages: undefined, storyboardFrames: undefined, referenceAssets: undefined });
  assert.equal(reopened.nodes[1].data.title, '猫咪圈注');
  assert.equal(canvas.nodes[0].data.title, '绘制');
});

test('history remains readable and restorable after all canvas nodes are removed and the canvas is copied', async () => {
  const image = { kind: 'image', name: 'result.png', mimeType: 'image/png', url: 'https://example.com/result.png' };
  const source = { id: 'image', type: 'image', position: { x: 0, y: 0 }, data: { kind: 'image', title: '图像生成', body: '', accent: '',
    media: image, generatedImages: [image], generationId: 'generation', imageGenerationStatus: 'succeeded' } };
  const canvas = { id: 'history-canvas', title: '历史持久化', createdAt: 1, updatedAt: 1, nodes: [], edges: [], messages: [],
    viewport: { x: 0, y: 0, zoom: 1 }, agentOpen: false, agentPrompt: '',
    generationHistory: [{ id: 'generation', kind: 'image', model: 'gpt-image-2', createdAt: 12345, node: source }] };
  const repository = loadRepository(memoryDatabase([canvas], []));
  await repository.saveCanvas(canvas, new repository.CanvasMediaSession());
  const reopened = await repository.loadCanvas(canvas.id, new repository.CanvasMediaSession());
  assert.equal(reopened.nodes.length, 0);
  assert.deepEqual(reopened.generationHistory[0].node.data.generatedImages, [image]);
  const copy = await repository.duplicateCanvas(canvas.id);
  assert.deepEqual((await repository.loadCanvas(copy.id, new repository.CanvasMediaSession())).generationHistory, reopened.generationHistory);
});

test('workbench summaries use the latest generated history image or video', async () => {
  const images = [0, 1].map((index) => ({ kind: 'image', name: `result-${index}.png`, mimeType: 'image/png',
    url: `https://example.com/result-${index}.png`, storageUrl: `https://example.com/result-${index}.png` }));
  const imageNode = { id: 'image', type: 'workflow', position: { x: 0, y: 0 }, data: {
    kind: 'image', title: '图像生成', body: '', accent: '', media: images[1], generatedImages: images,
  } };
  const video = { kind: 'video', name: 'result.mp4', mimeType: 'video/mp4', url: 'https://example.com/result.mp4', storageUrl: 'https://example.com/result.mp4' };
  const videoNode = { id: 'video', type: 'workflow', position: { x: 0, y: 0 }, data: {
    kind: 'video', title: '视频生成', body: '', accent: '', media: video,
  } };
  const videoCanvas = { id: 'video-history', ownerId: 'person@example.com', title: '视频历史', createdAt: 1, updatedAt: 2,
    nodes: [], edges: [], messages: [], agentPrompt: '', agentOpen: false, viewport: { x: 0, y: 0, zoom: 1 },
    generationHistory: [
      { id: 'image-entry', createdAt: 100, kind: 'image', model: 'image-model', node: imageNode },
      { id: 'video-entry', createdAt: 200, kind: 'video', model: 'video-model', node: videoNode },
    ],
  };
  const imageCanvas = { ...videoCanvas, id: 'image-history', title: '图片历史', generationHistory: [
    { id: 'selected-image-entry', createdAt: 300, kind: 'image', model: 'image-model', node: imageNode },
  ] };
  const summary = (canvas) => ({ id: canvas.id, ownerId: canvas.ownerId, title: canvas.title,
    createdAt: canvas.createdAt, updatedAt: canvas.updatedAt, nodeCount: 0, edgeCount: 0,
    preview: { nodes: [], edges: [] },
  });
  const repository = loadRepository(memoryDatabase([videoCanvas, imageCanvas], [summary(videoCanvas), summary(imageCanvas)]));

  const initialSummaries = await repository.listCanvases();
  assert.deepEqual(initialSummaries.find(({ id }) => id === videoCanvas.id).previewMedia, video);
  assert.deepEqual(initialSummaries.find(({ id }) => id === imageCanvas.id).previewMedia, images[1]);

  await repository.saveCanvas(videoCanvas, new repository.CanvasMediaSession());
  const savedSummary = (await repository.listCanvases()).find(({ id }) => id === videoCanvas.id);
  assert.deepEqual(savedSummary.previewMedia, video);
});

test('history-only blob outputs and reference assets survive closing and reopening the media session', async (t) => {
  const storedAssets = new Map();
  let storedCanvas;
  const fetchBlobUrl = global.fetch;
  t.mock.method(global, 'fetch', async (url, options = {}) => {
    if (typeof url === 'string' && url.startsWith('blob:')) return fetchBlobUrl(url, options);
    if (url === '/api/assets' && options.method === 'POST') {
      storedAssets.set(options.headers['x-asset-id'], options.body);
      return Response.json({});
    }
    if (typeof url === 'string' && url.startsWith('/api/assets/')) {
      const assetId = decodeURIComponent(url.slice('/api/assets/'.length));
      const blob = storedAssets.get(assetId);
      return blob ? new Response(blob) : new Response(null, { status: 404 });
    }
    if (typeof url === 'string' && url.startsWith('/api/canvases/')) {
      if (options.method === 'PUT') storedCanvas = JSON.parse(options.body);
      return storedCanvas ? Response.json({ canvas: storedCanvas, summary: {} }) : Response.json({}, { status: 404 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  const blob = new Blob(['fixture-video-bytes'], { type: 'video/mp4' });
  const originalUrl = URL.createObjectURL(blob);
  const media = { kind: 'video', name: 'depth.mp4', mimeType: 'video/mp4', url: originalUrl };
  const sourceBlob = new Blob(['fixture-source-video-bytes'], { type: 'video/mp4' });
  const sourceUrl = URL.createObjectURL(sourceBlob);
  const motionCaptureInputMedia = { kind: 'video', name: 'source.mp4', mimeType: 'video/mp4', url: sourceUrl };
  const source = { id: 'motion', type: 'motion', position: { x: 0, y: 0 }, data: { kind: 'motion', title: '深度', body: '', accent: '',
    media, motionCaptureInputMedia, motionCaptureStatus: 'succeeded', referenceAssets: [{ id: 'ref', referenceName: '视频', media }] } };
  const canvas = { id: 'blob-history', title: '本地历史', createdAt: 1, updatedAt: 1, nodes: [], edges: [], messages: [],
    viewport: { x: 0, y: 0, zoom: 1 }, agentOpen: false, agentPrompt: '',
    generationHistory: [{ id: 'depth-result', kind: 'video', model: '深度动作捕捉', node: source }] };
  const repository = loadRepository(memoryDatabase([canvas], []));
  storedCanvas = structuredClone(canvas);
  const session = new repository.CanvasMediaSession();
  await repository.saveCanvas(canvas, session);
  URL.revokeObjectURL(originalUrl);
  URL.revokeObjectURL(sourceUrl);
  session.dispose();
  const fresh = new repository.CanvasMediaSession();
  const reopened = await repository.loadCanvas(canvas.id, fresh);
  const restored = reopened.generationHistory[0].node.data;
  assert.notEqual(restored.media.url, originalUrl);
  assert.notEqual(restored.motionCaptureInputMedia.url, sourceUrl);
  assert.equal(restored.referenceAssets[0].media.url, restored.media.url);
  assert.equal(await (await fetch(restored.media.url)).text(), 'fixture-video-bytes');
  assert.equal(await (await fetch(restored.motionCaptureInputMedia.url)).text(), 'fixture-source-video-bytes');
  await repository.saveCanvas(reopened, fresh);
  fresh.dispose();
  const finalSession = new repository.CanvasMediaSession();
  const finalNode = (await repository.loadCanvas(canvas.id, finalSession)).generationHistory[0].node.data;
  assert.equal(await (await fetch(finalNode.media.url)).text(), 'fixture-video-bytes');
  assert.equal(await (await fetch(finalNode.motionCaptureInputMedia.url)).text(), 'fixture-source-video-bytes');
  finalSession.dispose();
});

test('opening and saving canvases preserves existing card positions across reloads', async () => {
  const canvases = ['a', 'b', 'c'].map((id, index) => ({
    id, title: id, createdAt: index + 1, updatedAt: [200, 300, 100][index],
    nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    messages: [], agentPrompt: '', agentOpen: true,
  }));
  // Seed the pre-existing format, with no fixed ordering field.
  const summaries = canvases.map(({ id, title, createdAt, updatedAt }) => ({
    id, title, createdAt, updatedAt, nodeCount: 0, edgeCount: 0,
    preview: { nodes: [], edges: [] },
  }));
  const indexedDB = memoryDatabase(canvases, summaries);
  let repository = loadRepository(indexedDB);
  const order = async () => (await repository.listCanvases()).map(({ id }) => id);
  assert.deepEqual(await order(), ['b', 'a', 'c']);

  const media = new repository.CanvasMediaSession();
  const opened = await repository.loadCanvas('c', media);
  assert.deepEqual(await order(), ['b', 'a', 'c']);
  const agentGenerationSettings = { kind: 'video', image: { model: 'gpt-image-2', aspectRatio: '9:16', size: '2K', count: 3 }, video: { model: 'minimax-h3', aspectRatio: '16:9', resolution: '768p', duration: 10 } };
  const edited = { ...opened, title: '修改后的画布', updatedAt: 1000, agentGenerationSettings };
  await repository.saveCanvas(edited, media);
  assert.deepEqual(await order(), ['b', 'a', 'c']);
  const saved = (await repository.listCanvases()).find(({ id }) => id === 'c');
  assert.equal(saved.title, edited.title);
  assert.equal(saved.updatedAt, 1000);
  assert.equal(saved.sortOrder, 100);
  assert.equal((await repository.loadCanvas('c', media)).title, edited.title);

  await repository.saveCanvas({ ...edited, updatedAt: 2000 }, media);
  await repository.saveCanvas({ ...canvases[1], updatedAt: 3000 }, media);
  repository = loadRepository(indexedDB);
  assert.deepEqual(await order(), ['b', 'a', 'c']);

  const created = await repository.createCanvas();
  const copy = await repository.duplicateCanvas('c');
  assert.notEqual(copy.id, 'c');
  assert.equal(copy.title, '修改后的画布 副本');
  assert.equal(copy.sortOrder, copy.createdAt);
  assert.deepEqual((await order()).filter((id) => id === 'a' || id === 'b' || id === 'c'), ['b', 'a', 'c']);
  assert.deepEqual(new Set((await order()).slice(0, 2)), new Set([created.id, copy.id]));

  const beforeSavingCopy = await order();
  const copyDocument = await repository.loadCanvas(copy.id, media);
  assert.deepEqual(copyDocument.agentGenerationSettings, agentGenerationSettings, 'both tabs survive saving, reopening and duplication');
  await repository.saveCanvas({ ...copyDocument, updatedAt: copyDocument.updatedAt + 10_000 }, media);
  assert.deepEqual(await order(), beforeSavingCopy);
  assert.equal((await repository.listCanvases()).find(({ id }) => id === created.id).sortOrder, created.createdAt);

  // Reading the prior summary must preserve the deleted-canvas guard.
  await repository.deleteCanvas('c');
  await assert.rejects(repository.saveCanvas(edited, media), { name: 'CanvasDeletedError' });
  assert.equal((await order()).includes('c'), false);
});

test('motion videos and settings survive saving while interrupted work never resumes as running', async () => {
  const media = { kind: 'video', name: '动作捕捉.mp4', mimeType: 'video/mp4', url: 'https://example.com/motion.mp4', storageUrl: 'https://example.com/motion.mp4', durationSeconds: 2 };
  const motionCaptureInputMedia = { ...media, name: '输入视频.mp4', url: 'https://example.com/source.mp4', storageUrl: 'https://example.com/source.mp4' };
  const canvas = { id: 'motion-canvas', title: '动作捕捉流程', createdAt: 1, updatedAt: 1,
    nodes: [{ id: 'motion', type: 'motion', position: { x: 100, y: 100 }, data: { kind: 'motion', title: '动作捕捉', body: '', accent: '', media, motionCaptureInputMedia,
      referenceName: '动作捕捉', motionCaptureConfig: { contrast: 1.2, invert: true }, motionCaptureOutputMode: 'depth', motionCaptureStatus: 'processing' } }],
    edges: [], messages: [], agentPrompt: '', agentOpen: false, viewport: { x: 0, y: 0, zoom: 1 } };
  const repository = loadRepository(memoryDatabase([canvas], []));
  const session = new repository.CanvasMediaSession();
  await repository.saveCanvas(canvas, session);
  const reopened = await repository.loadCanvas(canvas.id, session);
  assert.deepEqual(reopened.nodes[0].data.media, media);
  assert.deepEqual(reopened.nodes[0].data.motionCaptureInputMedia, motionCaptureInputMedia);
  assert.deepEqual(reopened.nodes[0].data.motionCaptureConfig, { contrast: 1.2, invert: true });
  assert.equal(reopened.nodes[0].data.motionCaptureOutputMode, 'depth');
  assert.equal(reopened.nodes[0].data.motionCaptureStatus, 'failed');
  assert.match(reopened.nodes[0].data.motionCaptureError, /上次处理已中断/);
  const copy = await repository.duplicateCanvas(canvas.id);
  const copiedNode = (await repository.loadCanvas(copy.id, session)).nodes[0].data;
  assert.equal(copiedNode.motionCaptureStatus, 'failed');
  assert.deepEqual(copiedNode.motionCaptureInputMedia, motionCaptureInputMedia);
});


test('reopening an Agent video workflow keeps submitted task IDs and stops unsubmitted depth steps', async () => {
  const canvas = { id: 'agent-video', title: 'Agent视频', createdAt: 1, updatedAt: 1,
    nodes: [
      { id: 'video', type: 'video', position: { x: 400, y: 0 }, data: { kind: 'video', title: '视频', body: '', accent: '', videoTaskId: 'submitted-task', videoGenerationStatus: 'generating' } },
      { id: 'motion', type: 'motion', position: { x: 0, y: 0 }, data: { kind: 'motion', title: '深度', body: '', accent: '', motionCaptureStatus: 'processing' } },
    ], edges: [], messages: [{ role: 'assistant', text: '流程已准备', workflow: { id: 'task', kind: 'video', status: 'generating', videoNodeId: 'video', motionNodeId: 'motion', materialNodeIds: [], version: 1, signature: 'fixture', plan: {} } }],
    agentPrompt: '', agentOpen: true, viewport: { x: 0, y: 0, zoom: 1 } };
  const repository = loadRepository(memoryDatabase([canvas], []));
  const reopened = await repository.loadCanvas(canvas.id, new repository.CanvasMediaSession());
  assert.equal(reopened.nodes[0].data.videoTaskId, 'submitted-task');
  assert.equal(reopened.nodes[0].data.videoGenerationStatus, 'generating');
  assert.equal(reopened.nodes[1].data.motionCaptureStatus, 'failed');
  assert.equal(reopened.messages[0].workflow.status, 'failed');
  assert.match(reopened.messages[0].workflow.error, /未提交的步骤请在画布中手动处理/);
});

test('reopening a depth workflow shows the video filename while retaining its reference alias', async (t) => {
  const media = { kind: 'video', name: 'ca.mp4', mimeType: 'video/mp4', url: 'https://example.com/ca.mp4' };
  const title = '深度捕捉 video2';
  const summary = '对素材video2进行深度捕捉。';
  const workflow = { kind: 'motion-capture', status: 'succeeded', motionNodeId: 'motion',
    plan: { title, summary, sourceVideoName: 'video2' } };
  const message = { role: 'assistant', text: summary, workflow };
  const user = { role: 'user', text: '@video2 做深度捕捉' };
  const canvas = { id: 'legacy-depth', nodes: [{ id: 'motion', data: { kind: 'motion', title, referenceName: '动作捕捉',
    motionCaptureSourceIsDirect: true, motionCaptureInputMedia: media } }],
  messages: [user, message], agentSessions: [{ id: 'session', messages: [user, message] }] };
  t.mock.method(global, 'fetch', async () => Response.json({ canvas }));
  const repository = loadRepository();
  const reopened = await repository.loadCanvas(canvas.id, new repository.CanvasMediaSession());
  assert.equal(reopened.nodes[0].data.title, '深度捕捉 ca.mp4');
  assert.equal(reopened.nodes[0].data.referenceName, '动作捕捉');
  for (const messages of [reopened.messages, reopened.agentSessions[0].messages]) {
    assert.equal(messages[0].text, user.text);
    assert.equal(messages[1].text, '对素材ca.mp4进行深度捕捉。');
    assert.equal(messages[1].workflow.plan.title, '深度捕捉 ca.mp4');
    assert.equal(messages[1].workflow.plan.sourceVideoName, 'video2');
  }
});

test('reopening a canvas stops interrupted Agent skill callouts in both saved message formats', async (t) => {
  const skillCallout = { id: 'creative-design', name: '创意设计', status: 'running' };
  const messages = [{ role: 'assistant', text: '', skillCallout }];
  const sessionMessages = [{ role: 'assistant', text: '已有回复', skillCallout: { ...skillCallout, stage: 'planning' },
    executionSteps: [{ id: 'routing', status: 'complete' }, { id: 'generation', status: 'running' }],
    workflows: [{ status: 'succeeded' }, { status: 'ready' }] }];
  const canvas = { id: 'agent-chat', title: 'Agent 对话', createdAt: 1, updatedAt: 1, nodes: [], edges: [], messages,
    agentSessions: [{ id: 'saved-session', messages: sessionMessages }], agentOpen: true, viewport: { x: 0, y: 0, zoom: 1 } };
  t.mock.method(global, 'fetch', async (url) => {
    assert.equal(url, `/api/canvases/${canvas.id}`);
    return Response.json({ canvas });
  });
  const repository = loadRepository();
  const reopened = await repository.loadCanvas(canvas.id, new repository.CanvasMediaSession());
  assert.equal(reopened.messages[0].skillCallout.status, 'failed');
  assert.match(reopened.messages[0].text, /上次对话已中断/);
  assert.equal(reopened.agentSessions[0].messages[0].skillCallout.status, 'failed');
  assert.equal(reopened.agentSessions[0].messages[0].skillCallout.stage, undefined);
  assert.equal(reopened.agentSessions[0].messages[0].text, '已有回复');
  assert.deepEqual(reopened.agentSessions[0].messages[0].executionSteps.map(({ status }) => status), ['complete', 'failed']);
  assert.deepEqual(reopened.agentSessions[0].messages[0].workflows.map(({ status }) => status), ['succeeded', 'failed']);
});

test('all generated images and the selected result survive save, reopen and canvas duplication', async () => {
  const generatedImages = Array.from({ length: 3 }, (_, i) => ({ kind: 'image', name: `result${i}.png`, mimeType: 'image/png', url: `https://example.com/result${i}.png`, storageUrl: `https://example.com/result${i}.png` }));
  const canvas = { id: 'three-images', title: '多图', createdAt: 1, updatedAt: 1,
    nodes: [{ id: 'image', type: 'workflow', position: { x: 100, y: 100 }, data: { kind: 'image', title: '图片', body: '', accent: '', media: generatedImages[2], generatedImages,
      imageConfig: { prompt: '场景', count: 3, model: 'gpt-image-2', aspectRatio: '9:16', size: '2K' }, imageGenerationStatus: 'succeeded' } }],
    edges: [], messages: [], agentPrompt: '', agentOpen: false, viewport: { x: 0, y: 0, zoom: 1 } };
  const repository = loadRepository(memoryDatabase([canvas], []));
  await repository.saveCanvas(canvas, new repository.CanvasMediaSession());
  const reopened = await repository.loadCanvas(canvas.id, new repository.CanvasMediaSession());
  assert.deepEqual(reopened.nodes[0].data.generatedImages, generatedImages);
  assert.deepEqual(reopened.nodes[0].data.media, generatedImages[2]);
  assert.equal(reopened.nodes[0].data.imageConfig.count, 3);
  const copy = await repository.duplicateCanvas(canvas.id);
  const duplicated = await repository.loadCanvas(copy.id, new repository.CanvasMediaSession());
  assert.deepEqual(duplicated.nodes[0].data.generatedImages, generatedImages);
  assert.deepEqual(duplicated.nodes[0].data.media, generatedImages[2]);
});

test('node reference uploads survive save, reopen and duplication; interrupted uploads become removable failures', async () => {
  const uploaded = { id: 'ref-cat', referenceName: 'cat', media: { kind: 'image', name: 'cat.png', mimeType: 'image/png', url: 'https://example.com/cat.png', storageUrl: 'https://example.com/cat.png' } };
  const pending = { id: 'ref-pending', referenceName: 'pending', media: { kind: 'video', name: 'pending.mp4', mimeType: 'video/mp4', url: '', uploadStatus: 'uploading' } };
  const canvas = { id: 'node-references', title: '节点上传', createdAt: 1, updatedAt: 1,
    nodes: [{ id: 'image', type: 'image', position: { x: 0, y: 0 }, data: { kind: 'image', title: '图片', body: '', accent: '', referenceAssets: [uploaded, pending] } }],
    edges: [], messages: [], agentPrompt: '', agentOpen: false, viewport: { x: 0, y: 0, zoom: 1 } };
  const repository = loadRepository(memoryDatabase([canvas], []));
  await repository.saveCanvas(canvas, new repository.CanvasMediaSession());
  const reopened = await repository.loadCanvas(canvas.id, new repository.CanvasMediaSession());
  assert.deepEqual(reopened.nodes[0].data.referenceAssets[0], uploaded);
  assert.equal(reopened.nodes[0].data.referenceAssets[1].media.uploadStatus, 'failed');
  const copy = await repository.duplicateCanvas(canvas.id);
  const duplicated = await repository.loadCanvas(copy.id, new repository.CanvasMediaSession());
  assert.deepEqual(duplicated.nodes[0].data.referenceAssets[0], uploaded);
  assert.equal(duplicated.nodes[0].data.referenceAssets[1].media.uploadStatus, 'failed');
});
