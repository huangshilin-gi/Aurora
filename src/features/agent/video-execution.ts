import type { AgentWorkflowTask } from '@/lib/workflow-types';
import { imageWorkflowSignature, runImageNodeGeneration } from '@/features/image-generation/workflow';
import { runMotionNode } from '@/features/motion-capture/workflow';
import { runVideoNodeGeneration, videoWorkflowSignature, type VideoFlow } from '@/features/video-generation/workflow';

/** Execute a validated Agent workflow automatically and stop if its saved canvas changes. */
export async function runAgentVideoWorkflow(task: Extract<AgentWorkflowTask, { kind: 'video' }>, flow: VideoFlow, options: {
  signal: AbortSignal;
  flush: () => Promise<boolean>;
  motion?: typeof runMotionNode;
  video?: typeof runVideoNodeGeneration;
}) {
  const check = async () => {
    options.signal.throwIfAborted();
    if (!await options.flush()) throw new Error('画布尚未保存，本次自动生成已停止。请稍后重试。');
    if (videoWorkflowSignature(task.videoNodeId, flow.getNodes(), flow.getEdges()) !== task.signature) {
      throw new Error('画布参数、参考素材或连线已变化，本次自动生成已停止。请检查后重新提交需求。');
    }
  };
  await check();
  if (task.motionNodeId) {
    await (options.motion ?? runMotionNode)(task.motionNodeId, flow, { signal: options.signal });
    await check();
  }
  await (options.video ?? runVideoNodeGeneration)(task.videoNodeId, flow, { signal: options.signal, beforeSubmit: check,
    onTaskCreated: async () => { await options.flush(); } });
}

export async function runAgentWorkflow(task: AgentWorkflowTask, flow: VideoFlow, options: {
  signal: AbortSignal;
  flush: () => Promise<boolean>;
}) {
  if (task.kind === 'video') return runAgentVideoWorkflow(task, flow, options);
  await runImageNodeGeneration(task.imageNodeId, flow, {
    beforeSubmit: async () => {
      options.signal.throwIfAborted();
      if (!await options.flush()) throw new Error('画布尚未保存，本次自动生成已停止。请稍后重试。');
      if (imageWorkflowSignature(task.imageNodeId, flow.getNodes(), flow.getEdges()) !== task.signature) {
        throw new Error('画布参数或参考素材已变化，本次自动生成已停止。请检查后重新提交需求。');
      }
    },
  });
}
