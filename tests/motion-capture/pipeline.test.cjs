const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');

function loadTypeScript(file) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => {
    if (name.startsWith('@/')) return loadTypeScript(path.join(root, 'src', `${name.slice(2)}.ts`));
    if (name.startsWith('.')) return loadTypeScript(path.resolve(path.dirname(file), `${name}.ts`));
    return require(name);
  };
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  return module.exports;
}

const { resolveMotionCaptureConfig } = loadTypeScript(path.join(root, 'src/features/motion-capture/types.ts'));
test('motion settings resolve saved canvas values and legacy defaults', () => {
  assert.deepEqual(resolveMotionCaptureConfig({ threshold: 0.45, background: 0.08 }), { contrast: 1, invert: false, quality: 'medium' });
  assert.deepEqual(resolveMotionCaptureConfig({ contrast: NaN, invert: 'false' }), { contrast: 1, invert: false, quality: 'medium' });
  assert.deepEqual(resolveMotionCaptureConfig({ contrast: 0.8, invert: true }), { contrast: 0.8, invert: true, quality: 'medium' });
});

test('duplicating motion and video nodes retains internal links and remaps the video reference', () => {
  const { duplicateWorkflowSelection } = loadTypeScript(path.join(root, 'src/lib/workflow-operations.ts'));
  const media = { kind: 'video', name: '动作捕捉.mp4', mimeType: 'video/mp4', url: 'https://example.com/motion.mp4', storageUrl: 'https://example.com/motion.mp4', durationSeconds: 2 };
  const nodes = [
    { id: 'motion-a', type: 'motion', position: { x: 0, y: 0 }, data: { kind: 'motion', title: '动作捕捉', body: '', accent: '', media, referenceName: '动作捕捉', motionCaptureStatus: 'processing' } },
    { id: 'video-a', type: 'video', position: { x: 500, y: 0 }, data: { kind: 'video', title: '视频生成', body: '跟随 @动作捕捉 的动作', accent: '' } },
  ];
  const result = duplicateWorkflowSelection(nodes, [{ id: 'edge', source: 'motion-a', target: 'video-a' }], nodes.map(({ id }) => id));
  assert.notEqual(result.nodes[0].data.referenceName, '动作捕捉');
  assert.equal(result.nodes[1].data.body, `跟随 @${result.nodes[0].data.referenceName} 的动作`);
  assert.equal(result.nodes[0].data.motionCaptureStatus, 'failed');
  assert.equal(result.edges[0].source, result.nodes[0].id);
});
