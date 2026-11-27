import type { WorkflowGroupBounds, WorkflowGroupData, WorkflowNode } from './workflow-types';
import { getWorkflowBounds } from './workflow-operations';

const groupPadding = { left: 28, right: 28, top: 48, bottom: 28 };

export function expandWorkflowGroupBounds(bounds: WorkflowGroupBounds): WorkflowGroupBounds {
  return {
    x: bounds.x - groupPadding.left,
    y: bounds.y - groupPadding.top,
    width: bounds.width + groupPadding.left + groupPadding.right,
    height: bounds.height + groupPadding.top + groupPadding.bottom,
  };
}

export function getWorkflowGroups(nodes: WorkflowNode[]): WorkflowGroupData[] {
  const groups = new Map<string, WorkflowGroupData>();
  for (const node of nodes) {
    const group = node.data.group;
    if (group && !groups.has(group.id)) groups.set(group.id, group);
  }
  return [...groups.values()];
}

export function getNextWorkflowGroupName(nodes: WorkflowNode[]): string {
  const names = new Set(getWorkflowGroups(nodes).map((group) => group.name));
  let index = 1;
  while (names.has('编组 ' + index)) index += 1;
  return '编组 ' + index;
}

export function createWorkflowGroup(nodes: WorkflowNode[], nodeIds: readonly string[]): {
  group: WorkflowGroupData;
  nodes: WorkflowNode[];
} | null {
  const selectedIds = new Set(nodeIds);
  const selectedNodes = nodes.filter((node) => selectedIds.has(node.id));
  if (selectedNodes.length < 2) return null;

  const group: WorkflowGroupData = {
    id: 'group-' + crypto.randomUUID(),
    name: getNextWorkflowGroupName(nodes),
    bounds: expandWorkflowGroupBounds(getWorkflowBounds(selectedNodes)),
  };
  const groupedNodes = nodes.map((node) => selectedIds.has(node.id) ? { ...node, data: { ...node.data, group } } : node);
  const groupCounts = new Map<string, number>();
  groupedNodes.forEach((node) => {
    const id = node.data.group?.id;
    if (id) groupCounts.set(id, (groupCounts.get(id) ?? 0) + 1);
  });
  return {
    group,
    nodes: groupedNodes.map((node) => {
      const previousGroup = node.data.group;
      if (!previousGroup || previousGroup.id === group.id || groupCounts.get(previousGroup.id)! > 1) return node;
      return { ...node, data: { ...node.data, group: undefined } };
    }),
  };
}

export function renameWorkflowGroup(nodes: WorkflowNode[], groupId: string, name: string): WorkflowNode[] {
  const normalized = name.trim();
  if (!normalized) return nodes;
  return nodes.map((node) => node.data.group?.id === groupId
    ? { ...node, data: { ...node.data, group: { ...node.data.group, name: normalized } } }
    : node);
}

export function resizeWorkflowGroup(nodes: WorkflowNode[], groupId: string, bounds: WorkflowGroupBounds): WorkflowNode[] {
  return nodes.map((node) => node.data.group?.id === groupId
    ? { ...node, data: { ...node.data, group: { ...node.data.group, bounds } } }
    : node);
}

export function moveWorkflowGroup(nodes: WorkflowNode[], groupId: string, delta: { x: number; y: number }): WorkflowNode[] {
  return nodes.map((node) => {
    const group = node.data.group;
    if (group?.id !== groupId) return node;
    return {
      ...node,
      position: { x: node.position.x + delta.x, y: node.position.y + delta.y },
      data: { ...node.data, group: { ...group, bounds: { ...group.bounds, x: group.bounds.x + delta.x, y: group.bounds.y + delta.y } } },
    };
  });
}

export function syncWorkflowGroupMembership(nodes: WorkflowNode[], nodeId: string): WorkflowNode[] {
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) return nodes;
  const center = getWorkflowBounds([node]);
  const centerX = center.x + center.width / 2;
  const centerY = center.y + center.height / 2;
  const group = getWorkflowGroups(nodes).reverse().find(({ bounds }) => centerX >= bounds.x
    && centerX <= bounds.x + bounds.width
    && centerY >= bounds.y
    && centerY <= bounds.y + bounds.height);
  if (node.data.group?.id === group?.id) return nodes;

  return nodes.map((item) => item.id === nodeId
    ? { ...item, data: { ...item.data, group } }
    : item);
}

export function ungroupWorkflow(nodes: WorkflowNode[], groupId: string): WorkflowNode[] {
  return nodes.map((node) => {
    if (node.data.group?.id !== groupId) return node;
    const data = { ...node.data };
    delete data.group;
    return { ...node, data };
  });
}

export type WorkflowGroupResizeHandle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';

export function resizeWorkflowGroupBounds(
  bounds: WorkflowGroupBounds,
  corner: WorkflowGroupResizeHandle,
  start: { x: number; y: number },
  current: { x: number; y: number },
): WorkflowGroupBounds {
  const minimumWidth = 240;
  const minimumHeight = 180;
  if (corner === 'n') {
    const bottom = bounds.y + bounds.height;
    const height = Math.max(minimumHeight, bottom - current.y);
    return { ...bounds, y: bottom - height, height };
  }
  if (corner === 's') {
    return { ...bounds, height: Math.max(minimumHeight, current.y - bounds.y) };
  }
  if (corner === 'w') {
    const right = bounds.x + bounds.width;
    const width = Math.max(minimumWidth, right - current.x);
    return { ...bounds, x: right - width, width };
  }
  if (corner === 'e') {
    return { ...bounds, width: Math.max(minimumWidth, current.x - bounds.x) };
  }

  const fixedX = corner.endsWith('w') ? bounds.x + bounds.width : bounds.x;
  const fixedY = corner.startsWith('n') ? bounds.y + bounds.height : bounds.y;
  const startVector = { x: start.x - fixedX, y: start.y - fixedY };
  const nextVector = { x: current.x - fixedX, y: current.y - fixedY };
  const vectorLengthSquared = startVector.x ** 2 + startVector.y ** 2;
  if (!vectorLengthSquared) return bounds;

  const projectedScale = (nextVector.x * startVector.x + nextVector.y * startVector.y) / vectorLengthSquared;
  const minimumScale = Math.max(minimumWidth / bounds.width, minimumHeight / bounds.height);
  const scale = Math.max(minimumScale, projectedScale);
  const width = bounds.width * scale;
  const height = bounds.height * scale;
  return {
    x: corner.endsWith('w') ? fixedX - width : fixedX,
    y: corner.startsWith('n') ? fixedY - height : fixedY,
    width,
    height,
  };
}
