const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
function loader(overrides = {}) {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} };
    const localRequire = (name) => overrides[name] ?? (name.startsWith('@/') ? load(path.join(root, 'src', `${name.slice(2)}.ts`))
      : name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name));
    new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
    cache.set(file, module.exports);
    return module.exports;
  }
  return load;
}
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const credentials = { apiKey: 'fixture-only-key', model: 'gpt-image-2', baseUrl: 'https://fixture.invalid/v1' };
function fixtureRoute() {
  const stored = [];
  const provider = loader()(path.join(root, 'src/features/image-generation/providers/openai/openai-image-provider.ts')).openAIImageProvider;
  process.env.CHAT_MODEL = 'test-model';
  const { applyImagePresetSkill } = loader({
    'langchain/chat_models/universal': { initChatModel: async () => ({
      invoke: async (messages) => ({ content: JSON.parse(messages[1].content).userDescription }),
    }) },
  })(path.join(root, 'src/features/image-generation/preset-skills.ts'));
  class ServiceError extends Error {}
  class StorageError extends Error {}
  const load = loader({
    '@/features/image-generation/service': { ImageGenerationServiceError: ServiceError,
      generateImage: async (input) => provider.generate(await applyImagePresetSkill(input), credentials) },
    '@/lib/tos-storage': { isTosStorageConfigured: () => true, TosStorageError: StorageError,
      uploadToTos: async (input) => { stored.push(input); return { url: `https://assets.example/${input.fileName}` }; } },
  });
  return { ...load(path.join(root, 'src/app/api/image/generate/route.ts')), stored };
}
function request(count, withReferences = false, imagePresetId, promptOverride, aspectRatioOverride) {
  const form = new FormData();
  form.set('prompt', promptOverride ?? (imagePresetId ? '猫咪，@image3 是正面，@image1 是背面' : withReferences ? '@image3 场景中放入 @image1 边牧，生成3张真实场景图片' : '生成真实场景图片'));
  form.set('aspectRatio', aspectRatioOverride ?? (imagePresetId ? '16:9' : '9:16'));
  form.set('size', '2K');
  form.set('model', 'gpt-image-2');
  if (imagePresetId) form.set('imagePresetId', imagePresetId);
  if (count !== undefined) form.set('count', String(count));
  form.set('referenceNames', JSON.stringify(withReferences ? ['image3', 'image1'] : []));
  form.set('referenceUrls', JSON.stringify(withReferences ? [null, null] : []));
  if (withReferences) {
    form.append('images', new Blob([png], { type: 'image/png' }), 'scene.png');
    form.append('images', new Blob([png], { type: 'image/png' }), 'dog.png');
  }
  return new Request('http://localhost/api/image/generate', { method: 'POST', body: form });
}

for (const withReferences of [false, true]) {
  test(`${withReferences ? 'reference edit' : 'text generation'} sends n=3 in one SDK request and saves all three outputs`, async (t) => {
    const { POST, stored } = fixtureRoute();
    let calls = 0;
    const expected = ['first', 'second', 'third'].map((value) => Buffer.from(value).toString('base64'));
    t.mock.method(global, 'fetch', async (input, options) => {
      // The SDK probes the fetch implementation locally before constructing multipart.
      if (input === 'data:,') return new Response('');
      calls++;
      const outgoing = input instanceof Request ? input : new Request(String(input), options);
      assert.equal(outgoing.url, `https://fixture.invalid/v1/images/${withReferences ? 'edits' : 'generations'}`);
      if (withReferences) {
        const body = await outgoing.formData();
        assert.equal(body.get('n'), '3');
        assert.equal(body.get('size'), '1152x2048');
        assert.equal(body.get('model'), 'gpt-image-2');
        assert.match(body.get('prompt'), /第 1 张参考图对应 @image3[\s\S]*第 2 张参考图对应 @image1/);
        const files = body.getAll('image[]');
        assert.deepEqual(files.map((file) => file.name), ['scene.png', 'dog.png']);
      } else {
        const body = await outgoing.json();
        assert.equal(body.n, 3);
        assert.equal(body.size, '1152x2048');
        assert.equal(body.model, 'gpt-image-2');
      }
      return Response.json({ created: 1, data: expected.map((b64_json) => ({ b64_json })) });
    });
    const response = await POST(request(3, withReferences));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(calls, 1);
    assert.equal(body.images.length, 3);
    assert.deepEqual(body.image, body.images[0]);
    assert.equal(stored.length, 3);
    assert.equal(new Set(stored.map((image) => image.fileName)).size, 3);
    assert.deepEqual(stored.map((image) => image.bytes.toString('base64')), expected);
  });
}

test('omitted count defaults to one for existing single-image and panorama callers', async (t) => {
  const { POST } = fixtureRoute();
  let calls = 0;
  t.mock.method(global, 'fetch', async (input, options) => {
    calls++;
    const body = JSON.parse(options.body);
    assert.equal(body.n, 1);
    return Response.json({ data: [{ b64_json: Buffer.from('one').toString('base64') }] });
  });
  const response = await POST(request());
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.images.length, 1);
  assert.deepEqual(result.image, result.images[0]);
  assert.equal(calls, 1);
});

test('URL image results are downloaded, format-checked, and saved to TOS', async (t) => {
  const { POST, stored } = fixtureRoute();
  const imageUrl = 'https://images.example/generated-image.png';
  let generationCalls = 0;
  let imageDownloadCalls = 0;
  t.mock.method(global, 'fetch', async (input, options) => {
    if (input === 'data:,') return new Response('');
    const outgoing = input instanceof Request ? input : new Request(String(input), options);
    if (outgoing.url === 'https://fixture.invalid/v1/images/generations') {
      generationCalls++;
      return Response.json({ data: [{ url: imageUrl }] });
    }
    if (outgoing.url === imageUrl) {
      imageDownloadCalls++;
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    }
    throw new Error(`Unexpected image request: ${outgoing.url}`);
  });

  const response = await POST(request(1));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(generationCalls, 1);
  assert.equal(imageDownloadCalls, 1);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].mimeType, 'image/png');
  assert.deepEqual(stored[0].bytes, Buffer.from(png));
  assert.match(stored[0].fileName, /\.png$/);
  assert.equal(result.images[0].mimeType, 'image/png');
});

test('multi-angle preset optimizes user intent with the fixed Skill and selected references', async (t) => {
  const { POST, stored } = fixtureRoute();
  let calls = 0;
  t.mock.method(global, 'fetch', async (input, options) => {
    if (input === 'data:,') return new Response('');
    calls++;
    const outgoing = input instanceof Request ? input : new Request(String(input), options);
    assert.equal(outgoing.url, 'https://fixture.invalid/v1/images/edits');
    const body = await outgoing.formData();
    const prompt = body.get('prompt');
    assert.equal(body.get('size'), '2048x1152');
    assert.match(prompt, /多机位九宫格/);
    assert.match(prompt, /1\. 极远景/);
    assert.match(prompt, /4\. 中近景/);
    assert.match(prompt, /9\. 高角度镜头/);
    assert.match(prompt, /第 1 张参考图对应 @image3/);
    assert.match(prompt, /第 2 张参考图对应 @image1/);
    assert.match(prompt, /猫咪，@image3 是正面，@image1 是背面/);
    return Response.json({ data: [{ b64_json: Buffer.from('grid').toString('base64') }] });
  });
  const response = await POST(request(1, true, 'multi-angle-grid'));
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
  assert.equal(stored.length, 1);
  assert.equal((await POST(request(1, true, 'multi-angle-grid', undefined, '9:16'))).status, 400);
  assert.equal(calls, 1);
  assert.equal(stored.length, 1);
});

for (const [presetId, inputPrompt, expectedSkill] of [
  ['character-three-view', '人物设定不要改，@image3 是人物正面参考，@image1 是人物侧面参考', /专业级角色三视图设定参考图/],
  ['product-three-view', '产品结构保持一致，@image3 是产品正面参考，@image1 是产品侧面参考', /Product Design Sheet \/ Orthographic Turnaround/],
]) {
  test(`${presetId} is validated and prepends its fixed Skill before provider submission`, async (t) => {
    const { POST, stored } = fixtureRoute();
    t.mock.method(global, 'fetch', async (input, options) => {
      if (input === 'data:,') return new Response('');
      const outgoing = input instanceof Request ? input : new Request(String(input), options);
      const body = await outgoing.formData();
      assert.match(body.get('prompt'), expectedSkill);
      assert.equal(body.get('size'), '2048x1152');
      assert.match(body.get('prompt'), /产品结构保持一致|人物设定不要改/);
      assert.match(body.get('prompt'), /第 1 张参考图对应 @image3/);
      return Response.json({ data: [{ b64_json: Buffer.from('sheet').toString('base64') }] });
    });
    const response = await POST(request(1, true, presetId, inputPrompt));
    assert.equal(response.status, 200);
    assert.equal(stored.length, 1);
    const invalidRatio = await POST(request(1, true, presetId, inputPrompt, '9:16'));
    assert.equal(invalidRatio.status, 400);
    assert.equal(stored.length, 1);
  });
}

test('invalid counts are rejected before provider submission or output storage', async (t) => {
  const { POST, stored } = fixtureRoute();
  const fetch = t.mock.method(global, 'fetch', async () => { throw new Error('must not submit'); });
  for (const count of [0, -1, 11, 1.5, 'three', '', Infinity]) {
    assert.equal((await POST(request(count))).status, 400, `reject ${count}`);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(stored.length, 0);
});

test('partial output is preserved and a failed SDK request is never automatically retried', async (t) => {
  const provider = loader()(path.join(root, 'src/features/image-generation/providers/openai/openai-image-provider.ts')).openAIImageProvider;
  let calls = 0;
  let fail = false;
  t.mock.method(global, 'fetch', async () => {
    calls++;
    return fail ? Response.json({ error: { message: 'fixture unavailable' } }, { status: 503 })
      : Response.json({ data: [{ b64_json: 'Zmlyc3Q=' }, { b64_json: 'c2Vjb25k' }] });
  });
  const input = { prompt: 'scene', count: 3, aspectRatio: '9:16', size: '2K', model: 'gpt-image-2' };
  const output = await provider.generate(input, credentials);
  assert.equal(output.length, 2);
  assert.equal(calls, 1);
  fail = true;
  await assert.rejects(provider.generate(input, credentials));
  assert.equal(calls, 2);
});
