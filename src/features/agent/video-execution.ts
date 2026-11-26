import type { AgentWorkflowTask } from '@/lib/workflow-types';
import { runMotionNode } from '@/features/motion-capture/workflow';
import { runVideoNodeGeneration, videoWorkflowSignature, type VideoFlow } from '@/features/video-generation/workflow';

/** No work starts until the user confirms. Recheck the agreed canvas before each stage. */
export async function runAgentVideoWorkflow(task: Extract<AgentWorkflowTask, { kind: 'video' }>, flow: VideoFlow, options: {
  signal: AbortSignal;
  flush: () => Promise<boolean>;
  motion?: typeof runMotionNode;
  video?: typeof runVideoNodeGeneration;
}) {
  const check = async () => {
    options.signal.throwIfAborted();
    if (!await options.flush()) throw new Error('画布尚未保存，未开始下一步。请保存后在画布手动生成。');
    if (videoWorkflowSignature(task.videoNodeId, flow.getNodes(), flow.getEdges()) !== task.signature) throw new Error('画布参数、参考素材或连线已变化，未提交视频。请在节点检查后手动生成。');
  };
  await check();
  if (task.motionNodeId) {
    await (options.motion ?? runMotionNode)(task.motionNodeId, flow, { signal: options.signal });
    await check();
  }
  await (options.video ?? runVideoNodeGeneration)(task.videoNodeId, flow, { signal: options.signal, beforeSubmit: check,
    onTaskCreated: async () => { await options.flush(); } });
}
