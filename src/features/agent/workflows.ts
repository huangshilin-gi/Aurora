import type { AgentImageSetProposal, AgentImagePlan, AgentVideoPlan, AgentWorkflowTask, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { createNodeData } from '@/components/canvas/node-palette';
import { getWorkflowBounds } from '@/lib/workflow-operations';
import { imageWorkflowSignature } from '@/features/image-generation/workflow';
import type { AgentImageAsset } from './images';
import { createUniqueReferenceName } from '@/features/image-generation/references';
import { videoWorkflowSignature } from '@/features/video-generation/workflow';

export const getAgentOutputNodeId = (task: AgentWorkflowTask) => task.kind === 'video' ? task.videoNodeId : task.imageNodeId;
export const getAgentTaskNodeIds = (task: AgentWorkflowTask) => [getAgentOutputNodeId(task), ...task.materialNodeIds, ...(task.kind === 'video' && task.motionNodeId ? [task.motionNodeId] : [])];

/** Each request creates an independent version. Original images, previous nodes and outputs stay intact. */
export function buildAgentImageWorkflow(plan: AgentImagePlan, images: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number) {
  const references = plan.referenceNames.map((name) => {
    const image = images.find((item) => item.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase() && item.canReference);
    if (!image) throw new Error(`@${name} 已失效，请重新选择素材。`);
    return image;
  });
  const bounds = getWorkflowBounds(nodes);
  const left = nodes.length ? bounds.x + bounds.width + 160 : 160;
  const top = nodes.length ? bounds.y : 120;
  const materials: WorkflowNode[] = references.map((image, index) => ({
    id: `material-${crypto.randomUUID()}`, type: 'material', position: { x: left, y: top + index * 310 },
    data: { ...createNodeData('material'), title: `素材 · @${image.referenceName}`, referenceName: image.referenceName,
      body: image.fileName, media: { ...image.media } },
  }));
  const output: WorkflowNode = { id: `image-${crypto.randomUUID()}`, type: 'image',
    position: { x: references.length ? left + 500 : left, y: top + Math.max(0, references.length - 1) * 155 },
    data: { ...createNodeData('image'), title: `V${version} · ${plan.title}`, body: plan.prompt,
      imageConfig: { prompt: plan.prompt, aspectRatio: plan.aspectRatio, size: plan.size, model: plan.model, count: plan.count ?? 1 } } };
  const connections: WorkflowEdge[] = materials.map((node) => ({ id: `edge-${crypto.randomUUID()}`, source: node.id, target: output.id,
    type: 'workflow' }));
  const newNodes = [...materials, output];
  const task: AgentWorkflowTask = { id: crypto.randomUUID(), version, plan, imageNodeId: output.id,
    materialNodeIds: materials.map((node) => node.id), status: 'ready',
    signature: imageWorkflowSignature(output.id, [...nodes, ...newNodes], [...edges, ...connections]) };
  return { nodes: newNodes, edges: connections, task };
}

export function buildAgentImageSetWorkflows(proposal: AgentImageSetProposal, images: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number) {
  if (proposal.status !== 'awaiting_confirmation' || proposal.items.length < 1 || proposal.items.length > 12) {
    throw new Error('电商套图方案状态无效，无法确认生成。');
  }
  const references = new Map<string, AgentImageAsset>();
  for (const item of proposal.items) {
    for (const name of item.plan.referenceNames) {
      const image = images.find((candidate) => candidate.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase() && candidate.canReference);
      if (!image) throw new Error(`@${name} 已失效，请重新选择素材。`);
      references.set(name.toLocaleLowerCase(), image);
    }
  }

  const bounds = getWorkflowBounds(nodes);
  const left = nodes.length ? bounds.x + bounds.width + 160 : 160;
  const top = nodes.length ? bounds.y : 120;
  const tasks: AgentWorkflowTask[] = [];
  const outputs = proposal.items.map((item, index): WorkflowNode => {
    const column = index % 4;
    const row = Math.floor(index / 4);
    const output: WorkflowNode = {
      id: `image-${proposal.id}-${item.id}`,
      type: 'image',
      position: { x: left + column * 420, y: top + row * 520 },
      data: { ...createNodeData('image'), title: item.plan.title, body: item.plan.prompt,
        imageConfig: { prompt: item.plan.prompt, aspectRatio: item.plan.aspectRatio, size: item.plan.size, model: item.plan.model, count: 1 },
        referenceAssets: item.plan.referenceNames.map((name) => {
          const image = references.get(name.toLocaleLowerCase());
          if (!image) throw new Error(`@${name} 已失效，请重新选择素材。`);
          return { id: `set-${proposal.id}-${item.id}-${crypto.randomUUID()}`, referenceName: image.referenceName, media: { ...image.media } };
        }) },
    };
    const task: AgentWorkflowTask = { id: crypto.randomUUID(), kind: 'image', version: version + index, plan: item.plan, imageNodeId: output.id,
      materialNodeIds: [], status: 'ready',
      signature: imageWorkflowSignature(output.id, [...nodes, output], edges) };
    tasks.push(task);
    return output;
  });
  return { nodes: outputs, edges: [], tasks };
}

export function getAgentTaskStatus(task: AgentWorkflowTask, nodes: WorkflowNode[], edges: WorkflowEdge[]): AgentWorkflowTask['status'] {
  const node = nodes.find((item) => item.id === getAgentOutputNodeId(task));
  if (!node) return 'stale';
  if (task.kind === 'video') {
    if (node.data.videoGenerationStatus === 'generating' || (task.motionNodeId && nodes.some((item) => item.id === task.motionNodeId && item.data.motionCaptureStatus === 'processing'))) return 'generating';
    if (node.data.videoGenerationStatus === 'succeeded' && node.data.media) return 'succeeded';
    if (node.data.videoGenerationStatus === 'failed') return 'failed';
    if (task.status === 'ready' && videoWorkflowSignature(task.videoNodeId, nodes, edges) !== task.signature) return 'stale';
    return task.status;
  }
  if (node.data.imageGenerationStatus === 'generating') return 'generating';
  if (node.data.imageGenerationStatus === 'succeeded' && node.data.media) return 'succeeded';
  if (node.data.imageGenerationStatus === 'failed') return 'failed';
  if (task.status === 'ready' && imageWorkflowSignature(task.imageNodeId, nodes, edges) !== task.signature) return 'stale';
  // Reloading never resumes or retries a paid request.
  if (task.status === 'generating') return 'failed';
  return task.status;
}

export function buildAgentVideoWorkflow(plan: AgentVideoPlan, assets: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number, provider = 'xcmapi') {
  const refs = plan.referenceNames.map((name) => {
    const asset = assets.find((item) => item.canReference && item.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (!asset) throw new Error(`@${name} 已失效，请重新选择素材。`);
    return asset;
  });
  const bounds = getWorkflowBounds(nodes);
  const left = nodes.length ? bounds.x + bounds.width + 160 : 160;
  const top = nodes.length ? bounds.y : 120;
  const materials: WorkflowNode[] = refs.map((asset, index) => ({ id: `material-${crypto.randomUUID()}`, type: 'material', position: { x: left, y: top + index * 310 },
    data: { ...createNodeData('material'), title: `素材 · @${asset.referenceName}`, referenceName: asset.referenceName, body: asset.fileName, media: { ...asset.media } } }));
  const source = materials.find((node) => node.data.referenceName === plan.sourceVideoName && node.data.media?.kind === 'video');
  if ((plan.useDepth || plan.sourceVideoName !== null) && !source) throw new Error('主要参考视频已失效，请重新选择。');
  const motion: WorkflowNode | undefined = plan.useDepth && source ? { id: `motion-${crypto.randomUUID()}`, type: 'motion',
    position: { x: left + 500, y: source.position.y }, data: { ...createNodeData('motion'), title: `V${version} · 深度捕捉`,
      referenceName: createUniqueReferenceName('深度视频', [...assets.map((asset) => asset.referenceName), ...nodes.map((node) => node.data.referenceName || '')]),
      motionCaptureSourceNodeId: source.id, motionCaptureConfig: { quality: 'medium', contrast: 1, invert: false } } } : undefined;
  const prompt = motion ? plan.prompt.replace(/@([\p{L}\p{N}_-]{1,32})/gu, (token, name: string) => name.toLocaleLowerCase() === plan.sourceVideoName?.toLocaleLowerCase() ? `@${motion.data.referenceName}` : token) : plan.prompt;
  const output: WorkflowNode = { id: `video-${crypto.randomUUID()}`, type: 'video',
    position: { x: left + (motion ? 1000 : refs.length ? 500 : 0), y: top + Math.max(0, refs.length - 1) * 155 },
    data: { ...createNodeData('video'), title: `V${version} · ${plan.title}`, body: prompt,
      videoConfig: { provider, model: plan.model, resolution: plan.resolution, aspectRatio: plan.aspectRatio, duration: plan.duration } } };
  const connections: WorkflowEdge[] = materials.map((node) => ({ id: `edge-${crypto.randomUUID()}`, type: 'workflow', source: node.id,
    target: motion && node.id === source?.id ? motion.id : output.id }));
  if (motion) connections.push({ id: `edge-${crypto.randomUUID()}`, type: 'workflow', source: motion.id, target: output.id });
  const newNodes = [...materials, ...(motion ? [motion] : []), output];
  const task: AgentWorkflowTask = { id: crypto.randomUUID(), kind: 'video', version, plan, videoNodeId: output.id, motionNodeId: motion?.id,
    materialNodeIds: materials.map((node) => node.id), status: 'ready', signature: videoWorkflowSignature(output.id, [...nodes, ...newNodes], [...edges, ...connections]) };
  return { nodes: newNodes, edges: connections, task };
}
