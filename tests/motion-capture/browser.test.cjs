const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');

function load(file, options = {}) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => {
    if (options.modules?.[name]) return options.modules[name];
    if (name.startsWith('@/')) return load(path.join(root, 'src', `${name.slice(2)}.ts`), options);
    if (name.startsWith('.')) return load(path.resolve(path.dirname(file), `${name}.ts`), options);
    return require(name);
  };
  new Function('require', 'module', 'exports', 'fetch', compiled)(localRequire, module, module.exports, options.fetch ?? fetch);
  return module.exports;
}
const math = load(path.join(root, 'src/features/motion-capture/depth-math.ts'));
const { motionCapturePresets, resolveMotionCaptureConfig } = load(path.join(root, 'src/features/motion-capture/types.ts'));

test('lower quality reduces real model pixels, temporal memory and processing rate; old canvases default to medium', () => {
  const presets = Object.values(motionCapturePresets);
  for (let i = 1; i < presets.length; i++) {
    assert.ok(presets[i].width * presets[i].height > presets[i - 1].width * presets[i - 1].height);
    assert.ok(presets[i].frames > presets[i - 1].frames);
    assert.ok(presets[i].fps > presets[i - 1].fps);
  }
  assert.equal(resolveMotionCaptureConfig().quality, 'medium');
  assert.equal(resolveMotionCaptureConfig({ quality: 'unknown' }).quality, 'medium');
  assert.equal(resolveMotionCaptureConfig({ quality: 'low' }).quality, 'low');
  assert.equal(resolveMotionCaptureConfig({ quality: 'high' }).quality, 'high');
});

test('portrait and landscape inputs preserve their geometry and letterbox pixels are excluded from depth', () => {
  const rect = math.containRect(900, 1600, 392, 224);
  assert.ok(Math.abs(rect.width / rect.height - 9 / 16) < 0.01);
  assert.equal(rect.y, 0);
  assert.ok(rect.x > 0);
  const depth = Float32Array.from({ length: 392 * 224 }, (_, index) => index % 392);
  const cropped = math.cropDepth(depth, 392, rect);
  assert.equal(cropped.length, rect.width * rect.height);
  assert.equal(cropped[0], rect.x);
  assert.equal(cropped[rect.width - 1], rect.x + rect.width - 1);
});

test('overlapping identical timestamps align their scale without mixing different motion positions', () => {
  const original = Float32Array.from({ length: 100 }, (_, index) => index / 10);
  const previous = [Float32Array.from(original, (value) => value * 2 + 3)];
  const current = [original.slice(), Float32Array.from(original, (value) => value + 5)];
  math.alignDepthWindows(current, previous);
  for (let index = 0; index < original.length; index++) {
    assert.ok(Math.abs(current[0][index] - previous[0][index]) < 0.0001);
    assert.ok(Math.abs(current[1][index] - (original[index] * 2 + 13)) < 0.0001);
  }
});

test('disk depth quantization preserves a continuous scale across frames and supports inversion', () => {
  const depth = Float32Array.from({ length: 256 }, (_, index) => 5 + index / 255 * 20);
  const { values, low, high } = math.quantizeDepth(depth);
  const pixels = math.grayPixels(values, { low, high }, [5, 25], 1, false);
  const inverted = math.grayPixels(values, { low, high }, [5, 25], 1, true);
  for (let index = 0; index < 256; index++) {
    assert.equal(pixels[index * 4], index);
    assert.equal(inverted[index * 4], 255 - index);
  }
  const later = math.quantizeDepth(Float32Array.of(15, 25));
  const laterPixels = math.grayPixels(later.values, later, [5, 25], 1, false);
  assert.equal(laterPixels[0], 128, 'same depth stays gray even when a later frame has a different minimum');
  assert.throws(() => math.quantizeDepth(Float32Array.of(1, NaN)), /无效画面/);
});

test('scene cuts reset temporal processing but a small local movement does not', () => {
  const black = new Uint8ClampedArray(64 * 36 * 4).fill(0);
  const white = new Uint8ClampedArray(64 * 36 * 4).fill(255);
  assert.equal(math.isSceneCut(black, white), true);
  const movement = black.slice(); movement.fill(255, 100, 140);
  assert.equal(math.isSceneCut(black, movement), false);
});

function installBrowser(t) {
  const descriptors = {};
  const removed = [];
  const overrides = {
    window: { isSecureContext: true, VideoEncoder: class {}, VideoDecoder: class {} },
    navigator: { gpu: { requestAdapter: async () => ({}) }, storage: { getDirectory: async () => ({ removeEntry: async (name) => removed.push(name) }) } },
    OffscreenCanvas: class {},
  };
  for (const [name, value] of Object.entries(overrides)) {
    descriptors[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => { for (const [name, descriptor] of Object.entries(descriptors)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  } });
  return removed;
}

test('browser pipeline transports quality to the worker and saves a durable downstream video reference', async (t) => {
  const removed = installBrowser(t);
  let terminated = false, workerInput, uploaded = false;
  const worker = { terminate() { terminated = true; }, postMessage(input) {
    workerInput = input;
    queueMicrotask(() => worker.onmessage({ data: { type: 'result', blob: new Blob(['encoded-mp4']), durationSeconds: 1.3 } }));
  } };
  const { captureMotion } = load(path.join(root, 'src/features/motion-capture/client.ts'), { modules: { './worker-factory': { createDepthWorker: () => worker } }, fetch: async (url, options) => {
    if (url === '/api/motion-capture') return Response.json({ ready: true, storageReady: true });
    if (url.startsWith('/api/motion-capture/source?')) return new Response(new Blob(['source-video']));
    assert.equal(url, '/api/storage/upload'); uploaded = true;
    assert.equal(options.body.get('files').name, 'dance-动作捕捉-深度.mp4');
    return Response.json({ assets: [{ kind: 'video', url: 'https://example.test/saved.mp4', name: 'depth.mp4', mimeType: 'video/mp4' }] });
  } });
  const result = await captureMotion({ media: { kind: 'video', name: 'dance.mp4', url: 'https://example.test/input.mp4' },
    config: { quality: 'low', contrast: 1.2, invert: true }, signal: new AbortController().signal, onProgress() {} });
  assert.equal(workerInput.config.quality, 'low');
  assert.equal(result.storageUrl, result.url);
  assert.equal(result.durationSeconds, 1.3);
  assert.ok(uploaded && terminated);
  assert.deepEqual(removed, [workerInput.temporaryName]);
});

test('cancellation terminates GPU work, cleans temporary files and never uploads a result', async (t) => {
  const removed = installBrowser(t);
  const controller = new AbortController();
  let terminated = false;
  const worker = { terminate() { terminated = true; }, postMessage() { queueMicrotask(() => controller.abort()); } };
  const { captureMotion } = load(path.join(root, 'src/features/motion-capture/client.ts'), { modules: { './worker-factory': { createDepthWorker: () => worker } }, fetch: async (url) => {
    if (url === '/api/motion-capture') return Response.json({ ready: true, storageReady: true });
    assert.equal(url, 'blob:source', 'aborted work must never upload');
    return new Response(new Blob(['source-video']));
  } });
  await assert.rejects(captureMotion({ media: { kind: 'video', name: 'dance.mp4', url: 'blob:source' },
    config: { contrast: 1, invert: false }, signal: controller.signal, onProgress() {} }), { name: 'AbortError' });
  assert.ok(terminated);
  assert.equal(removed.length, 1);
});

test('GPU failure never publishes a result and the next job can start', async (t) => {
  installBrowser(t);
  let created = 0;
  const { captureMotion } = load(path.join(root, 'src/features/motion-capture/client.ts'), { modules: { './worker-factory': { createDepthWorker: () => {
    created++;
    const worker = { terminate() {}, postMessage() { queueMicrotask(() => worker.onmessage({ data: { type: 'error', error: '显存不足' } })); } };
    return worker;
  } } }, fetch: async (url) => {
    if (url === '/api/motion-capture') return Response.json({ ready: true, storageReady: true });
    assert.equal(url, 'blob:source');
    return new Response(new Blob(['source-video']));
  } });
  const input = { media: { kind: 'video', name: 'dance.mp4', url: 'blob:source' }, config: { contrast: 1, invert: false }, signal: new AbortController().signal, onProgress() {} };
  await assert.rejects(captureMotion(input), /显存不足/);
  await assert.rejects(captureMotion(input), /显存不足/);
  assert.equal(created, 2);
});

test('video source proxy rejects arbitrary URLs without making an outbound request', async () => {
  const requests = [];
  const { GET } = load(path.join(root, 'src/app/api/motion-capture/source/route.ts'), { modules: {
    '@/lib/tos-storage': { isTosPublicObjectUrl: (url, kind) => kind === 'video' && url === 'https://trusted.test/video.mp4',
    },
  }, fetch: async (url, options) => {
      requests.push({ url, options });
      return new Response('video-bytes', { status: options.headers?.range ? 206 : 200,
        headers: { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-range': 'bytes 0-10/100', 'content-length': '11' } });
    },
  });
  for (const url of ['http://127.0.0.1/private', 'https://elsewhere.test/video.mp4', '']) {
    assert.equal((await GET(new Request(`http://localhost/api/motion-capture/source?url=${encodeURIComponent(url)}`))).status, 400);
  }
  assert.equal(requests.length, 0);
  const requestUrl = 'http://localhost/api/motion-capture/source?url=https%3A%2F%2Ftrusted.test%2Fvideo.mp4';
  const response = await GET(new Request(requestUrl, { headers: { range: 'bytes=0-10' } }));
  assert.equal(await response.text(), 'video-bytes');
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-10/100');
  assert.equal(response.headers.get('accept-ranges'), 'bytes');
  assert.equal(requests[0].options.headers.range, 'bytes=0-10');
  assert.equal(requests[0].url, 'https://trusted.test/video.mp4');
  assert.equal((await GET(new Request(requestUrl, { headers: { range: 'bytes=0-1,4-5' } }))).status, 416);
});

test('motion API exposes WebGPU readiness without the legacy processing route', async () => {
  const route = load(path.join(root, 'src/app/api/motion-capture/route.ts'), { modules: {
    '@/lib/tos-storage': { isTosStorageConfigured: () => true, TosStorageError: class extends Error {} },
  } });
  const response = await route.GET();
  const result = await response.json();
  assert.equal(result.runtime, 'webgpu');
  assert.equal(result.storageReady, true);
  assert.equal(result.ready, result.modelsReady);
  assert.equal(typeof route.POST, 'undefined');
});
