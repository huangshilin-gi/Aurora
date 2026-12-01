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
function fixtureImageService() {
  const provider = loader()(path.join(root, 'src/features/image-generation/providers/openai/openai-image-provider.ts')).openAIImageProvider;
  const { applyImagePresetSkill } = loader()(path.join(root, 'src/features/image-generation/preset-skills.ts'));
  class ServiceError extends Error {}
  return {
    ImageGenerationServiceError: ServiceError,
    generateImage: async (input) => provider.generate(await applyImagePresetSkill(input), credentials),
  };
}

function fixtureRoute(service = fixtureImageService()) {
  const stored = [];
  class StorageError extends Error {}
  const load = loader({
    '@/features/image-generation/service': service,
    '@/lib/tos-storage': { isTosStorageConfigured: () => true, TosStorageError: StorageError,
      uploadToTos: async (input) => { stored.push(input); return { url: `https://assets.example/${input.fileName}` }; } },
  });
  return { ...load(path.join(root, 'src/app/api/image/generate/route.ts')), stored };
}
function request(count, withReferences = false, imagePresetId, promptOverride, aspectRatioOverride, model = credentials.model) {
  const form = new FormData();
  const prompt = promptOverride ?? (imagePresetId ? '猫咪，@image3 是正面，@image1 是背面' : withReferences ? '@image3 场景中放入 @image1 边牧，生成3张真实场景图片' : '生成真实场景图片');
  const referenceNames = withReferences ? [...prompt.matchAll(/@([\p{L}\p{N}_-]{1,32})/gu)].map((match) => match[1]) : [];
  form.set('prompt', prompt);
  form.set('aspectRatio', aspectRatioOverride ?? (imagePresetId ? '16:9' : '9:16'));
  form.set('size', '2K');
  form.set('model', model);
  if (imagePresetId) form.set('imagePresetId', imagePresetId);
  if (count !== undefined) form.set('count', String(count));
  form.set('referenceNames', JSON.stringify(referenceNames));
  form.set('referenceUrls', JSON.stringify(referenceNames.map(() => null)));
  referenceNames.forEach((_, index) => {
    const fileName = index === 0 ? 'scene.png' : index === 1 ? 'dog.png' : `reference-${index + 1}.png`;
    form.append('images', new Blob([png], { type: 'image/png' }), fileName);
  });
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

test('multi-angle preset sends its fixed layout followed by the verbatim user prompt', async (t) => {
  const { POST, stored } = fixtureRoute();
  let calls = 0;
  t.mock.method(global, 'fetch', async (input, options) => {
    if (input === 'data:,') return new Response('');
    calls++;
    const outgoing = input instanceof Request ? input : new Request(String(input), options);
    assert.equal(outgoing.url, 'https://fixture.invalid/v1/images/edits');
    const body = await outgoing.formData();
    const prompt = body.get('prompt').replaceAll('\r\n', '\n');
    assert.equal(body.get('size'), '2048x1152');
    assert.match(prompt, /多机位九宫格/);
    assert.match(prompt, /1\. 极远景/);
    assert.match(prompt, /4\. 中近景/);
    assert.match(prompt, /9\. 高角度镜头/);
    assert.match(prompt, /第 1 张参考图对应 @image3/);
    assert.match(prompt, /第 2 张参考图对应 @image1/);
    assert.ok(prompt.includes('### 用户提示词\n猫咪，@image3 是正面，@image1 是背面'));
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
  ['face-three-view', '以 @image3 为人像唯一参考，保持同一身份与发型', /高级影棚人像测试三联图/],
  ['product-three-view', '产品结构保持一致，@image3 是产品正面参考，@image1 是产品侧面参考', /Product Design Sheet \/ Orthographic Turnaround/],
]) {
  test(`${presetId} is validated and keeps the user prompt separate from its Skill`, async () => {
    let preparedInput;
    const { applyImagePresetSkill } = loader()(path.join(root, 'src/features/image-generation/preset-skills.ts'));
    const service = {
      ImageGenerationServiceError: class extends Error {},
      generateImage: async (input) => {
        preparedInput = await applyImagePresetSkill(input);
        return [{ mimeType: 'image/png', base64: Buffer.from('sheet').toString('base64') }];
      },
    };
    const { POST, stored } = fixtureRoute(service);
    const response = await POST(request(1, true, presetId, inputPrompt));
    assert.equal(response.status, 200);
    assert.equal(stored.length, 1);
    assert.match(preparedInput.prompt, expectedSkill);
    assert.equal(preparedInput.aspectRatio, '16:9');
    assert.ok(preparedInput.prompt.includes(`用户的额外要求：${inputPrompt}`));
    assert.deepEqual(preparedInput.references.map(({ referenceName }) => referenceName),
      [...inputPrompt.matchAll(/@([\p{L}\p{N}_-]{1,32})/gu)].map((match) => match[1]));
    const invalidRatio = await POST(request(1, true, presetId, inputPrompt, '9:16'));
    assert.equal(invalidRatio.status, 400);
    assert.equal(stored.length, 1);
  });
}

test('scene top view sends one fixed Skill and preserves the selected aspect ratio', async (t) => {
  const { POST, stored } = fixtureRoute();
  const description = '@image3 参考房间布局，@image1 补充家具细节';
  t.mock.method(global, 'fetch', async (input, options) => {
    if (input === 'data:,') return new Response('');
    const outgoing = input instanceof Request ? input : new Request(String(input), options);
    assert.equal(outgoing.url, 'https://fixture.invalid/v1/images/edits');
    const body = await outgoing.formData();
    const prompt = body.get('prompt').replaceAll('\r\n', '\n');
    assert.equal(body.get('size'), '1152x2048');
    assert.ok(prompt.includes('完整呈现整个场景边界与空间结构'));
    assert.ok(prompt.includes('90度正上方垂直俯视图，房间平面布局图'));
    assert.ok(prompt.includes(`### 用户提示词\n${description}`));
    assert.match(prompt, /第 1 张参考图对应 @image3[\s\S]*第 2 张参考图对应 @image1/);
    return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] });
  });

  const response = await POST(request(1, true, 'scene-top-view', description, '9:16'));
  assert.equal(response.status, 200);
  assert.equal(stored.length, 1);
});

test('continuous storyboard sends the complete skill and verbatim user section without prompt optimization', async (t) => {
  const description = '人物用 @image3，地点参考 @image1。\n她在亭中给池鱼喂食，手里的碗落入水中。\n\n用 2 行 × 2 列排 4 帧，固定机位，保留编号。';
  const skill = readFileSync(path.join(root, 'src/all-skills/continuous-storyboard.md'), 'utf8').trim();
  const { POST, stored } = fixtureRoute();
  const fetch = t.mock.method(global, 'fetch', async (input, options) => {
    if (input === 'data:,') return new Response('');
    const outgoing = new Request(input, options);
    assert.equal(outgoing.url, 'https://fixture.invalid/v1/images/edits');
    const body = await outgoing.formData();
    const prompt = body.get('prompt').replaceAll('\r\n', '\n');
    assert.equal(body.get('size'), '1152x2048');
    assert.equal(body.get('n'), '3');
    assert.match(prompt, /整图比例 9:16，分辨率 2K，输出 3 张图/);
    assert.deepEqual(body.getAll('image[]').map((image) => image.name), ['scene.png', 'dog.png']);
    assert.ok(prompt.includes(skill.replace('{USER_EXTRA}', description)));
    assert.equal(prompt.includes('{USER_EXTRA}'), false);
    assert.match(prompt, /人物三视图或设定图用于锁定同一人物[\s\S]*场景参考图用于锁定环境和空间布局/);
    assert.match(prompt, /按用户描述的剧情与动作顺序生成静态连续分镜[\s\S]*整图张数、比例和分辨率以面板设置为准/);
    assert.match(prompt, /首帧建立整组分镜的空间布局[\s\S]*造型、材质和相对位置[\s\S]*回到宽景时/);
    assert.match(prompt, /道具在首度出现时确定形状、尺寸、颜色、纹样和材质[\s\S]*按同一条路径表现事件先后/);
    assert.match(prompt, /五官、脸型、发型、年龄、体态/);
    assert.match(prompt, /180° 轴线[\s\S]*30° 法则[\s\S]*固定机位或连续运镜/);
    assert.match(prompt, /动作接续[\s\S]*透视渐变/);
    assert.match(prompt, /中央安全区[\s\S]*未指定焦段时，统一采用 50mm[\s\S]*8K 级细节、HDR[\s\S]*PBR 材质/);
    assert.match(prompt, /以下默认值逐项补齐用户未指定的规格[\s\S]*默认采用 2 行 × 3 列/);
    assert.match(prompt, /第 1 张参考图对应 @image3[\s\S]*第 2 张参考图对应 @image1/);
    return Response.json({ data: Array.from({ length: 3 }, () => ({ b64_json: Buffer.from(png).toString('base64') })) });
  });

  const preset = 'continuous-storyboard';
  assert.equal((await POST(request(1, false, preset, '让镜头缓慢推进'))).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  const response = await POST(request(3, true, preset, description, '9:16'));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).images.length, 3);
  assert.equal(stored.length, 3);
});

test('continuous storyboard includes six ordered cells when the user omits the layout', async (t) => {
  const description = '以 @image3 为人物，场景是宫苑。让 @image1 从碗边聚拢过来。';
  const { POST, stored } = fixtureRoute();
  t.mock.method(global, 'fetch', async (input, options) => {
    if (input === 'data:,') return new Response('');
    const outgoing = new Request(input, options);
    assert.equal(outgoing.url, 'https://fixture.invalid/v1/images/edits');
    const body = await outgoing.formData();
    assert.equal(body.get('n'), '1');
    const prompt = body.get('prompt');
    assert.match(prompt, /网格铺满整图，各格等大、对齐且互不覆盖[\s\S]*禁止跨格主图、叠放的小图、画中画[\s\S]*近景和特写也各占一个完整画格/);
    assert.match(prompt, /输出静态分镜图片[\s\S]*各格按时间顺序排列/);
    assert.match(prompt, /未指定布局和帧数时，等间隔取 6 帧[\s\S]*2 行 × 3 列[\s\S]*第一行从左到右是帧 1 \/ 2 \/ 3，第二行是帧 4 \/ 5 \/ 6/);
    assert.match(prompt, /按用户叙述的先后顺序把每个关键动作分配到画格中/);
    assert.ok(prompt.includes(description));
    return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] });
  });

  assert.equal((await POST(request(1, true, 'continuous-storyboard', description))).status, 200);
  assert.equal(stored.length, 1);
});

test('invalid counts are rejected before provider submission or output storage', async (t) => {
  const { POST, stored } = fixtureRoute();
  const fetch = t.mock.method(global, 'fetch', async () => { throw new Error('must not submit'); });
  for (const count of [0, -1, 11, 1.5, 'three', '', Infinity]) {
    assert.equal((await POST(request(count))).status, 400, `reject ${count}`);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(stored.length, 0);
});

test('GPT fills only missing outputs and preserves valid images if a supplemental call fails', async (t) => {
  const provider = loader()(path.join(root, 'src/features/image-generation/providers/openai/openai-image-provider.ts')).openAIImageProvider;
  const counts = [];
  let failBatch = false;
  t.mock.method(global, 'fetch', async (url, options) => {
    const { n } = JSON.parse(options.body);
    counts.push(n);
    if (failBatch || counts.length === 3) return Response.json({ error: { message: 'fixture unavailable' } }, { status: 503 });
    return Response.json({ data: [{ b64_json: n === 3 ? 'Zmlyc3Q=' : 'c2Vjb25k' }] });
  });
  const input = { prompt: 'scene', count: 3, aspectRatio: '9:16', size: '2K', model: 'gpt-image-2' };
  const output = await provider.generate(input, credentials);
  assert.deepEqual(output.map((image) => image.base64), ['Zmlyc3Q=', 'c2Vjb25k']);
  assert.deepEqual(counts, [3, 1, 1]);
  failBatch = true;
  await assert.rejects(provider.generate(input, credentials));
  assert.deepEqual(counts, [3, 1, 1, 3]);
});

test('an explicit provider error for an image preserves the other results without another generation call', async (t) => {
  const provider = loader()(path.join(root, 'src/features/image-generation/providers/openai/openai-image-provider.ts')).openAIImageProvider;
  const fetch = t.mock.method(global, 'fetch', async () => Response.json({ data: [
    { b64_json: 'Zmlyc3Q=' }, { error: { code: 'fixture-rejected' } },
  ] }));
  const output = await provider.generate({ prompt: 'scene', count: 3, aspectRatio: '9:16', size: '2K', model: 'gpt-image-2' }, credentials);
  assert.equal(output.length, 1);
  assert.equal(fetch.mock.callCount(), 1);
});

const seedreamModel = 'doubao-seedream-4-0-20260415';

function setImageEnv(t, overrides) {
  const original = process.env;
  process.env = { ...original, ...overrides };
  t.after(() => { process.env = original; });
}

test('Seedream is selectable alongside GPT and stores the images returned by Ark', async (t) => {
  setImageEnv(t, {
    ARK_API_KEY: 'fixture-ark-key', ARK_BASE_URL: '', IMAGE_PROVIDER: 'openai', IMAGE_API_KEY: 'fixture-openai-key',
  });
  let calls = 0;
  t.mock.method(global, 'fetch', async (input, options) => {
    const outgoing = new Request(input, options);
    if (outgoing.url === 'https://assets.example/ark-image.jpg') {
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
    }
    calls++;
    assert.equal(outgoing.url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations');
    assert.equal(outgoing.headers.get('authorization'), 'Bearer fixture-ark-key');
    const body = await outgoing.json();
    assert.equal(body.model, seedreamModel);
    assert.equal(body.response_format, 'url');
    assert.equal(body.watermark, true);
    assert.equal(body.n, undefined);
    if (calls === 1) {
      assert.equal(body.size, '2880x1440');
      assert.equal(body.sequential_image_generation, 'disabled');
      assert.equal(body.image, undefined);
    } else if (calls === 2) {
      assert.equal(body.size, '1600x2848');
      assert.equal(body.sequential_image_generation, 'auto');
      assert.deepEqual(body.sequential_image_generation_options, { max_images: 3 });
      assert.match(body.prompt, /第 1 张参考图对应 @image3[\s\S]*第 2 张参考图对应 @image1[\s\S]*3 张独立图片/);
      const image = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
      assert.deepEqual(body.image, [image, image]);
    } else {
      assert.equal(body.size, '1600x2848');
      assert.equal(body.sequential_image_generation, 'disabled');
      assert.equal(body.sequential_image_generation_options, undefined);
      assert.equal(body.image.length, 2);
    }
    return Response.json({ data: [{ url: 'https://assets.example/ark-image.jpg' }] });
  });
  const load = loader();
  const configRoute = load(path.join(root, 'src/app/api/image/config/route.ts'));
  const config = await (await configRoute.GET()).json();
  assert.equal(config.model, credentials.model);
  assert.deepEqual(config.models.map(({ value }) => value), [credentials.model, seedreamModel]);
  assert.equal(JSON.stringify(config).includes('fixture-'), false);

  const service = load(path.join(root, 'src/features/image-generation/service.ts'));
  const { POST, stored } = fixtureRoute(service);
  for (const [count, withReferences, ratio] of [[1, false, '2:1'], [3, true, '9:16']]) {
    const response = await POST(request(count, withReferences, undefined, undefined, ratio, seedreamModel));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.images.length, count);
    assert.equal(result.image.mimeType, 'image/jpeg');
    assert.match(result.image.url, /\.jpg$/);
  }
  assert.equal(calls, 4);
  assert.equal(stored.length, 4);
  assert.equal(stored[0].bytes.toString('hex'), 'ffd8ff');
});

test('Seedream requires its own key and rejects batches over the total image limit', async (t) => {
  setImageEnv(t, { ARK_API_KEY: '', IMAGE_API_KEY: 'fixture-openai-key' });
  const fetch = t.mock.method(global, 'fetch', async () => { throw new Error('must not submit'); });
  const load = loader();
  const { generateImage } = load(path.join(root, 'src/features/image-generation/service.ts'));
  const input = { prompt: 'scene', count: 10, aspectRatio: '1:1', size: '2K', model: seedreamModel };
  await assert.rejects(generateImage(input), { status: 503, message: /ARK_API_KEY/ });

  process.env.ARK_API_KEY = 'fixture-ark-key';
  process.env.IMAGE_API_KEY = '';
  const { getPublicImageProviderConfig } = load(path.join(root, 'src/features/image-generation/config.ts'));
  const config = getPublicImageProviderConfig();
  assert.equal(config.model, seedreamModel);
  assert.deepEqual(config.models.map(({ value }) => value), [seedreamModel]);
  await assert.rejects(generateImage({ ...input, references: Array.from({ length: 6 }, () => ({ bytes: png })) }), {
    status: 400,
    message: /最多 15 张/,
  });
  assert.equal(fetch.mock.callCount(), 0);
});

test('Seedream supports batches without its watermark for the continuous storyboard preset', async (t) => {
  const load = loader();
  const { arkImageProvider } = load(path.join(root, 'src/features/image-generation/providers/ark/ark-image-provider.ts'));
  const { applyImagePresetSkill } = load(path.join(root, 'src/features/image-generation/preset-skills.ts'));
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url) === 'https://assets.example/storyboard.jpg') return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
    const outgoing = new Request(url, options);
    const body = await outgoing.json();
    assert.equal(body.watermark, false);
    assert.equal(body.sequential_image_generation, 'auto');
    assert.deepEqual(body.sequential_image_generation_options, { max_images: 2 });
    assert.match(body.prompt, /^输出 2 张结果图。每张结果图默认是一套完整的静态分镜网格。[\s\S]*整图比例 9:16，分辨率 2K，输出 2 张图。[\s\S]*第 1 张参考图对应 @scene/);
    assert.match(body.prompt, /### 用户提示词\n连续分镜[\s\S]*按用户描述的剧情与动作顺序生成静态连续分镜/);
    return Response.json({ data: Array.from({ length: 2 }, () => ({ url: 'https://assets.example/storyboard.jpg' })) });
  });
  const input = await applyImagePresetSkill({
    imagePresetId: 'continuous-storyboard', prompt: '连续分镜', aspectRatio: '9:16', size: '2K', count: 2, model: seedreamModel,
    references: [{ referenceName: 'scene', fileName: 'scene.png', mimeType: 'image/png', bytes: png }],
  });
  const result = await arkImageProvider.generate(input, { apiKey: 'fixture-ark-key', model: seedreamModel });
  assert.equal(result.length, 2);
});
