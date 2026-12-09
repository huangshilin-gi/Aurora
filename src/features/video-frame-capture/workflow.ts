import { MarkerType, type ReactFlowInstance } from '@xyflow/react';
import { createNodeData } from '@/components/canvas/node-palette';
import { uploadMaterials } from '@/components/canvas/nodes/material/material-import';
import { createUniqueReferenceName } from '@/features/image-generation/references';
import { createWorkflowGroup } from '@/lib/workflow-groups';
import type { WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';

export type CapturedVideoFrame = {
  blob: Blob;
  time: number;
  width: number;
  height: number;
};

function formatFrameTime(time: number) {
  const totalSeconds = Math.max(0, Math.floor(time));
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return `${minutes}-${seconds}`;
}

function isSameVideo(left: WorkflowMediaAsset | undefined, right: WorkflowMediaAsset) {
  return left?.kind === 'video' && left.url === right.url && left.storageUrl === right.storageUrl;
}

function getCurrentSource(id: string, media: WorkflowMediaAsset, flow: ReactFlowInstance<WorkflowNode>) {
  const node = flow.getNode(id);
  if (!node || (node.data.kind !== 'material' && node.data.kind !== 'video') || !isSameVideo(node.data.media, media)) {
    throw new Error('视频素材已变化，请重新打开截取帧工具。');
  }
  return node;
}

export async function createVideoFrameMaterials(
  id: string,
  sourceMedia: WorkflowMediaAsset,
  frames: CapturedVideoFrame[],
  flow: ReactFlowInstance<WorkflowNode>,
  signal: AbortSignal,
  callbacks: { beforeCreate: () => void; onCreated: (nodeIds: string[]) => void },
) {
  if (!frames.length) throw new Error('请先截取至少一帧。');
  const sourceNode = getCurrentSource(id, sourceMedia, flow);
  const usedNames = flow.getNodes().flatMap(({ data }) => [
    data.referenceName ?? '',
    ...(data.referenceAssets ?? []).map((asset) => asset.referenceName),
    ...(data.storyboardFrames ?? []).map((frame) => frame.referenceName),
  ]);
  const baseName = sourceNode.data.referenceName || sourceNode.data.title || sourceMedia.name.replace(/\.[^.]+$/u, '');
  const files = frames.map(({ blob, time }, index) => {
    const name = `${baseName}_帧_${formatFrameTime(time)}_${index + 1}.png`;
    return new File([blob], name, { type: 'image/png' });
  });
  const uploadedMedia = await uploadMaterials(files, signal);
  signal.throwIfAborted();
  const currentSourceNode = getCurrentSource(id, sourceMedia, flow);
  const materials = uploadedMedia.map((media, index): WorkflowNode => {
    const frame = frames[index];
    const referenceName = createUniqueReferenceName(files[index].name, usedNames);
    usedNames.push(referenceName);
    return {
      id: `material-${crypto.randomUUID()}`,
      type: 'material',
      position: { x: 0, y: 0 },
      measured: { width: 360, height: 36 + 360 * (frame.height / frame.width) },
      data: {
        ...createNodeData('material'),
        title: referenceName,
        referenceName,
        body: `${sourceMedia.name} · ${formatFrameTime(frame.time).replace('-', ':')}`,
        media: { ...media, name: files[index].name, kind: 'image' },
        configOpen: false,
      },
    };
  });

  const sourceWidth = currentSourceNode.measured?.width ?? currentSourceNode.width ?? 360;
  const columnCount = Math.min(3, materials.length);
  const rowOffsets: number[] = [];
  let rowOffset = 0;
  for (let row = 0; row < Math.ceil(materials.length / columnCount); row += 1) {
    rowOffsets.push(rowOffset);
    const rowHeight = Math.max(...materials.slice(row * columnCount, (row + 1) * columnCount)
      .map((node) => node.measured?.height ?? 240));
    rowOffset += rowHeight + 32;
  }
  const positionedMaterials = materials.map((node, index) => ({
    ...node,
    position: {
      x: currentSourceNode.position.x + sourceWidth + 120 + (index % columnCount) * 392,
      y: currentSourceNode.position.y + rowOffsets[Math.floor(index / columnCount)],
    },
  }));
  const grouped = createWorkflowGroup([...flow.getNodes(), ...positionedMaterials], positionedMaterials.map(({ id: nodeId }) => nodeId));
  const groupedNodes = new Map(grouped?.nodes.filter((node) => positionedMaterials.some((material) => material.id === node.id))
    .map((node) => [node.id, node]));
  const nodesToAdd = positionedMaterials.map((node) => groupedNodes.get(node.id) ?? node);

  signal.throwIfAborted();
  callbacks.beforeCreate();
  flow.addNodes(nodesToAdd);
  flow.addEdges(nodesToAdd.map((node) => ({
    id: `edge-${crypto.randomUUID()}`,
    type: 'workflow',
    source: id,
    target: node.id,
    markerEnd: { type: MarkerType.ArrowClosed, color: 'rgba(255, 255, 255, 0.58)', width: 16, height: 16 },
  })));
  callbacks.onCreated(nodesToAdd.map(({ id: nodeId }) => nodeId));
  globalThis.requestAnimationFrame?.(() => {
    void flow.fitView({ nodes: [currentSourceNode, ...nodesToAdd], padding: 0.22, duration: 360 });
  });
  return nodesToAdd;
}
