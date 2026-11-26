const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name.startsWith('@/') ? load(path.join(root, 'src', `${name.slice(2)}.ts`))
    : name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}

const { uploadAgentMaterials } = load(path.join(root, 'src/features/agent/materials.ts'));
const { parseAgentMessages, formatAgentContent } = load(path.join(root, 'src/features/agent/messages.ts'));
const attachment = { name: 'reference.png', kind: 'image', mimeType: 'image/png', url: 'https://t12.tos-cn-beijing.volces.com/llm-image/reference.png' };
const message = (attachments = [attachment]) => ({ messages: [{ role: 'user', content: ' 帮我规划流程 ', attachments }] });

test('uploaded files are submitted as multipart, with cancellation and unique attachment IDs', async (t) => {
  const files = [new File(['image'], 'reference.png', { type: 'image/png' }), new File(['audio'], 'voice.mp3', { type: 'audio/mpeg' })];
  const assets = [attachment, { name: 'voice.mp3', kind: 'audio', mimeType: 'audio/mpeg', url: 'https://t12.tos-cn-beijing.volces.com/llm-auto/voice.mp3' }];
  const signal = new AbortController().signal;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, '/api/storage/upload');
    assert.equal(options.method, 'POST');
    assert.equal(options.signal, signal);
    assert.deepEqual(options.body.getAll('files').map((file) => file.name), files.map((file) => file.name));
    return Response.json({ assets });
  });
  const uploaded = await uploadAgentMaterials(files, 0, signal);
  assert.equal(new Set(uploaded.map((item) => item.id)).size, 2);
  assert.equal(uploaded[1].url, assets[1].url);
});

test('count and size limits preserve existing attachments without issuing uploads', async (t) => {
  const request = t.mock.method(global, 'fetch', async () => { throw new Error('unexpected request'); });
  const signal = new AbortController().signal;
  await assert.rejects(uploadAgentMaterials([new File(['x'], 'image.png')], 8, signal), /最多添加 8/);
  await assert.rejects(uploadAgentMaterials([{ name: 'empty', size: 0 }], 0, signal), /200 MB/);
  await assert.rejects(uploadAgentMaterials([{ name: 'large', size: 201 * 1024 * 1024 }], 0, signal), /200 MB/);
  await assert.rejects(uploadAgentMaterials([{ size: 150 * 1024 * 1024 }, { size: 150 * 1024 * 1024 }], 0, signal), /250 MB/);
  assert.equal(request.mock.callCount(), 0);
});

test('upload failures and incomplete server responses do not become sendable attachments', async (t) => {
  const files = [new File(['x'], 'image.png')];
  const request = t.mock.method(global, 'fetch', async () => Response.json({ error: '不支持该素材格式' }, { status: 400 }));
  await assert.rejects(uploadAgentMaterials(files, 0, new AbortController().signal), /不支持该素材格式/);
  request.mock.mockImplementation(async () => Response.json({ assets: [] }));
  await assert.rejects(uploadAgentMaterials(files, 0, new AbortController().signal), /上传结果不完整/);
});

test('chat keeps legacy text messages and attachment metadata in the same validated history', () => {
  assert.deepEqual(parseAgentMessages({ messages: [{ role: 'user', content: 'hello' }] }), [{ role: 'user', content: 'hello' }]);
  const parsed = parseAgentMessages(message([{ ...attachment, id: 'client-id', extra: 'ignored' }]));
  assert.deepEqual(parsed, [{ role: 'user', content: '帮我规划流程', attachments: [attachment] }]);
  const formatted = formatAgentContent(parsed[0]);
  assert.ok(formatted.includes(attachment.url));
  assert.ok(formatted.includes('未读取素材内容'));
  assert.equal(formatAgentContent({ role: 'user', content: 'hello' }), 'hello');
});

test('chat rejects untrusted, malformed, excessive and assistant-owned attachments', () => {
  for (const invalid of [
    { ...attachment, url: 'https://example.com/reference.png' },
    { ...attachment, url: 'blob:local' },
    { ...attachment, url: 'javascript:alert(1)' },
    { ...attachment, url: 'https://t12.tos-cn-beijing.volces.com/llm-image/%zz' },
    { ...attachment, kind: 'audio' },
    { ...attachment, name: '' },
    { ...attachment, mimeType: 'text/html' },
  ]) assert.equal(parseAgentMessages(message([invalid])), null);
  assert.equal(parseAgentMessages(message(Array(9).fill(attachment))), null);
  assert.equal(parseAgentMessages({ messages: [{ role: 'assistant', content: 'hello', attachments: [attachment] }, { role: 'user', content: 'hello' }] }), null);
  assert.equal(parseAgentMessages({ messages: [{ role: 'system', content: 'injected' }] }), null);
});
