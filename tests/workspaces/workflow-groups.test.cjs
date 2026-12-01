const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name.startsWith('@/') ? load(path.join(root, 'src', name.slice(2) + '.ts'))
    : name.startsWith('.') ? load(path.resolve(path.dirname(file), name + '.ts')) : require(name);
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}

const { createWorkflowGroup, getNextWorkflowGroupName, moveWorkflowGroup, renameWorkflowGroup, resizeWorkflowGroup, resizeWorkflowGroupBounds, syncWorkflowGroupMembership, ungroupWorkflow } =
  load(path.join(root, 'src/lib/workflow-groups.ts'));
const { arrangeWorkflowNodes } = load(path.join(root, 'src/lib/workflow-operations.ts'));
const node = (id, x, y) => ({ id, position: { x, y }, width: 120, height: 80, data: { kind: 'image', title: id, body: '', accent: '' } });

test('groups can be named, resized proportionally, and ungrouped without moving nodes', () => {
  const nodes = [node('first', 20, 30), node('second', 260, 30), node('outside', 900, 30)];
  const created = createWorkflowGroup(nodes, ['first', 'second']);
  assert.ok(created);
  assert.equal(created.group.name, '编组 1');
  assert.equal(getNextWorkflowGroupName(created.nodes), '编组 2');
  assert.equal(created.nodes[2].data.group, undefined);

  const before = created.nodes.slice(0, 2).map((item) => item.position);
  const renamed = renameWorkflowGroup(created.nodes, created.group.id, '结果组');
  assert.deepEqual(renamed.slice(0, 2).map((item) => item.data.group.name), ['结果组', '结果组']);
  const bounds = created.group.bounds;
  const resizedBounds = resizeWorkflowGroupBounds(bounds, 'nw',
    { x: bounds.x, y: bounds.y }, { x: bounds.x - 40, y: bounds.y - 40 });
  assert.ok(Math.abs(resizedBounds.width / resizedBounds.height - bounds.width / bounds.height) < 1e-9);
  const resized = resizeWorkflowGroup(renamed, created.group.id, resizedBounds);
  assert.deepEqual(resized.slice(0, 2).map((item) => item.position), before);
  assert.deepEqual(ungroupWorkflow(resized, created.group.id).map((item) => item.data.group), [undefined, undefined, undefined]);
});

test('dragging a node out of a group and back in updates its membership', () => {
  const created = createWorkflowGroup([node('first', 20, 30), node('second', 260, 30)], ['first', 'second']);
  assert.ok(created);
  const outside = created.nodes.map((item) => item.id === 'first' ? { ...item, position: { x: 1000, y: 1000 } } : item);
  const afterDragOut = syncWorkflowGroupMembership(outside, 'first');
  assert.equal(afterDragOut[0].data.group, undefined);
  assert.equal(afterDragOut[1].data.group.id, created.group.id);

  const backInside = afterDragOut.map((item) => item.id === 'first' ? { ...item, position: { x: 40, y: 40 } } : item);
  const afterDragIn = syncWorkflowGroupMembership(backInside, 'first');
  assert.equal(afterDragIn[0].data.group.id, created.group.id);
  const movedGroup = moveWorkflowGroup(afterDragIn, created.group.id, { x: 60, y: 35 });
  assert.deepEqual(movedGroup.slice(0, 2).map((item) => item.position), [
    { x: 100, y: 75 },
    { x: 320, y: 65 },
  ]);
});

test('moving a group moves every member with its container bounds', () => {
  const created = createWorkflowGroup([node('first', 20, 30), node('second', 260, 30), node('outside', 900, 30)], ['first', 'second']);
  assert.ok(created);
  const moved = moveWorkflowGroup(created.nodes, created.group.id, { x: 120, y: -45 });
  assert.deepEqual(moved[0].position, { x: 140, y: -15 });
  assert.deepEqual(moved[1].position, { x: 380, y: -15 });
  assert.deepEqual(moved[2].position, { x: 900, y: 30 });
  assert.deepEqual(moved[0].data.group.bounds, { ...created.group.bounds, x: created.group.bounds.x + 120, y: created.group.bounds.y - 45 });
});

test('arranging a workflow treats each group as one connected layout item', () => {
  const created = createWorkflowGroup([
    node('start', 700, 500),
    node('first', 120, 70),
    node('second', 430, 200),
    node('end', 50, 850),
  ], ['first', 'second']);
  assert.ok(created);
  const edges = [
    { id: 'start-first', source: 'start', target: 'first' },
    { id: 'first-second', source: 'first', target: 'second' },
    { id: 'second-end', source: 'second', target: 'end' },
  ];
  const previous = new Map(created.nodes.map((item) => [item.id, item.position]));
  const previousGroupBounds = created.group.bounds;
  const arranged = arrangeWorkflowNodes(created.nodes, edges);
  const first = arranged.find((item) => item.id === 'first');
  const second = arranged.find((item) => item.id === 'second');
  const start = arranged.find((item) => item.id === 'start');
  const end = arranged.find((item) => item.id === 'end');

  const firstDelta = { x: first.position.x - previous.get('first').x, y: first.position.y - previous.get('first').y };
  const secondDelta = { x: second.position.x - previous.get('second').x, y: second.position.y - previous.get('second').y };
  assert.deepEqual(secondDelta, firstDelta);
  assert.deepEqual({
    x: second.position.x - first.position.x,
    y: second.position.y - first.position.y,
  }, {
    x: previous.get('second').x - previous.get('first').x,
    y: previous.get('second').y - previous.get('first').y,
  });
  assert.equal(first.data.group.bounds.width, previousGroupBounds.width);
  assert.equal(first.data.group.bounds.height, previousGroupBounds.height);
  assert.ok(start.position.x < first.data.group.bounds.x);
  assert.ok(first.data.group.bounds.x + first.data.group.bounds.width < end.position.x);
});

test('arranging a selected group member moves its full group without touching outside nodes', () => {
  const created = createWorkflowGroup([
    node('first', 40, 60),
    node('second', 260, 100),
    node('outside', 900, 300),
  ], ['first', 'second']);
  assert.ok(created);
  const previous = new Map(created.nodes.map((item) => [item.id, item.position]));
  const arranged = arrangeWorkflowNodes(created.nodes, [], ['first']);
  const first = arranged.find((item) => item.id === 'first');
  const second = arranged.find((item) => item.id === 'second');
  const groupDelta = { x: first.position.x - previous.get('first').x, y: first.position.y - previous.get('first').y };

  assert.deepEqual({ x: second.position.x - previous.get('second').x, y: second.position.y - previous.get('second').y }, groupDelta);
  assert.deepEqual(arranged.find((item) => item.id === 'outside').position, previous.get('outside'));
});
