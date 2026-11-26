const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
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
const { prepareImageDownload, saveImageDownload } = load(path.join(root, 'src/features/image-generation/download.ts'));
const { createZip } = load(path.join(root, 'src/lib/zip.ts'));
const image = (i) => ({ kind: 'image', mimeType: 'image/png', name: '边牧.png', url: `https://assets.example/image${i}.png`, storageUrl: `https://assets.example/image${i}.png` });
function unzip(bytes) {
  return JSON.parse(execFileSync('python3', ['-c', 'import sys,io,zipfile,json,base64\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nassert z.testzip() is None\nprint(json.dumps([{ "name": i.filename, "bytes": base64.b64encode(z.read(i)).decode(), "compression": i.compress_type } for i in z.infolist()]))'], { input: bytes, encoding: 'utf8' }));
}

test('all three original images download in one valid ZIP with stable order and unique UTF-8 names', async (t) => {
  const requests = [];
  const data = [Buffer.from([0, 255, 5, 80]), Buffer.from('second original image'), Buffer.from('third original image')];
  t.mock.method(global, 'fetch', async (url) => {
    const index = requests.length;
    requests.push(url);
    return new Response(data[index]);
  });
  const result = await prepareImageDownload([image(1), image(2), image(3)], 'V1 · 边牧与场景');
  assert.deepEqual(requests, [1, 2, 3].map((i) => `/api/storage/read?url=${encodeURIComponent(image(i).storageUrl)}`));
  assert.equal(result.fileName, 'V1 · 边牧与场景-3张.zip');
  assert.equal(result.blob.type, 'application/zip');
  const entries = unzip(Buffer.from(await result.blob.arrayBuffer()));
  assert.deepEqual(entries.map((entry) => entry.name), ['01-边牧.png', '02-边牧.png', '03-边牧.png']);
  assert.deepEqual(entries.map((entry) => entry.bytes), data.map((bytes) => bytes.toString('base64')));
  assert.ok(entries.every((entry) => entry.compression === 0), 'PNG bytes are stored without recompression');
});

test('single and legacy image nodes keep downloading the original image file directly', async (t) => {
  const bytes = Buffer.from('original png');
  t.mock.method(global, 'fetch', async () => new Response(bytes));
  const result = await prepareImageDownload([image(1)], 'single');
  assert.equal(result.fileName, '边牧.png');
  assert.equal(result.blob.type, 'image/png');
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()), bytes);
});

test('a failed image read never produces an incomplete download and cancellation stops before fetching', async (t) => {
  const requests = [];
  t.mock.method(global, 'fetch', async (url) => { requests.push(url); return new Response('fixture', { status: url.includes('image2') ? 503 : 200 }); });
  await assert.rejects(prepareImageDownload([image(1), image(2), image(3)], 'fixture'), /无法下载第 2 张图片/);
  const before = requests.length;
  await assert.rejects(prepareImageDownload([image(1)], 'fixture', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(requests.length, before);
  await assert.rejects(prepareImageDownload([], 'fixture'), /没有可下载/);
});

test('unsafe filenames cannot become archive directories, and download triggers one file with deferred URL cleanup', async (t) => {
  t.mock.method(global, 'fetch', async () => new Response('image bytes'));
  const result = await prepareImageDownload([{ ...image(1), name: '../../dog.png' }, { ...image(2), name: 'dog.png' }], 'a/b');
  const entries = unzip(Buffer.from(await result.blob.arrayBuffer()));
  assert.ok(entries.every((entry) => !/[\\/]/.test(entry.name)));
  assert.equal(result.fileName, 'a-b-2张.zip');
  let clicks = 0;
  let removed = false;
  let cleanup;
  const link = { click() { clicks++; }, remove() { removed = true; } };
  const originalDocument = global.document;
  global.document = { createElement: () => link, body: { appendChild: () => {} } };
  t.after(() => { if (originalDocument === undefined) delete global.document; else global.document = originalDocument; });
  t.mock.method(URL, 'createObjectURL', () => 'blob:zip-fixture');
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
  t.mock.method(global, 'setTimeout', (callback) => { cleanup = callback; });
  saveImageDownload(result);
  assert.equal(clicks, 1);
  assert.equal(link.download, result.fileName);
  assert.equal(link.href, 'blob:zip-fixture');
  assert.equal(removed, true);
  assert.equal(revoke.mock.callCount(), 0);
  cleanup();
  assert.equal(revoke.mock.callCount(), 1);
});

test('ZIP generation preserves empty files and binary bytes, and observes an aborted signal', async () => {
  const result = await createZip([{ name: 'empty.png', bytes: new Uint8Array() }, { name: 'binary.png', bytes: new Uint8Array([0, 128, 255]) }]);
  const entries = unzip(Buffer.from(await result.arrayBuffer()));
  assert.deepEqual(entries.map((entry) => entry.bytes), ['', 'AID/']);
  await assert.rejects(createZip([{ name: 'file', bytes: new Uint8Array(10) }], AbortSignal.abort()), { name: 'AbortError' });
});
