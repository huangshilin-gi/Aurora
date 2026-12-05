import { createNodeData } from '@/components/canvas/node-palette';
import { MarkerType } from '@xyflow/react';
import { createStoryboardFrameName, createUniqueReferenceName } from '@/features/image-generation/references';
import { createWorkflowGroup } from '@/lib/workflow-groups';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import type { StoryboardFrame, WorkflowEdge, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';

type StoryboardFlow = {
  getNodes: () => WorkflowNode[];
  getEdges: () => WorkflowEdge[];
  updateNodeData: (id: string, data: Partial<WorkflowNode['data']>) => void;
  addNodes?: (nodes: WorkflowNode | WorkflowNode[]) => void;
  addEdges?: (edges: WorkflowEdge | WorkflowEdge[]) => void;
  fitView?: (options: { nodes: WorkflowNode[]; padding: number; duration: number }) => Promise<boolean>;
};

function loadSourceImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (url.startsWith('http')) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法读取裁剪图片。请确认图片已加载，或先上传图片素材再试。'));
    signal.addEventListener('abort', () => reject(signal.reason ?? new DOMException('已取消裁切。', 'AbortError')), { once: true });
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法导出裁剪结果，请换一张图片后重试。'));
    }, 'image/png');
  });
}

function sameMedia(left: WorkflowMediaAsset | undefined, right: WorkflowMediaAsset) {
  return left?.kind === 'image' && left.url === right.url && left.storageUrl === right.storageUrl;
}

function normalizeGridSize(value: number | undefined, fallback: number) {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(6, Math.trunc(value)));
}

function getStoryboardSource(node: WorkflowNode, nodes: WorkflowNode[], edges: WorkflowEdge[]) {
  if (node.data.storyboardSourceIsDirect) {
    const media = node.data.media;
    return media?.kind === 'image' ? { media, sourceNode: undefined } : undefined;
  }
  const sourceNodeId = node.data.storyboardSourceNodeId
    ?? edges.find((edge) => edge.target === node.id)?.source;
  const sourceNode = nodes.find((item) => item.id === sourceNodeId);
  const media = sourceNode?.data.media;
  return media?.kind === 'image' ? { media, sourceNode } : undefined;
}

function assertStoryboardSourceUnchanged(id: string, flow: StoryboardFlow, source: WorkflowMediaAsset, sourceNodeId?: string,
  rows?: number, columns?: number) {
  const current = flow.getNodes().find((node) => node.id === id && node.data.kind === 'storyboard');
  if (!current || current.data.storyboardRows !== rows || current.data.storyboardColumns !== columns) {
    throw new Error('裁剪行列或节点已变化，请重新裁剪。');
  }
  if (sourceNodeId) {
    const sourceNode = flow.getNodes().find((node) => node.id === sourceNodeId);
    if (!sourceNode || !sameMedia(sourceNode.data.media, source)
      || !flow.getEdges().some((edge) => edge.source === sourceNodeId && edge.target === id)) {
      throw new Error('裁剪原图或连线已变化，请重新裁剪。');
    }
  } else if (!current.data.storyboardSourceIsDirect || !sameMedia(current.data.media, source)) {
    throw new Error('裁剪原图已变化，请重新裁剪。');
  }
}

function collectUsedReferenceNames(nodes: WorkflowNode[]) {
  return nodes.flatMap((node) => [node.data.referenceName ?? '',
    ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
    ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName)]).filter(Boolean);
}

async function cropImageToFrames(media: WorkflowMediaAsset, sourceNode: WorkflowNode | undefined, rows: number, columns: number,
  nodes: WorkflowNode[], signal: AbortSignal): Promise<StoryboardFrame[]> {
  const usedNames = collectUsedReferenceNames(nodes);
  const temporaryUrls: string[] = [];
  try {
    signal.throwIfAborted();
    const image = await loadSourceImage(getWorkflowMediaUrl(media), signal);
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('无法读取图片尺寸，请换一张图片后重试。');
    const cellWidth = image.naturalWidth / columns;
    const cellHeight = image.naturalHeight / rows;
    const frames: StoryboardFrame[] = [];
    const blobs: Blob[] = [];
    const frameSource = sourceNode?.data ?? {
      kind: 'material' as const,
      title: media.name.replace(/\.[^.]+$/u, ''),
      referenceName: undefined,
    };

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        signal.throwIfAborted();
        const left = Math.round(column * cellWidth);
        const top = Math.round(row * cellHeight);
        const right = Math.round((column + 1) * cellWidth);
        const bottom = Math.round((row + 1) * cellHeight);
        const canvas = document.createElement('canvas');
        canvas.width = right - left;
        canvas.height = bottom - top;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('无法初始化图片裁剪，请刷新页面后重试。');
        context.drawImage(image, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
        const proposedName = createStoryboardFrameName(frameSource, row + 1, column + 1);
        const referenceName = createUniqueReferenceName(proposedName, usedNames);
        usedNames.push(referenceName);
        const blob = await canvasToBlob(canvas);
        blobs.push(blob);
        const url = URL.createObjectURL(blob);
        temporaryUrls.push(url);
        frames.push({
          id: `material-${crypto.randomUUID()}`,
          referenceName,
          media: { name: `${referenceName}.png`, mimeType: 'image/png', url, kind: 'image' },
          width: canvas.width,
          height: canvas.height,
          row: row + 1,
          column: column + 1,
        });
      }
    }

    signal.throwIfAborted();
    const formData = new FormData();
    blobs.forEach((blob, index) => formData.append('files', blob, frames[index].media.name));
    const response = await fetch('/api/storage/upload', { method: 'POST', body: formData, signal });
    const result = await response.json() as { assets?: Array<{ url: string; mimeType: string; kind: string; name: string }>; error?: string };
    if (!response.ok || !result.assets || result.assets.length !== frames.length) {
      throw new Error(result.error || '图片已裁剪，但保存失败。');
    }
    signal.throwIfAborted();
    return frames.map((frame, index) => ({ ...frame, media: { ...frame.media, ...result.assets![index],
      name: frame.media.name, kind: 'image' as const, storageUrl: result.assets![index].url } }));
  } finally {
    temporaryUrls.forEach((url) => URL.revokeObjectURL(url));
  }
}

function addFrameMaterialNodes(frames: StoryboardFrame[], anchorNode: WorkflowNode,
  connectionSourceNodeId: string | undefined, flow: StoryboardFlow): WorkflowNode[] {
  if (!flow.addNodes || !flow.addEdges) throw new Error('当前画布无法创建裁剪素材节点。');
  const nodeWidth = 360;
  const nodeHeight = 36 + nodeWidth * (frames[0].height / frames[0].width);
  const rowStep = nodeHeight + 32;
  const materials: WorkflowNode[] = frames.map((frame) => ({
    id: frame.id,
    type: 'material',
    position: {
      x: anchorNode.position.x + 480 + (frame.column - 1) * 390,
      y: anchorNode.position.y + (frame.row - 1) * rowStep,
    },
    data: {
      ...createNodeData('material'),
      title: frame.referenceName,
      referenceName: frame.referenceName,
      body: frame.media.name,
      media: { ...frame.media },
      configOpen: false,
    },
  }));
  const ids = materials.map(({ id }) => id);
  const measuredMaterials = materials.map((node) => ({ ...node, measured: { width: nodeWidth, height: nodeHeight } }));
  const grouped = createWorkflowGroup([...flow.getNodes(), ...measuredMaterials], ids);
  const groupedById = new Map(grouped?.nodes.filter((node) => ids.includes(node.id)).map((node) => [node.id, node]));
  const nodesToAdd = materials.map((node) => {
    const groupedNode = groupedById.get(node.id);
    return groupedNode ? { ...node, data: { ...node.data, group: groupedNode.data.group } } : node;
  });
  flow.addNodes(nodesToAdd);

  if (connectionSourceNodeId && flow.getNodes().some((node) => node.id === connectionSourceNodeId)) {
    flow.addEdges(materials.map((node) => ({
      id: `edge-${crypto.randomUUID()}`,
      type: 'workflow',
      source: connectionSourceNodeId,
      target: node.id,
      markerEnd: { type: MarkerType.ArrowClosed, color: 'rgba(255, 255, 255, 0.58)', width: 16, height: 16 },
    })));
  }
  if (flow.fitView) requestAnimationFrame(() => {
    void flow.fitView!({ nodes: nodesToAdd, padding: 0.22, duration: 360 });
  });
  return nodesToAdd;
}

export async function cropImageNodeToMaterials(id: string, rows: number, columns: number, flow: StoryboardFlow,
  signal: AbortSignal, callbacks: { beforeCreate?: () => void; onCreated?: (nodeIds: string[]) => void } = {}): Promise<WorkflowNode[]> {
  const node = flow.getNodes().find((item) => item.id === id);
  const media = node?.data.media ?? (node?.data.kind === 'image' ? node.data.generatedImages?.[0] : undefined);
  if (!node || media?.kind !== 'image' || !media.url) throw new Error('请先选择包含图片的节点。');
  if (media.uploadStatus === 'uploading') throw new Error('素材仍在上传，请完成上传后再裁剪。');
  const originalMedia = { ...media };
  const normalizedRows = normalizeGridSize(rows, 3);
  const normalizedColumns = normalizeGridSize(columns, 3);
  const frames = await cropImageToFrames(originalMedia, node, normalizedRows, normalizedColumns, flow.getNodes(), signal);
  signal.throwIfAborted();
  const current = flow.getNodes().find((item) => item.id === id);
  const currentMedia = current?.data.media ?? (current?.data.kind === 'image' ? current.data.generatedImages?.[0] : undefined);
  if (!current || !sameMedia(currentMedia, originalMedia)) throw new Error('裁剪图片已变化，请重新裁剪。');
  callbacks.beforeCreate?.();
  const added = addFrameMaterialNodes(frames, current, id, flow);
  callbacks.onCreated?.(added.map(({ id: nodeId }) => nodeId));
  return added;
}

export async function runStoryboardNode(id: string, flow: StoryboardFlow, signal: AbortSignal): Promise<StoryboardFrame[]> {
  const node = flow.getNodes().find((item) => item.id === id && item.data.kind === 'storyboard');
  if (!node) throw new Error('分镜节点已被移除。');
  if (node.data.storyboardStatus === 'processing') throw new Error('分镜裁切正在进行，请勿重复操作。');
  const selected = getStoryboardSource(node, flow.getNodes(), flow.getEdges());
  if (!selected?.media.url) throw new Error('请先连接图片素材，或上传一张分镜原图。');
  if (selected.media.uploadStatus === 'uploading') throw new Error('素材仍在上传，请完成上传后再裁剪。');

  const rows = normalizeGridSize(node.data.storyboardRows, 2);
  const columns = normalizeGridSize(node.data.storyboardColumns, 2);
  const sourceNodeId = selected.sourceNode?.id;
  flow.updateNodeData(id, { storyboardStatus: 'processing', storyboardError: undefined });
  try {
    signal.throwIfAborted();
    const frames = await cropImageToFrames(selected.media, selected.sourceNode, rows, columns, flow.getNodes(), signal);
    signal.throwIfAborted();
    assertStoryboardSourceUnchanged(id, flow, selected.media, sourceNodeId, rows, columns);
    const currentNode = flow.getNodes().find((item) => item.id === id);
    if (!currentNode) throw new Error('分镜节点已被移除。');
    addFrameMaterialNodes(frames, currentNode, sourceNodeId, flow);
    flow.updateNodeData(id, { storyboardFrames: frames, storyboardRows: rows, storyboardColumns: columns,
      storyboardSourceNodeId: sourceNodeId, storyboardSourceIsDirect: !sourceNodeId,
      storyboardStatus: 'succeeded', storyboardError: undefined });
    return frames;
  } catch (error) {
    if (flow.getNodes().some((item) => item.id === id)) {
      flow.updateNodeData(id, signal.aborted
        ? { storyboardStatus: undefined, storyboardError: undefined }
        : { storyboardStatus: 'failed', storyboardError: error instanceof Error ? error.message : '分镜裁切失败。' });
    }
    throw error;
  }
}
