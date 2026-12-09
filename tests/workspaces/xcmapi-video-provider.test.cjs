const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const providerPath = path.join(root, 'src/features/video-generation/providers/xcmapi/xcmapi-video-provider.ts');
const compiled = ts.transpileModule(readFileSync(providerPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const providerModule = { exports: {} };
const tosStorageStub = { uploadToTos: async () => { throw new Error('Unexpected video upload'); } };
new Function('require', 'module', 'exports', compiled)(
  (name) => name === '@/lib/tos-storage' ? tosStorageStub : require(name),
  providerModule,
  providerModule.exports,
);

const provider = providerModule.exports.xcmapiVideoProvider;
const credentials = { apiKey: 'test-token', model: 'minimax-h3', baseUrl: 'https://gateway.example' };
const imageUrl = 'https://t12.tos-cn-beijing.volces.com/llm-image/headphones.png';
const input = {
  model: 'minimax-h3',
  prompt: '@image1 制作浅米杏色头戴耳机广告',
  duration: 4,
  aspectRatio: '9:16',
  resolution: '768p',
  mode: 'image-to-video',
  references: [{ referenceName: 'image1', fileName: 'headphones.png', mimeType: 'image/png', kind: 'image', publicUrl: imageUrl }],
};

test('XCMAPI video creation forwards selected model, settings and image URL', async (t) => {
  let request;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    request = { url: String(url), options };
    return Response.json({ id: 'task-42', status: 'queued' });
  });

  const result = await provider.createTask(input, credentials);

  assert.deepEqual(result, { id: 'task-42', status: 'queued' });
  assert.equal(request.url, 'https://gateway.example/v1/videos/generations');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Authorization, 'Bearer test-token');
  const body = JSON.parse(request.options.body);
  assert.equal(body.model, 'minimax-h3');
  assert.equal(body.prompt, input.prompt);
  assert.equal(body.duration, 4);
  assert.equal(body.ratio, '9:16');
  assert.equal(body.resolution, '768p');
  assert.deepEqual(body.images, [imageUrl]);
  assert.match(body.client_request_id, /^[0-9a-f-]{36}$/iu);
});

test('XCMAPI video failures keep HTTP status and provider details under the maintenance label', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(
    { error: { message: 'insufficient_balance' } },
    { status: 402 },
  ));

  await assert.rejects(
    provider.createTask(input, credentials),
    /中转视频生成维护中（HTTP 402）：insufficient_balance/,
  );
});
