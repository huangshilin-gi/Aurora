import type { NodeReferenceAsset, WorkflowEdge, WorkflowImageSource, WorkflowMediaAsset, WorkflowNode } from './workflow-types';

const referenceMediaKinds = new Set<WorkflowMediaAsset['kind']>(['image', 'video', 'audio']);

export function getCanvasAssetMedia(node: WorkflowNode): WorkflowMediaAsset | undefined {
  const { media, generatedImages, storyboardFrames } = node.data;
  if (media?.kind === 'image' || media?.kind === 'video') return media;
  return generatedImages?.[0] ?? storyboardFrames?.[0]?.media ?? media;
}

function nodeSourceIds({ data }: WorkflowNode) {
  return [data.drawSourceNodeId, data.storyboardSourceNodeId, data.motionCaptureSourceNodeId];
}

/** Follow both directions through the canvas, including directly assigned sources. */
export function getConnectedWorkflowNodeIds(nodes: WorkflowNode[], edges: WorkflowEdge[], nodeId: string): Set<string> {
  const neighbors = new Map(nodes.map((node) => [node.id, new Set<string>()]));
  if (!neighbors.has(nodeId)) return new Set();
  const connect = (sourceId: string, targetId: string) => {
    const source = neighbors.get(sourceId);
    const target = neighbors.get(targetId);
    if (!source || !target) return;
    source.add(targetId);
    target.add(sourceId);
  };
  for (const { source, target } of edges) connect(source, target);
  for (const node of nodes) {
    for (const sourceId of nodeSourceIds(node)) {
      if (sourceId) connect(sourceId, node.id);
    }
  }

  const connected = new Set([nodeId]);
  for (const id of connected) {
    for (const neighbor of neighbors.get(id)!) connected.add(neighbor);
  }
  return connected;
}

export function getWorkflowImageSource(node: WorkflowNode | undefined, source: WorkflowImageSource): WorkflowMediaAsset | undefined {
  if (!node) return;
  const { media, storyboardFrames, generatedImages } = node.data;
  const image = source.kind === 'media' ? media
    : source.kind === 'generated' ? generatedImages?.[source.index]
      : storyboardFrames?.find(({ row, column }) => row === source.row && column === source.column)?.media;
  return image?.kind === 'image' ? image : undefined;
}

function fallbackReferenceName(node: WorkflowNode, media: WorkflowMediaAsset): string {
  if (node.data.referenceName?.trim()) return node.data.referenceName.trim();
  if (node.data.kind === 'material' || node.data.kind === 'prompt') return '';
  const prefix = media.kind === 'video' ? '视频' : media.kind === 'audio' ? '音频' : '图像';
  const suffix = node.id.normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(-24);
  return `${prefix}-${suffix}`;
}

function createIncomingNodeIds(nodes: WorkflowNode[], edges: WorkflowEdge[]): Map<string, string[]> {
  const incoming = new Map<string, string[]>();
  const addIncoming = (targetId: string, sourceId: string) => {
    const sourceIds = incoming.get(targetId);
    if (sourceIds) sourceIds.push(sourceId);
    else incoming.set(targetId, [sourceId]);
  };

  for (const edge of edges) {
    if (!edge.data?.imageReferences) addIncoming(edge.target, edge.source);
  }
  for (const node of nodes) {
    for (const sourceId of nodeSourceIds(node)) {
      if (sourceId) addIncoming(node.id, sourceId);
    }
  }
  return incoming;
}

function getUpstreamNodeIds(nodes: WorkflowNode[], incoming: Map<string, string[]>, nodeId: string): string[] {
  const upstreamIds = new Set<string>();
  const pending = [nodeId];
  while (pending.length) {
    const targetId = pending.pop()!;
    for (const sourceId of incoming.get(targetId) ?? []) {
      if (upstreamIds.has(sourceId) || sourceId === nodeId) continue;
      upstreamIds.add(sourceId);
      pending.push(sourceId);
    }
  }
  return nodes.filter((node) => upstreamIds.has(node.id)).map((node) => node.id);
}

/** Keep upstream media URLs on downstream nodes so copied nodes retain their references. */
export function syncWorkflowReferenceAssets(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowNode[] {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const incoming = createIncomingNodeIds(nodes, edges);
  const imageEdgesByTarget = new Map<string, WorkflowEdge[]>();
  for (const edge of edges) {
    if (!edge.data?.imageReferences) continue;
    const targetEdges = imageEdgesByTarget.get(edge.target) ?? [];
    targetEdges.push(edge);
    imageEdgesByTarget.set(edge.target, targetEdges);
  }
  let changed = false;

  const nextNodes = nodes.map((node) => {
    const inherited = new Map<string, NodeReferenceAsset>();
    const addReference = (sourceNodeId: string, referenceName: string, media: WorkflowMediaAsset, sourceAssetId?: string, sourceEdgeId?: string) => {
      if (!referenceName || !referenceMediaKinds.has(media.kind)) return;
      const key = `${sourceNodeId}\0${referenceName.toLocaleLowerCase()}\0${media.storageUrl || media.url}`;
      if (inherited.has(key)) return;
      inherited.set(key, {
        id: `linked-${sourceNodeId}-${sourceAssetId ?? 'media'}`,
        referenceName,
        media: structuredClone(media),
        sourceNodeId,
        ...(sourceEdgeId ? { sourceEdgeId } : {}),
      });
    };

    for (const sourceId of getUpstreamNodeIds(nodes, incoming, node.id)) {
      const source = nodesById.get(sourceId);
      if (!source) continue;
      const media = source.data.media;
      if (media) addReference(source.id, fallbackReferenceName(source, media), media);
      for (const frame of source.data.storyboardFrames ?? []) {
        addReference(source.id, frame.referenceName, frame.media, frame.id);
      }
      for (const asset of source.data.referenceAssets ?? []) {
        if (!asset.sourceNodeId) addReference(source.id, asset.referenceName, asset.media, asset.id);
      }
    }

    for (const edge of imageEdgesByTarget.get(node.id) ?? []) {
      edge.data?.imageReferences?.forEach(({ referenceName, source }) => {
        const media = getWorkflowImageSource(nodesById.get(edge.source), source);
        if (media) addReference(edge.source, referenceName, media, `${edge.id}-${referenceName}`, edge.id);
      });
    }

    const manual = (node.data.referenceAssets ?? []).filter((asset) => !asset.sourceNodeId);
    const next = [...manual, ...inherited.values()];
    const current = node.data.referenceAssets ?? [];
    if (JSON.stringify(current) === JSON.stringify(next)) return node;
    changed = true;
    return { ...node, data: { ...node.data, referenceAssets: next.length ? next : undefined } };
  });

  return changed ? nextNodes : nodes;
}
