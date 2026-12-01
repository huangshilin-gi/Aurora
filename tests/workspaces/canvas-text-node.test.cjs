const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');

function load(file) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name.startsWith('@/')
    ? load(path.join(root, 'src', `${name.slice(2)}.ts`))
    : name.startsWith('.')
      ? load(path.resolve(path.dirname(file), `${name}.ts`))
      : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  return module.exports;
}

const { describeUploadFile } = load(path.join(root, 'src/lib/storage-upload-files.ts'));
const { parseCanvas } = load(path.join(root, 'src/lib/database-records.ts'));

test('Markdown files pass upload validation and text-node attachments survive database parsing', () => {
  assert.deepEqual(describeUploadFile({ name: 'brief.md', type: 'text/markdown' }), { kind: 'file', mimeType: 'text/markdown' });
  assert.deepEqual(describeUploadFile({ name: 'brief.markdown', type: '' }), { kind: 'file', mimeType: 'text/markdown' });
  assert.equal(describeUploadFile({ name: 'brief.exe', type: 'application/octet-stream' }), null);

  const attachment = { kind: 'file', name: 'brief.md', mimeType: 'text/markdown', url: 'https://t12.tos-cn-beijing.volces.com/llm-file/brief.md' };
  const canvas = parseCanvas({
    id: '550e8400-e29b-41d4-a716-446655440000',
    title: '文本分析',
    createdAt: 1,
    updatedAt: 2,
    nodes: [{
      id: 'prompt-1',
      type: 'prompt',
      position: { x: 0, y: 0 },
      data: { kind: 'prompt', title: '文本', body: '分析素材', accent: '#fff', attachments: [attachment], analysis: '分析结果' },
    }],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    messages: [],
    agentPrompt: '',
    agentOpen: true,
  }, undefined, 'owner');

  assert.equal(canvas.nodes[0].data.attachments[0].name, 'brief.md');
  assert.equal(canvas.nodes[0].data.body, '分析素材');
  assert.equal(canvas.nodes[0].data.analysis, '分析结果');
});
