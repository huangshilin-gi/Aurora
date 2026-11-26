const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function loadMaterialImport() {
  const file = path.resolve(__dirname, '../../src/components/canvas/nodes/material/material-import.ts');
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name.startsWith('.')
    ? loadTypeScript(path.resolve(path.dirname(file), `${name}.ts`)) : require(name);
  function loadTypeScript(dependency) {
    const dependencyCompiled = ts.transpileModule(readFileSync(dependency, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const dependencyModule = { exports: {} };
    new Function('require', 'module', 'exports', dependencyCompiled)(localRequire, dependencyModule, dependencyModule.exports);
    return dependencyModule.exports;
  }
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  return module.exports;
}

test('material imports only accept media formats supported by the storage upload endpoint', () => {
  const { prepareMaterialFiles } = loadMaterialImport();
  const files = [
    new File(['image'], 'portrait.png', { type: 'image/png' }),
    new File(['video'], 'scene.mp4', { type: 'video/mp4' }),
    new File(['audio'], 'voice.m4a', { type: 'audio/mp4' }),
    new File(['document'], 'notes.pdf', { type: 'application/pdf' }),
  ];

  assert.deepEqual(prepareMaterialFiles(files).map(({ file, kind, mimeType }) => [file.name, kind, mimeType]), [
    ['portrait.png', 'image', 'image/png'],
    ['scene.mp4', 'video', 'video/mp4'],
    ['voice.m4a', 'audio', 'audio/mp4'],
  ]);
  assert.throws(() => prepareMaterialFiles([files[3]]), /请选择支持的图片、视频或音频素材/);
});

test('material imports reject API-exceeding batch counts and file sizes before uploading', () => {
  const { prepareMaterialFiles } = loadMaterialImport();
  const validFile = (name, size) => ({ name, type: 'image/png', size });

  assert.throws(() => prepareMaterialFiles(Array.from({ length: 41 }, (_, index) => validFile(`image-${index}.png`, 1))), /最多上传 40 个素材/);
  assert.throws(() => prepareMaterialFiles([validFile('large.png', 200 * 1024 * 1024 + 1)]), /不超过 200 MB/);
  assert.throws(() => prepareMaterialFiles([
    validFile('first.png', 151 * 1024 * 1024),
    validFile('second.png', 100 * 1024 * 1024),
  ]), /总大小不能超过 250 MB/);
});

test('batch material upload preserves file order and reference metadata', async () => {
  const { prepareMaterialFiles, createMaterialData, uploadMaterials } = loadMaterialImport();
  const files = [
    new File(['one'], 'first.png', { type: 'image/png' }),
    new File(['two'], 'second.png', { type: 'image/png' }),
  ];
  const usedNames = [];
  const pendingMedia = prepareMaterialFiles(files).map((material) => createMaterialData(material, `blob:${material.file.name}`, usedNames).media);
  const previousFetch = global.fetch;
  let submittedNames = [];
  global.fetch = async (_url, init) => {
    submittedNames = init.body.getAll('files').map((file) => file.name);
    return Response.json({ assets: files.map((file, index) => ({
      name: file.name,
      mimeType: file.type,
      kind: 'image',
      url: `https://storage.example/${index}`,
    })) });
  };

  try {
    const uploaded = await uploadMaterials(files, new AbortController().signal);
    assert.deepEqual(submittedNames, ['first.png', 'second.png']);
    assert.deepEqual(uploaded.map(({ name, storageUrl, uploadStatus }) => [name, storageUrl, uploadStatus]), [
      ['first.png', 'https://storage.example/0', undefined],
      ['second.png', 'https://storage.example/1', undefined],
    ]);
    assert.deepEqual(pendingMedia.map(({ name }) => name), ['first.png', 'second.png']);
  } finally {
    global.fetch = previousFetch;
  }
});
