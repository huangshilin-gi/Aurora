import { createUniqueReferenceName } from '../features/image-generation/references';
import { getNextTextNodeTitle } from './workflow-node-names';
import type { WorkflowEdge, WorkflowGroupData, WorkflowNode, WorkflowNodeKind, WorkflowSnapshot } from './workflow-types';

const columnGap = 120;
const rowGap = 72;
export const canvasAssetDragType = 'application/x-aurora-workflow-node';
const fallbackSize: Record<WorkflowNodeKind, { width: number; height: number }> = {
  prompt: { width: 360, height: 220 },
  material: { width: 360, height: 220 },
  llm: { width: 320, height: 148 },
  image: { width: 360, height: 246 },
  panorama: { width: 360, height: 246 },
  draw: { width: 360, height: 300 },
  storyboard: { width: 360, height: 300 },
  motion: { width: 360, height: 274 },
  video: { width: 360, height: 274 },
  agent: { width: 320, height: 148 },
};

function getNodeSize(node: WorkflowNode) {
  return {
    width: node.measured?.width ?? node.width ?? fallbackSize[node.data.kind].width,
    height: node.measured?.height ?? node.height ?? fallbackSize[node.data.kind].height,
  };
}

export function isCanvasAssetDraggable(node: WorkflowNode): boolean {
  const { kind, media, generatedImages, storyboardFrames } = node.data;
  return kind === 'prompt'
    || kind === 'image'
    || kind === 'video'
    || kind === 'draw'
    || kind === 'panorama'
    || kind === 'storyboard'
    || media?.kind === 'image'
    || media?.kind === 'video'
    || media?.kind === 'file' && (media.mimeType === 'text/markdown' || /\.md$/iu.test(media.name))
    || Boolean(generatedImages?.length || storyboardFrames?.length);
}

export function getWorkflowBounds(nodes: WorkflowNode[]) {
  if (!nodes.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...nodes.map((node) => node.position.x));
  const y = Math.min(...nodes.map((node) => node.position.y));
  return {
    x,
    y,
    width: Math.max(...nodes.map((node) => node.position.x + getNodeSize(node).width)) - x,
    height: Math.max(...nodes.map((node) => node.position.y + getNodeSize(node).height)) - y,
  };
}

/** 局部排版只计算区域内的连线，并保留区域原先的位置。 */
export function arrangeWorkflowNodes(nodes: WorkflowNode[], edges: WorkflowEdge[], nodeIds?: readonly string[]): WorkflowNode[] {
  const selectedIds = nodeIds ? new Set(nodeIds) : null;
  const selectedNodes = selectedIds ? nodes.filter((node) => selectedIds.has(node.id)) : nodes;
  if (!selectedNodes.length) return nodes;

  const includedGroups = new Set(selectedNodes.flatMap((node) => node.data.group ? [node.data.group.id] : []));
  const targets = selectedIds
    ? nodes.filter((node) => selectedIds.has(node.id) || (node.data.group && includedGroups.has(node.data.group.id)))
    : nodes;

  const items = new Map<string, { x: number; y: number; width: number; height: number; group?: WorkflowGroupData }>();
  const itemIdsByNodeId = new Map<string, string>();
  for (const node of targets) {
    const group = node.data.group;
    if (group) {
      const itemId = `group:${group.id}`;
      const size = getNodeSize(node);
      const right = node.position.x + size.width;
      const bottom = node.position.y + size.height;
      const existing = items.get(itemId);
      if (existing) {
        const x = Math.min(existing.x, node.position.x);
        const y = Math.min(existing.y, node.position.y);
        existing.width = Math.max(existing.x + existing.width, right) - x;
        existing.height = Math.max(existing.y + existing.height, bottom) - y;
        existing.x = x;
        existing.y = y;
      } else {
        const x = Math.min(group.bounds.x, node.position.x);
        const y = Math.min(group.bounds.y, node.position.y);
        items.set(itemId, {
          x,
          y,
          width: Math.max(group.bounds.x + group.bounds.width, right) - x,
          height: Math.max(group.bounds.y + group.bounds.height, bottom) - y,
          group,
        });
      }
      itemIdsByNodeId.set(node.id, itemId);
      continue;
    }

    const itemId = `node:${node.id}`;
    const size = getNodeSize(node);
    items.set(itemId, { ...node.position, ...size });
    itemIdsByNodeId.set(node.id, itemId);
  }

  const incoming = new Map([...items.keys()].map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  const layoutEdges = new Set<string>();
  for (const edge of edges) {
    const source = itemIdsByNodeId.get(edge.source);
    const target = itemIdsByNodeId.get(edge.target);
    if (!source || !target || source === target) continue;
    const key = `${source}\0${target}`;
    if (layoutEdges.has(key)) continue;
    layoutEdges.add(key);
    incoming.set(target, incoming.get(target)! + 1);
    outgoing.set(source, [...(outgoing.get(source) ?? []), target]);
  }

  const layers: string[][] = [];
  let queue = [...items.keys()].filter((id) => incoming.get(id) === 0);
  const placed = new Set<string>();
  while (queue.length) {
    const layer = queue;
    queue = [];
    layers.push(layer);
    for (const id of layer) {
      placed.add(id);
      for (const target of outgoing.get(id) ?? []) {
        const remaining = incoming.get(target)! - 1;
        incoming.set(target, remaining);
        if (remaining === 0) queue.push(target);
      }
    }
  }
  const unplaced = [...items.keys()].filter((id) => !placed.has(id));
  if (unplaced.length) layers.push(unplaced);

  const itemValues = [...items.values()];
  const bounds = {
    x: Math.min(...itemValues.map((item) => item.x)),
    y: Math.min(...itemValues.map((item) => item.y)),
    width: Math.max(...itemValues.map((item) => item.x + item.width)) - Math.min(...itemValues.map((item) => item.x)),
    height: Math.max(...itemValues.map((item) => item.y + item.height)) - Math.min(...itemValues.map((item) => item.y)),
  };
  const positions = new Map<string, { x: number; y: number }>();
  const centerY = selectedIds ? bounds.y + bounds.height / 2 : 300;
  let x = selectedIds ? bounds.x : 120;
  for (const layer of layers) {
    const totalHeight = layer.reduce((sum, id) => sum + items.get(id)!.height, 0) + (layer.length - 1) * rowGap;
    let y = centerY - totalHeight / 2;
    for (const id of layer) {
      positions.set(id, { x, y });
      y += items.get(id)!.height + rowGap;
    }
    x += Math.max(...layer.map((id) => items.get(id)!.width)) + columnGap;
  }

  return nodes.map((node) => {
    const itemId = itemIdsByNodeId.get(node.id);
    const nextPosition = itemId ? positions.get(itemId) : undefined;
    const item = itemId ? items.get(itemId) : undefined;
    if (!itemId || !nextPosition || !item) return node;
    if (!item.group) return { ...node, position: nextPosition };

    const delta = { x: nextPosition.x - item.x, y: nextPosition.y - item.y };
    return {
      ...node,
      position: { x: node.position.x + delta.x, y: node.position.y + delta.y },
      data: {
        ...node.data,
        group: {
          ...item.group,
          bounds: { ...item.group.bounds, x: item.group.bounds.x + delta.x, y: item.group.bounds.y + delta.y },
        },
      },
    };
  });
}

function getReferenceName(node: WorkflowNode) {
  if (node.data.referenceName?.trim()) return node.data.referenceName.trim();
  if (!node.data.media || node.data.kind === 'material' || node.data.kind === 'prompt') return '';
  const prefix = node.data.media.kind === 'video' ? '视频' : '图像';
  return `${prefix}-${node.id.normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(-24)}`;
}

/** 复制完整数据和内部连线；重新分配引用名，避免副本仍然引用原流程。 */
export function duplicateWorkflowSelection(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  nodeIds: readonly string[],
  dropPosition?: { x: number; y: number },
): WorkflowSnapshot {
  const selectedIds = new Set(nodeIds);
  const originals = nodes.filter((node) => selectedIds.has(node.id));
  if (!originals.length) return { nodes: [], edges: [] };
  const idMap = new Map(originals.map((node) => [node.id, `${node.data.kind}-${crypto.randomUUID()}`]));
  const internalEdges = edges.filter((edge) => idMap.has(edge.source) && idMap.has(edge.target));
  const edgeIds = new Map(internalEdges.map((edge) => [edge.id, `edge-${crypto.randomUUID()}`]));
  const usedNames = nodes.flatMap((node) => [getReferenceName(node), ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName),
    ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName)]).filter(Boolean);
  const renamesByNode = new Map<string, Map<string, string>>();
  const copiedTextTitles: string[] = [];
  const copiedData = new Map(originals.map((node) => {
    const data = structuredClone(node.data);
    if (data.kind === 'prompt') {
      data.title = getNextTextNodeTitle(nodes, copiedTextTitles);
      copiedTextTitles.push(data.title);
    }
    const renames = new Map<string, string>();
    const rename = (name: string) => {
      const next = createUniqueReferenceName(name, usedNames);
      usedNames.push(next);
      renames.set(name.toLocaleLowerCase(), next);
      return next;
    };
    const referenceName = getReferenceName(node);
    if (referenceName) data.referenceName = rename(referenceName);
    data.storyboardFrames = data.storyboardFrames?.map((frame) => ({
      ...frame, id: `frame-${crypto.randomUUID()}`, referenceName: rename(frame.referenceName),
    }));
    data.referenceAssets = data.referenceAssets?.map((asset) => {
      const { sourceNodeId, sourceEdgeId, ...referenceAsset } = asset;
      const copiedSource = sourceNodeId && idMap.get(sourceNodeId);
      const copiedEdge = sourceEdgeId && edgeIds.get(sourceEdgeId);
      return { ...referenceAsset, id: `reference-${crypto.randomUUID()}`,
        ...(copiedSource && (!sourceEdgeId || copiedEdge) ? { sourceNodeId: copiedSource } : {}),
        ...(copiedEdge ? { sourceEdgeId: copiedEdge } : {}),
        referenceName: rename(asset.referenceName), media: { ...asset.media, ...(asset.media.uploadStatus === 'uploading'
          ? { uploadStatus: 'failed' as const, uploadError: '上传尚未完成，请移除后重新上传。' } : {}) } };
    });
    renamesByNode.set(node.id, renames);
    return [node.id, data];
  }));

  const bounds = getWorkflowBounds(originals);
  const offset = dropPosition
    ? { x: dropPosition.x - bounds.x - bounds.width / 2, y: dropPosition.y - bounds.y - bounds.height / 2 }
    : { x: bounds.width + columnGap, y: 0 };
  // 在右侧找空位；遇到已有节点则向下避让，整组相对位置不变。
  if (!dropPosition) {
    const obstacles = nodes.map((node) => getWorkflowBounds([node]));
    for (let attempt = 0; attempt <= obstacles.length; attempt += 1) {
      const candidate = { ...bounds, x: bounds.x + offset.x, y: bounds.y + offset.y };
      const collisions = obstacles.filter((rect) => candidate.x < rect.x + rect.width + rowGap
        && candidate.x + candidate.width + rowGap > rect.x
        && candidate.y < rect.y + rect.height + rowGap
        && candidate.y + candidate.height + rowGap > rect.y);
      if (!collisions.length) break;
      offset.y = Math.max(...collisions.map((rect) => rect.y + rect.height)) + rowGap - bounds.y;
    }
  }

  const copies = originals.map((node): WorkflowNode => {
    const data = copiedData.get(node.id)!;
    const sourceIds = new Set(edges.filter((edge) => edge.target === node.id).map((edge) => edge.source));
    const promptIds = new Set(nodes.filter((source) => sourceIds.has(source.id) && source.data.kind === 'prompt').map((source) => source.id));
    edges.filter((edge) => promptIds.has(edge.target)).forEach((edge) => sourceIds.add(edge.source));
    const renames = new Map([...sourceIds].flatMap((sourceId) => [...(renamesByNode.get(sourceId) ?? [])]));
    node.data.referenceAssets?.forEach((asset) => {
      const replacement = renamesByNode.get(node.id)?.get(asset.referenceName.toLocaleLowerCase());
      if (replacement) renames.set(asset.referenceName.toLocaleLowerCase(), replacement);
    });
    const remapPrompt = (text: string) => text.replace(/@([\p{L}\p{N}_-]{1,32})/gu, (mention, name: string) => {
      const replacement = renames.get(name.toLocaleLowerCase());
      return replacement ? `@${replacement}` : mention;
    });
    data.body = remapPrompt(data.body);
    if (data.imageConfig) data.imageConfig.prompt = remapPrompt(data.imageConfig.prompt);
    if (data.linkedPromptSnapshot) data.linkedPromptSnapshot = remapPrompt(data.linkedPromptSnapshot);
    data.drawSourceNodeId = data.drawSourceNodeId ? idMap.get(data.drawSourceNodeId) : undefined;
    data.storyboardSourceNodeId = data.storyboardSourceNodeId ? idMap.get(data.storyboardSourceNodeId) : undefined;
    data.motionCaptureSourceNodeId = data.motionCaptureSourceNodeId ? idMap.get(data.motionCaptureSourceNodeId) : undefined;
    if (data.motionCaptureStatus === 'processing') {
      data.motionCaptureStatus = 'failed';
      data.motionCaptureError = '已复制节点，请重新处理视频。';
    }
    data.configOpen = false;
    delete data.group;
    if (data.imageGenerationStatus === 'generating') data.imageGenerationStatus = undefined;
    if (data.videoGenerationStatus === 'generating') data.videoGenerationStatus = undefined;
    data.videoTaskId = undefined;
    return {
      ...node, id: idMap.get(node.id)!, data, selected: true, dragging: false,
      position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
    };
  });
  const copiedEdges = internalEdges.map((edge) => {
    const copy = { ...structuredClone(edge), id: edgeIds.get(edge.id)!, source: idMap.get(edge.source)!, target: idMap.get(edge.target)!, selected: false };
    if (copy.data?.imageReferences) {
      const renames = renamesByNode.get(edge.target);
      copy.data.imageReferences = copy.data.imageReferences.map((reference) => ({
        ...reference, referenceName: renames?.get(reference.referenceName.toLocaleLowerCase()) ?? reference.referenceName,
      }));
    }
    return copy;
  });
  return { nodes: copies, edges: copiedEdges };
}
