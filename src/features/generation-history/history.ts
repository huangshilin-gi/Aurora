import type { WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { createUniqueReferenceName } from '../image-generation/references';
import type { GenerationHistoryEntry } from './types';

export function historyMedia(node: WorkflowNode): WorkflowMediaAsset[] {
  const media = node.data.generatedImages?.length ? node.data.generatedImages : node.data.media ? [node.data.media] : [];
  return media.filter((asset) => (asset.kind === 'image' || asset.kind === 'video') && asset.url && !asset.uploadStatus);
}

const mediaKey = (asset: WorkflowMediaAsset) => asset.storageUrl || asset.url;
const resultKey = (node: WorkflowNode) => JSON.stringify([node.data.kind, ...historyMedia(node).map(mediaKey)]);

function isCompletedResult(node: WorkflowNode): boolean {
  const { data } = node;
  if (data.kind === 'image' || data.kind === 'panorama') return Boolean(historyMedia(node).length && data.media?.kind === 'image'
    && (!data.imageGenerationStatus || data.imageGenerationStatus === 'succeeded'));
  if (data.kind === 'video') return data.media?.kind === 'video' && (!data.videoGenerationStatus || data.videoGenerationStatus === 'succeeded');
  return data.kind === 'motion' && data.media?.kind === 'video' && (data.motionCaptureStatus === 'succeeded' || data.motionCaptureOutputMode === 'depth');
}

function completedSnapshot(node: WorkflowNode, id: string): WorkflowNode {
  return {
    id: node.id, type: node.type, position: { ...node.position },
    data: { ...structuredClone(node.data), generationId: id, configOpen: false, videoTaskId: undefined,
      imageError: undefined, videoError: undefined, videoGenerationStage: undefined, motionCaptureError: undefined },
  };
}

/** Append once per result batch. Moving, editing, deleting or undoing nodes never removes an entry. */
export function collectGenerationHistory(entries: GenerationHistoryEntry[], nodes: WorkflowNode[]): GenerationHistoryEntry[] {
  const ids = new Set(entries.map((entry) => entry.id));
  const mediaKeys = new Set(entries.map((entry) => resultKey(entry.node)));
  const added: GenerationHistoryEntry[] = [];
  for (const node of nodes) {
    if (!isCompletedResult(node) || !historyMedia(node).length) continue;
    const key = resultKey(node);
    if (node.data.generationId ? ids.has(node.data.generationId) : mediaKeys.has(key)) continue;
    const id = node.data.generationId || crypto.randomUUID();
    const kind = node.data.media!.kind as 'image' | 'video';
    added.push({ id, kind, ...(node.data.generatedAt ? { createdAt: node.data.generatedAt } : {}),
      model: node.data.kind === 'motion' ? '深度动作捕捉' : kind === 'image' ? node.data.imageConfig?.model || '图像生成' : node.data.videoConfig?.model || '视频生成',
      node: completedSnapshot(node, id) });
    ids.add(id);
    mediaKeys.add(key);
  }
  return added.length ? [...entries, ...added] : entries;
}

/** A reused source node may now hold a different result; locate only the archived batch. */
export function findHistoryNode(entry: GenerationHistoryEntry, nodes: WorkflowNode[]): WorkflowNode | undefined {
  const key = resultKey(entry.node);
  return nodes.find((node) => node.data.kind === entry.node.data.kind && resultKey(node) === key
    && (node.id === entry.node.id || node.data.generationId === entry.id));
}

/** Restore a completed node without replaying generation, task polling or dangling upstream links. */
export function restoreHistoryNode(entry: GenerationHistoryEntry, nodes: WorkflowNode[], index = 0): WorkflowNode {
  const snapshot = completedSnapshot(entry.node, entry.id);
  const media = historyMedia(snapshot);
  const usedNames = nodes.flatMap((node) => [node.data.referenceName || '', ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
    ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName)]);
  return { ...snapshot, id: `${snapshot.data.kind}-${crypto.randomUUID()}`, selected: true,
    data: { ...snapshot.data, referenceName: createUniqueReferenceName(snapshot.data.referenceName || (entry.kind === 'image' ? '生成图' : '生成视频'), usedNames),
      media: media[Math.min(Math.max(0, index), media.length - 1)], linkedPromptSnapshot: undefined, group: undefined,
      motionCaptureSourceNodeId: undefined, motionCaptureProgress: undefined, motionCaptureStage: undefined,
      ...(entry.kind === 'image' ? { imageGenerationStatus: 'succeeded' as const } : snapshot.data.kind === 'motion'
        ? { motionCaptureStatus: 'succeeded' as const } : { videoGenerationStatus: 'succeeded' as const }),
    } };
}
