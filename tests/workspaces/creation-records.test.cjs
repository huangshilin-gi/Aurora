const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function memoryIndexedDB(initialVersion = 1) {
  const stores = new Map([
    ['canvases', new Map([['existing-canvas', { id: 'existing-canvas', title: '已有画布' }]])],
    ['summaries', new Map([['existing-canvas', { id: 'existing-canvas', title: '已有画布' }]])],
    ['assets', new Map()],
  ]);
  let version = initialVersion;
  const database = {
    close() {},
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore(name) {
      assert.equal(stores.has(name), false, `Store ${name} is created once`);
      stores.set(name, new Map());
    },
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
          const write = (value, key, adding) => request(() => {
            const saved = structuredClone(value);
            const id = key ?? saved.id;
            if (adding && records.has(id)) throw new Error('Duplicate key');
            records.set(id, saved);
            return id;
          });
          return {
            get: (key) => request(() => records.get(key)),
            getAll: () => request(() => [...records.values()]),
            add: (value, key) => write(value, key, true),
            put: (value, key) => write(value, key, false),
            delete: (key) => request(() => { records.delete(key); }),
          };
        },
      };
      return transaction;
    },
  };
  const indexedDB = {
    open(name, requestedVersion) {
      assert.equal(name, 'vc-agent-workspaces');
      const request = { result: database };
      setImmediate(() => {
        if (requestedVersion > version) {
          version = requestedVersion;
          request.onupgradeneeded?.();
        }
        request.onsuccess?.();
      });
      return request;
    },
  };
  return { indexedDB, stores };
}

function loadCreationRecords(indexedDB) {
  const file = path.resolve(__dirname, '../../src/features/creation/creation-records.ts');
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const window = new EventTarget();
  const localValues = new Map();
  window.localStorage = {
    getItem: (key) => localValues.get(key) ?? null,
    setItem: (key, value) => localValues.set(key, value),
  };
  new Function('require', 'module', 'exports', 'indexedDB', 'window', compiled)(
    require, module, module.exports, indexedDB, window,
  );
  return { api: module.exports, window };
}

test('creation history uses the server API and keeps legacy creation data out of new IndexedDB writes', async () => {
  const { indexedDB, stores } = memoryIndexedDB();
  const { api, window } = loadCreationRecords(indexedDB);
  let changeEvents = 0;
  window.addEventListener(api.creationChangedEvent, () => { changeEvents += 1; });
  const previousFetch = global.fetch;
  const records = new Map();
  global.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (url === '/api/creations' && method === 'GET') return Response.json({ records: [...records.values()] });
    if (url === '/api/creations/import') return Response.json({ imported: 0 }, { status: 201 });
    if (url === '/api/creations' && method === 'POST') {
      const node = JSON.parse(init.body).node;
      const id = 'creation-image-record';
      const record = { id, kind: 'image', status: 'generating', createdAt: 1, updatedAt: 1,
        node: { ...node, data: { ...node.data, creationRecordId: id } } };
      records.set(id, record);
      return Response.json({ record }, { status: 201 });
    }
    const id = decodeURIComponent(url.split('/').at(-1));
    if (method === 'PUT') {
      const node = JSON.parse(init.body).node;
      const record = { ...records.get(id), status: 'succeeded', updatedAt: 2, node };
      records.set(id, record);
      return Response.json({ record });
    }
    if (method === 'DELETE') {
      records.delete(id);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request ${method} ${url}`);
  };

  const imageNode = {
    id: 'creation-image',
    type: 'image',
    position: { x: 0, y: 0 },
    data: { kind: 'image', title: '图片生成', body: '海边的日落', accent: '',
      imageConfig: { prompt: '海边的日落', aspectRatio: '16:9', size: '2K', model: 'gpt-image-2', count: 2 },
      imageGenerationStatus: 'generating' },
  };
  try {
    const id = await api.createCreationGeneration(imageNode);
    const pending = await api.listCreationGenerations();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].status, 'generating');
    assert.equal(pending[0].node.data.creationRecordId, id);

    await api.updateCreationGeneration({ ...imageNode, data: { ...imageNode.data, creationRecordId: id,
      imageGenerationStatus: 'succeeded',
      generatedImages: [{ name: 'generated-image.png', mimeType: 'image/png', kind: 'image', url: 'https://media.invalid/image.png' }] } });
    const completed = await api.listCreationGenerations();
    assert.equal(completed[0].status, 'succeeded');
    assert.equal(completed[0].node.data.generatedImages[0].url, 'https://media.invalid/image.png');
    assert.equal(stores.get('canvases').get('existing-canvas').title, '已有画布');
    assert.equal(stores.has('creationGenerations'), false);

    assert.equal(changeEvents, 2);
    await api.deleteCreationGeneration(id);
    assert.deepEqual(await api.listCreationGenerations(), []);
    assert.equal(changeEvents, 3);
  } finally {
    global.fetch = previousFetch;
  }
});
