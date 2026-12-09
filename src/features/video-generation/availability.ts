import type { WorkflowNode } from '@/lib/workflow-types';

export const videoGenerationMaintenanceError = '中转维护暂时停用视频生成（该环境没用官方贵）';

export function isVideoGenerationEnabled() {
  return process.env.NEXT_PUBLIC_VIDEO_GENERATION_ENABLED === 'true';
}

export function assertVideoGenerationEnabled(
  id: string,
  flow: {
    getNodes: () => WorkflowNode[];
    updateNodeData: (id: string, data: Partial<WorkflowNode['data']>) => void;
  }
) {
  if (isVideoGenerationEnabled()) return;

  const node = flow.getNodes().find((item) => item.id === id && item.data.kind === 'video');
  if (!node) throw new Error('视频节点已被移除。');

  flow.updateNodeData(id, {
    videoGenerationStatus: 'failed',
    videoGenerationStage: undefined,
    videoError: videoGenerationMaintenanceError,
  });
  throw new Error(videoGenerationMaintenanceError);
}
