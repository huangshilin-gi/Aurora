import type { WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { createUniqueReferenceName } from '@/features/image-generation/references';
import type { captureMotion } from './client';
import { resolveMotionCaptureConfig } from './types';

export type MotionFlow = {
  getNodes: () => WorkflowNode[];
  getEdges: () => WorkflowEdge[];
  updateNodeData: (id: string, data: Partial<WorkflowNode['data']>) => void;
};

const operations = new Map<string, AbortController>();
export const cancelMotionNode = (id: string) => operations.get(id)?.abort();

export async function runMotionNode(id: string, flow: MotionFlow, options: {
  signal: AbortSignal;
  capture?: typeof captureMotion;
  onProgress?: (progress: number, stage: string) => void;
}) {
  const node = flow.getNodes().find((item) => item.id === id && item.data.kind === 'motion');
  if (!node) throw new Error('深度捕捉节点已被移除。');
  if (operations.has(id) || node.data.motionCaptureStatus === 'processing') throw new Error('深度捕捉正在进行，请勿重复处理。');
  const ids = new Set(flow.getEdges().filter((edge) => edge.target === id).map((edge) => edge.source));
  const sources = flow.getNodes().filter((item) => ids.has(item.id) && item.data.media?.kind === 'video');
  const source = sources.find((item) => item.id === node.data.motionCaptureSourceNodeId) ?? (sources.length === 1 ? sources[0] : undefined);
  const direct = node.data.motionCaptureSourceIsDirect && node.data.motionCaptureInputMedia?.kind === 'video'
    ? node.data.motionCaptureInputMedia : undefined;
  const media = direct ?? source?.data.media;
  if (media?.kind !== 'video') throw new Error('请连接一个视频素材，或直接上传视频。');
  if (media.durationSeconds && media.durationSeconds > 60) throw new Error('深度处理仅支持不超过 60 秒的视频。');
  const config = resolveMotionCaptureConfig(node.data.motionCaptureConfig);
  const controller = new AbortController();
  const signal = AbortSignal.any([options.signal, controller.signal]);
  signal.throwIfAborted();
  operations.set(id, controller);
  flow.updateNodeData(id, { motionCaptureStatus: 'processing', motionCaptureError: undefined, motionCaptureProgress: 0, motionCaptureStage: '正在读取视频' });
  try {
    const capture = options.capture ?? (await import('./client')).captureMotion;
    signal.throwIfAborted();
    const output = await capture({ media, config, signal, onProgress: (progress, stage) => {
      if (signal.aborted || !flow.getNodes().some((item) => item.id === id)) return;
      flow.updateNodeData(id, { motionCaptureProgress: progress, motionCaptureStage: stage });
      options.onProgress?.(progress, stage);
    } });
    signal.throwIfAborted();
    const current = flow.getNodes().find((item) => item.id === id);
    const currentNodes = flow.getNodes();
    const currentSource = source ? currentNodes.find((item) => item.id === source.id) : undefined;
    const sourceChanged = direct
      ? !current?.data.motionCaptureSourceIsDirect || current.data.motionCaptureInputMedia?.kind !== 'video'
        || current.data.motionCaptureInputMedia.url !== media.url || current.data.motionCaptureInputMedia.storageUrl !== media.storageUrl
      : !source || !currentSource || currentSource.data.media?.kind !== 'video'
        || currentSource.data.media.url !== media.url || currentSource.data.media.storageUrl !== media.storageUrl
        || !flow.getEdges().some((edge) => edge.source === source.id && edge.target === id);
    if (!current || sourceChanged
      || JSON.stringify(resolveMotionCaptureConfig(current.data.motionCaptureConfig)) !== JSON.stringify(config)
      || (!direct && current.data.motionCaptureSourceNodeId && current.data.motionCaptureSourceNodeId !== source?.id)) {
      throw new Error('深度配置、输入视频或连线已变化，请重新处理。');
    }
    const usedNames = flow.getNodes().filter((item) => item.id !== id).flatMap((item) => [item.data.referenceName ?? '', ...(item.data.storyboardFrames ?? []).map((frame) => frame.referenceName)]);
    flow.updateNodeData(id, { media: output, motionCaptureOutputMode: 'depth', motionCaptureStatus: 'succeeded', motionCaptureError: undefined,
      generationId: crypto.randomUUID(), generatedAt: Date.now(),
      motionCaptureProgress: 100, motionCaptureStage: '处理完成', referenceName: current.data.referenceName || createUniqueReferenceName('动作捕捉', usedNames) });
    return output;
  } catch (error) {
    if (flow.getNodes().some((item) => item.id === id)) flow.updateNodeData(id, { motionCaptureStatus: 'failed',
      motionCaptureError: signal.aborted ? '已取消处理，可以重新开始。' : error instanceof Error ? error.message : '深度处理失败。' });
    throw error;
  } finally { operations.delete(id); }
}
