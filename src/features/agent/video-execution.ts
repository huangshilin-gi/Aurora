import type { AgentGenerationResult, AgentWorkflowTask } from '@/lib/workflow-types';
import { imageWorkflowSignature, runImageNodeGeneration } from '@/features/image-generation/workflow';
import { runMotionNode } from '@/features/motion-capture/workflow';
import { runVideoNodeGeneration, videoWorkflowSignature, type VideoFlow } from '@/features/video-generation/workflow';
import { runStoryboardNode } from '@/features/storyboard/workflow';
import { motionCaptureWorkflowSignature, storyboardWorkflowSignature } from './workflows';
import { assertVideoGenerationEnabled } from '@/features/video-generation/availability';

/** Execute a validated Agent workflow automatically and stop if its saved canvas changes. */
export async function runAgentVideoWorkflow(task: Extract<AgentWorkflowTask, { kind: 'video' }>, flow: VideoFlow, options: {
  signal: AbortSignal;
  flush: () => Promise<boolean>;
  onStage?: (stage: 'canvas' | 'depth' | 'generation') => void;
  wasStopped?: () => boolean;
  motion?: typeof runMotionNode;
  video?: typeof runVideoNodeGeneration;
}) {
  options.signal.throwIfAborted();
  assertVideoGenerationEnabled(task.videoNodeId, flow);
  const check = async () => {
    options.signal.throwIfAborted();
    if (!await options.flush()) throw new Error('画布尚未保存，本次自动生成已停止。请稍后重试。');
    options.signal.throwIfAborted();
    if (videoWorkflowSignature(task.videoNodeId, flow.getNodes(), flow.getEdges()) !== task.signature) {
      throw new Error('画布参数、参考素材或连线已变化，本次自动生成已停止。请检查后重新提交需求。');
    }
  };
  if (task.motionNodeId) {
    options.onStage?.('depth');
    await check();
    await (options.motion ?? runMotionNode)(task.motionNodeId, flow, { signal: options.signal });
  }
  options.signal.throwIfAborted();
  options.onStage?.('generation');
  await check();
  return (options.video ?? runVideoNodeGeneration)(task.videoNodeId, flow, { signal: options.signal, beforeSubmit: check, wasStopped: options.wasStopped,
    onTaskCreated: async () => { await options.flush(); } });
}

export async function runAgentWorkflow(task: AgentWorkflowTask, flow: VideoFlow, options: {
  signal: AbortSignal;
  flush: () => Promise<boolean>;
  onStage?: (stage: 'canvas' | 'depth' | 'generation') => void;
  wasStopped?: () => boolean;
}) {
  if (task.kind === 'storyboard') {
    options.onStage?.('canvas');
    options.signal.throwIfAborted();
    if (!await options.flush()) throw new Error('画布尚未保存，本次分镜裁切已停止。请稍后重试。');
    if (storyboardWorkflowSignature(task.storyboardNodeId, flow.getNodes(), flow.getEdges()) !== task.signature) {
      throw new Error('原图、分镜网格或连线已变化，本次裁切已停止。请检查后重新提交需求。');
    }
    const frames = await runStoryboardNode(task.storyboardNodeId, flow, options.signal);
    if (!frames.length || frames.some((frame) => frame.media.uploadStatus)) throw new Error('分镜已裁切，但有图片未能保存到素材库。');
    return { outputs: frames.map((frame) => ({ nodeId: frame.id, title: frame.referenceName, media: frame.media })) };
  }
  if (task.kind === 'motion-capture') {
    options.onStage?.('depth');
    options.signal.throwIfAborted();
    if (!await options.flush()) throw new Error('画布尚未保存，本次深度捕捉已停止。请稍后重试。');
    if (motionCaptureWorkflowSignature(task.motionNodeId, flow.getNodes(), flow.getEdges()) !== task.signature) {
      throw new Error('输入视频或深度参数已变化，本次处理已停止。请检查后重新提交需求。');
    }
    const output = await runMotionNode(task.motionNodeId, flow, { signal: options.signal });
    const node = flow.getNodes().find((item) => item.id === task.motionNodeId);
    return { outputs: [{ nodeId: task.motionNodeId, title: node?.data.title ?? task.plan.title, media: output }] };
  }
  if (task.kind === 'video') return runAgentVideoWorkflow(task, flow, options);
  options.onStage?.('generation');
  let result: AgentGenerationResult | undefined;
  await runImageNodeGeneration(task.imageNodeId, flow, {
    signal: options.signal,
    onResult: (generated) => { result = generated; },
    beforeSubmit: async () => {
      options.signal.throwIfAborted();
      if (!await options.flush()) throw new Error('画布尚未保存，本次自动生成已停止。请稍后重试。');
      options.signal.throwIfAborted();
      if (imageWorkflowSignature(task.imageNodeId, flow.getNodes(), flow.getEdges()) !== task.signature) {
        throw new Error('画布参数或参考素材已变化，本次自动生成已停止。请检查后重新提交需求。');
      }
    },
  });
  return result;
}
