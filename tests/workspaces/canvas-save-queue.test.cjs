const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

// Exercise the production queue without introducing a separate test bundler.
function loadTypeScript(file) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name.startsWith('.')
    ? loadTypeScript(path.resolve(path.dirname(file), `${name}.ts`)) : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  return module.exports;
}

const { CanvasSaveQueue } = loadTypeScript(path.resolve(__dirname, '../../src/features/workspaces/canvas-save-queue.ts'));
const canvas = (title) => ({ id: 'canvas-1', title, nodes: [], edges: [] });
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
};
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test('return waits for the requested edits without chasing later updates', async () => {
  const write = deferred();
  const saved = [];
  const queue = new CanvasSaveQueue(async (document) => { saved.push(document); await write.promise; });
  queue.update(canvas('点击返回时的内容'));
  const returning = queue.flush();
  queue.update(canvas('后续流式更新'));
  write.resolve();
  await returning;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, '点击返回时的内容');
  assert.equal(queue.hasChanges, true);
});

test('return during an older autosave waits for the newer requested edits', async () => {
  const writes = [];
  const queue = new CanvasSaveQueue((document) => {
    const operation = deferred();
    writes.push({ document, ...operation });
    return operation.promise;
  });
  queue.update(canvas('旧内容'));
  const autosave = queue.flush();
  queue.update(canvas('返回前的新内容'));
  let returned = false;
  const returning = queue.flush().then(() => { returned = true; });
  writes[0].resolve();
  await autosave;
  await nextTurn();
  assert.equal(returned, false);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].document.title, '返回前的新内容');
  writes[1].resolve();
  await returning;
  assert.equal(queue.hasChanges, false);
});

test('concurrent callers share one write for the same edits', async () => {
  const write = deferred();
  let count = 0;
  const queue = new CanvasSaveQueue(async () => { count += 1; await write.promise; });
  queue.update(canvas('相同内容'));
  const callers = [queue.flush(), queue.flush(), queue.flush()];
  assert.equal(count, 1);
  write.resolve();
  await Promise.all(callers);
  await queue.flush();
  assert.equal(count, 1);
});

test('multiple edits queued before autosave flush persist only the latest snapshot', async () => {
  const saved = [];
  const queue = new CanvasSaveQueue(async (document) => { saved.push(document); });
  queue.update(canvas('第一次移动'));
  queue.update(canvas('继续移动'));
  queue.update(canvas('停止后的画布位置'));

  await queue.flush();

  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, '停止后的画布位置');
  assert.equal(queue.hasChanges, false);
});

test('failed writes keep unsaved edits and allow retry', async () => {
  let count = 0;
  const queue = new CanvasSaveQueue(async () => {
    count += 1;
    if (count === 1) throw new Error('storage unavailable');
  });
  queue.update(canvas('需要保留的内容'));
  await assert.rejects(queue.flush(), /storage unavailable/);
  assert.equal(queue.hasChanges, true);
  await queue.flush();
  assert.equal(queue.hasChanges, false);
  assert.equal(count, 2);
});

test('a stuck write times out, aborts, and releases the queue for retry', async () => {
  const stuck = deferred();
  let firstSignal;
  let count = 0;
  const queue = new CanvasSaveQueue(async (_document, signal) => {
    count += 1;
    if (count === 1) { firstSignal = signal; await stuck.promise; }
  }, 20);
  queue.update(canvas('超时后保留'));
  await assert.rejects(queue.flush(), /保存画布超时/);
  assert.equal(firstSignal.aborted, true);
  assert.equal(queue.hasChanges, true);
  await queue.flush();
  assert.equal(queue.hasChanges, false);
  stuck.resolve();
  await nextTurn();
  assert.equal(queue.hasChanges, false);
});

test('synchronous storage exceptions also release the queue', async () => {
  let failing = true;
  const queue = new CanvasSaveQueue(() => {
    if (failing) throw new Error('transaction failed');
    return Promise.resolve();
  });
  queue.update(canvas('内容'));
  await assert.rejects(queue.flush(), /transaction failed/);
  failing = false;
  await queue.flush();
  assert.equal(queue.hasChanges, false);
});
