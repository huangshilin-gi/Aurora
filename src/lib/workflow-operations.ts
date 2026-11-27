import { createUniqueReferenceName } from '../features/image-generation/references';
import type { WorkflowEdge, WorkflowNode, WorkflowNodeKind, WorkflowSnapshot } from './workflow-types';

const columnGap = 120;
const rowGap = 72;
const fallbackSize: Record<WorkflowNodeKind, { width: number; height: number }> = {
  prompt: { width: 320, height: 176 },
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
  const targets = selectedIds ? nodes.filter((node) => selectedIds.has(node.id)) : nodes;
  if (!targets.length) return nodes;
  const targetIds = new Set(targets.map((node) => node.id));
  const incoming = new Map(targets.map((node) => [node.id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (!targetIds.has(edge.source) || !targetIds.has(edge.target)) continue;
    incoming.set(edge.target, incoming.get(edge.target)! + 1);
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge.target]);
  }

  const layers: string[][] = [];
  let queue = targets.filter((node) => incoming.get(node.id) === 0).map((node) => node.id);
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
  const unplaced = targets.filter((node) => !placed.has(node.id)).map((node) => node.id);
  if (unplaced.length) layers.push(unplaced);

  const bounds = getWorkflowBounds(targets);
  const sizes = new Map(targets.map((node) => [node.id, getNodeSize(node)]));
  const positions = new Map<string, { x: number; y: number }>();
  const centerY = selectedIds ? bounds.y + bounds.height / 2 : 300;
  let x = selectedIds ? bounds.x : 120;
  for (const layer of layers) {
    const totalHeight = layer.reduce((sum, id) => sum + sizes.get(id)!.height, 0) + (layer.length - 1) * rowGap;
    let y = centerY - totalHeight / 2;
    for (const id of layer) {
      positions.set(id, { x, y });
      y += sizes.get(id)!.height + rowGap;
    }
    x += Math.max(...layer.map((id) => sizes.get(id)!.width)) + columnGap;
  }
  return nodes.map((node) => positions.has(node.id) ? { ...node, position: positions.get(node.id)! } : node);
}

function getReferenceName(node: WorkflowNode) {
  if (node.data.referenceName?.trim()) return node.data.referenceName.trim();
  if (!node.data.media || node.data.kind === 'material' || node.data.kind === 'prompt') return '';
  const prefix = node.data.media.kind === 'video' ? '视频' : '图像';
  return `${prefix}-${node.id.normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(-24)}`;
}

/** 复制完整数据和内部连线；重新分配引用名，避免副本仍然引用原流程。 */
export function duplicateWorkflowSelection(nodes: WorkflowNode[], edges: WorkflowEdge[], nodeIds: readonly string[]): WorkflowSnapshot {
  const selectedIds = new Set(nodeIds);
  const originals = nodes.filter((node) => selectedIds.has(node.id));
  if (!originals.length) return { nodes: [], edges: [] };
  const idMap = new Map(originals.map((node) => [node.id, `${node.data.kind}-${crypto.randomUUID()}`]));
  const usedNames = nodes.flatMap((node) => [getReferenceName(node), ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName),
    ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName)]).filter(Boolean);
  const renamesByNode = new Map<string, Map<string, string>>();
  const copiedData = new Map(originals.map((node) => {
    const data = structuredClone(node.data);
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
    data.referenceAssets = data.referenceAssets?.map((asset) => ({ ...asset, id: `reference-${crypto.randomUUID()}`,
      referenceName: rename(asset.referenceName), media: { ...asset.media, ...(asset.media.uploadStatus === 'uploading'
        ? { uploadStatus: 'failed' as const, uploadError: '上传尚未完成，请移除后重新上传。' } : {}) } }));
    renamesByNode.set(node.id, renames);
    return [node.id, data];
  }));

  const bounds = getWorkflowBounds(originals);
  const offset = { x: bounds.width + columnGap, y: 0 };
  // 在右侧找空位；遇到已有节点则向下避让，整组相对位置不变。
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
  const copiedEdges = edges.filter((edge) => idMap.has(edge.source) && idMap.has(edge.target)).map((edge) => ({
    ...structuredClone(edge), id: `edge-${crypto.randomUUID()}`, source: idMap.get(edge.source)!, target: idMap.get(edge.target)!, selected: false,
  }));
  return { nodes: copies, edges: copiedEdges };
}
