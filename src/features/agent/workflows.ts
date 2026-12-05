import type { AgentImageSetProposal, AgentImagePlan, AgentMotionCapturePlan, AgentStoryboardPlan, AgentVideoPlan, AgentWorkflowTask, NodeReferenceAsset, WorkflowEdge, WorkflowEdgeImageReference, WorkflowNode } from '@/lib/workflow-types';
import { createNodeData } from '@/components/canvas/node-palette';
import { getWorkflowBounds } from '@/lib/workflow-operations';
import { getImageReferences, imageWorkflowSignature } from '@/features/image-generation/workflow';
import { imageAssetKey, type AgentImageAsset } from './images';
import { createUniqueReferenceName } from '@/features/image-generation/references';
import { videoWorkflowSignature } from '@/features/video-generation/workflow';
import { getWorkflowImageSource } from '@/lib/workflow-reference-assets';

export const getAgentOutputNodeId = (task: AgentWorkflowTask) => task.kind === 'video' ? task.videoNodeId
  : task.kind === 'storyboard' ? task.storyboardNodeId
    : task.kind === 'motion-capture' ? task.motionNodeId
      : task.imageNodeId;
export const getAgentTaskNodeIds = (task: AgentWorkflowTask) => [getAgentOutputNodeId(task), ...task.materialNodeIds,
  ...(task.kind === 'video' && task.motionNodeId ? [task.motionNodeId] : [])];

export function storyboardWorkflowSignature(id: string, nodes: WorkflowNode[], edges: WorkflowEdge[]) {
  const node = nodes.find((item) => item.id === id && item.data.kind === 'storyboard');
  if (!node) return '';
  const sourceNode = node.data.storyboardSourceNodeId ? nodes.find((item) => item.id === node.data.storyboardSourceNodeId) : undefined;
  const media = node.data.storyboardSourceIsDirect ? node.data.media : sourceNode?.data.media;
  return JSON.stringify({
    rows: node.data.storyboardRows,
    columns: node.data.storyboardColumns,
    sourceNodeId: node.data.storyboardSourceNodeId,
    sourceIsDirect: node.data.storyboardSourceIsDirect,
    source: media ? imageAssetKey(media) : undefined,
    connected: sourceNode ? edges.some((edge) => edge.source === sourceNode.id && edge.target === id) : false,
  });
}

export function motionCaptureWorkflowSignature(id: string, nodes: WorkflowNode[], edges: WorkflowEdge[]) {
  const node = nodes.find((item) => item.id === id && item.data.kind === 'motion');
  if (!node) return '';
  const sourceNode = node.data.motionCaptureSourceNodeId ? nodes.find((item) => item.id === node.data.motionCaptureSourceNodeId) : undefined;
  const media = node.data.motionCaptureSourceIsDirect ? node.data.motionCaptureInputMedia : sourceNode?.data.media;
  return JSON.stringify({
    config: node.data.motionCaptureConfig,
    sourceNodeId: node.data.motionCaptureSourceNodeId,
    sourceIsDirect: node.data.motionCaptureSourceIsDirect,
    source: media ? imageAssetKey(media) : undefined,
    connected: sourceNode ? edges.some((edge) => edge.source === sourceNode.id && edge.target === id) : false,
  });
}

function buildAgentImageReferences(plan: AgentImagePlan, targetId: string, images: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], target?: WorkflowNode) {
  const canvasNodes = new Map(nodes.map((node) => [node.id, node]));
  const existing = target ? getImageReferences(targetId, nodes, edges.filter((edge) => edge.target !== targetId || !edge.data?.imageReferences)) : [];
  const existingEdges = new Map(edges.filter((edge) => edge.target === targetId && edge.data?.imageReferences).map((edge) => [edge.source, edge]));
  const linked = new Map<string, WorkflowEdgeImageReference[]>();
  const referenceAssets: NodeReferenceAsset[] = [];
  for (const name of plan.referenceNames) {
    const sameName = (reference: { referenceName: string }) => reference.referenceName.toLowerCase() === name.toLowerCase();
    const image = images.find((asset) => asset.mediaKind === 'image' && asset.canReference && sameName(asset));
    const source = image?.canvasSource;
    const old = target?.data.referenceAssets?.find((asset) => !asset.sourceNodeId && sameName(asset));
    if (existing.some((reference) => reference.canReference && sameName(reference)
      && !old && (!source || reference.nodeId === source.nodeId))) continue;
    if (source && source.nodeId !== targetId) {
      const current = getWorkflowImageSource(canvasNodes.get(source.nodeId), source.image);
      if (!current || current.uploadStatus || imageAssetKey(current) !== imageAssetKey(image.media)) {
        throw new Error(`@${name} 已变化，请重新选择素材。`);
      }
      const references = linked.get(source.nodeId) ?? [];
      references.push({ referenceName: image.referenceName, source: source.image });
      linked.set(source.nodeId, references);
      continue;
    }
    if (old && !old.media.uploadStatus && (!image || imageAssetKey(old.media) === imageAssetKey(image.media))) {
      referenceAssets.push(old);
      continue;
    }
    if (!image) throw new Error(`@${name} 已失效，请重新选择素材。`);
    referenceAssets.push({ id: `reference-${crypto.randomUUID()}`, referenceName: name, media: { ...image.media } });
  }
  const connections: WorkflowEdge[] = [...linked].map(([source, imageReferences]) => ({
    id: existingEdges.get(source)?.id ?? `edge-${crypto.randomUUID()}`,
    source, target: targetId, type: 'workflow', data: { imageReferences },
  }));
  return { referenceAssets, connections };
}

export function buildAgentImageRevision(plan: AgentImagePlan, target: WorkflowNode, images: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number) {
  const { referenceAssets, connections } = buildAgentImageReferences(plan, target.id, images, nodes, edges, target);
  const nextEdges = [...edges.filter((edge) => edge.target !== target.id || !edge.data?.imageReferences), ...connections];
  const updated = { ...target, data: { ...target.data, body: plan.prompt, referenceAssets, imageError: undefined,
    imageConfig: { prompt: plan.prompt, model: plan.model, size: plan.size, aspectRatio: plan.aspectRatio, count: 1 } } };
  const nextNodes = nodes.map((node) => node.id === target.id ? updated : node);
  const task: AgentWorkflowTask = { id: crypto.randomUUID(), kind: 'image', revision: true, version, plan,
    imageNodeId: target.id, materialNodeIds: [], status: 'ready', signature: imageWorkflowSignature(target.id, nextNodes, nextEdges) };
  return { nodes: nextNodes, edges: nextEdges, target: updated, task };
}

function buildAgentImageNode(plan: AgentImagePlan, images: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number, output: Pick<WorkflowNode, 'id' | 'position'>) {
  const { referenceAssets, connections } = buildAgentImageReferences(plan, output.id, images, nodes, edges);
  const node: WorkflowNode = { ...output, type: 'image',
    data: { ...createNodeData('image'), title: plan.title, body: plan.prompt, referenceAssets,
      imageConfig: { prompt: plan.prompt, aspectRatio: plan.aspectRatio, size: plan.size, model: plan.model, count: plan.count ?? 1 } } };
  const task: AgentWorkflowTask = { id: crypto.randomUUID(), kind: 'image', version, plan, imageNodeId: node.id,
    materialNodeIds: [], status: 'ready', signature: imageWorkflowSignature(node.id, [...nodes, node], [...edges, ...connections]) };
  return { node, task, connections };
}

/** Each request creates an independent version. Original images, previous nodes and outputs stay intact. */
export function buildAgentImageWorkflow(plan: AgentImagePlan, images: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number) {
  const bounds = getWorkflowBounds(nodes);
  const { node, task, connections } = buildAgentImageNode(plan, images, nodes, edges, version, {
    id: `image-${crypto.randomUUID()}`,
    position: { x: nodes.length ? bounds.x + bounds.width + 160 : 160, y: nodes.length ? bounds.y : 120 },
  });
  return { nodes: [node], edges: connections, task };
}

export function buildAgentImageSetWorkflows(proposal: AgentImageSetProposal, images: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number) {
  if (proposal.items.length < 1 || proposal.items.length > 12) {
    throw new Error('图片方案无效，无法生成。');
  }
  const bounds = getWorkflowBounds(nodes);
  const left = nodes.length ? bounds.x + bounds.width + 160 : 160;
  const top = nodes.length ? bounds.y : 120;
  const outputs = proposal.items.map((item, index) =>
    buildAgentImageNode({ ...item.plan, count: 1 }, images, nodes, edges, version + index, {
      id: `image-${proposal.id}-${item.id}`,
      position: { x: left + (index % 4) * 420, y: top + Math.floor(index / 4) * 520 },
    }));
  return { nodes: outputs.map(({ node }) => node), edges: outputs.flatMap(({ connections }) => connections), tasks: outputs.map(({ task }) => task) };
}

export function getAgentTaskStatus(task: AgentWorkflowTask, nodes: WorkflowNode[], edges: WorkflowEdge[]): AgentWorkflowTask['status'] {
  if (task.result || task.status === 'cancelled' || (task.revision && task.status === 'failed')) return task.status;
  const node = nodes.find((item) => item.id === getAgentOutputNodeId(task));
  if (!node) return 'stale';
  if (task.kind === 'storyboard') {
    if (node.data.storyboardStatus === 'processing') return 'generating';
    if (node.data.storyboardStatus === 'succeeded' && node.data.storyboardFrames?.length) return 'succeeded';
    if (node.data.storyboardStatus === 'failed') return 'failed';
    if (task.status === 'ready' && storyboardWorkflowSignature(task.storyboardNodeId, nodes, edges) !== task.signature) return 'stale';
    return task.status === 'generating' ? 'failed' : task.status;
  }
  if (task.kind === 'motion-capture') {
    if (node.data.motionCaptureStatus === 'processing') return 'generating';
    if (node.data.motionCaptureStatus === 'succeeded' && node.data.media?.kind === 'video') return 'succeeded';
    if (node.data.motionCaptureStatus === 'failed') return 'failed';
    if (task.status === 'ready' && motionCaptureWorkflowSignature(task.motionNodeId, nodes, edges) !== task.signature) return 'stale';
    return task.status === 'generating' ? 'failed' : task.status;
  }
  if (task.kind === 'video') {
    if (node.data.videoGenerationStatus === 'generating' || (task.motionNodeId && nodes.some((item) => item.id === task.motionNodeId && item.data.motionCaptureStatus === 'processing'))) return 'generating';
    if (node.data.videoGenerationStatus === 'succeeded' && node.data.media) return 'succeeded';
    if (node.data.videoGenerationStatus === 'failed') return 'failed';
    if (task.status === 'ready' && videoWorkflowSignature(task.videoNodeId, nodes, edges) !== task.signature) return 'stale';
    return task.status;
  }
  if (node.data.imageGenerationStatus === 'generating') return 'generating';
  if (task.revision && task.status === 'ready') return imageWorkflowSignature(task.imageNodeId, nodes, edges) !== task.signature ? 'stale' : 'ready';
  if (node.data.imageGenerationStatus === 'succeeded' && node.data.media) return 'succeeded';
  if (node.data.imageGenerationStatus === 'failed') return 'failed';
  if (task.status === 'ready' && imageWorkflowSignature(task.imageNodeId, nodes, edges) !== task.signature) return 'stale';
  // Reloading never resumes or retries a paid request.
  if (task.status === 'generating') return 'failed';
  return task.status;
}

function nextAgentNodePosition(nodes: WorkflowNode[]) {
  const bounds = getWorkflowBounds(nodes);
  return { x: nodes.length ? bounds.x + bounds.width + 160 : 160, y: nodes.length ? bounds.y : 120 };
}

function getUsedReferenceNames(nodes: WorkflowNode[]) {
  return nodes.flatMap((node) => [node.data.referenceName ?? '',
    ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
    ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName)]).filter(Boolean);
}

export function buildAgentStoryboardWorkflow(plan: AgentStoryboardPlan, assets: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number) {
  const asset = assets.find((item) => item.mediaKind === 'image' && item.canReference
    && item.referenceName.toLocaleLowerCase() === plan.sourceImageName.toLocaleLowerCase());
  if (!asset) throw new Error(`@${plan.sourceImageName} 已失效，请重新选择图片。`);
  const sourceNode = asset.canvasNodeId ? nodes.find((node) => node.id === asset.canvasNodeId
    && node.data.media?.kind === 'image' && imageAssetKey(node.data.media) === imageAssetKey(asset.media)) : undefined;
  const node: WorkflowNode = {
    id: `storyboard-${crypto.randomUUID()}`,
    type: 'storyboard',
    position: nextAgentNodePosition(nodes),
    data: {
      ...createNodeData('storyboard'),
      title: plan.title,
      media: { ...asset.media },
      storyboardSourceNodeId: sourceNode?.id,
      storyboardSourceIsDirect: !sourceNode,
      storyboardRows: plan.rows,
      storyboardColumns: plan.columns,
    },
  };
  const connections: WorkflowEdge[] = sourceNode ? [{ id: `edge-${crypto.randomUUID()}`, type: 'workflow', source: sourceNode.id, target: node.id }] : [];
  const nextNodes = [...nodes, node];
  const nextEdges = [...edges, ...connections];
  const task: AgentWorkflowTask = { id: crypto.randomUUID(), kind: 'storyboard', version, plan, storyboardNodeId: node.id,
    materialNodeIds: [], status: 'ready', signature: storyboardWorkflowSignature(node.id, nextNodes, nextEdges) };
  return { nodes: [node], edges: connections, task };
}

export function buildAgentMotionCaptureWorkflow(plan: AgentMotionCapturePlan, assets: AgentImageAsset[], nodes: WorkflowNode[], edges: WorkflowEdge[], version: number) {
  const asset = assets.find((item) => item.mediaKind === 'video' && item.canReference
    && item.referenceName.toLocaleLowerCase() === plan.sourceVideoName.toLocaleLowerCase());
  if (!asset) throw new Error(`@${plan.sourceVideoName} 已失效，请重新选择视频。`);
  if (asset.durationSeconds && asset.durationSeconds > 60) throw new Error('深度捕捉仅支持不超过 60 秒的视频。');
  const sourceNode = asset.canvasNodeId ? nodes.find((node) => node.id === asset.canvasNodeId
    && node.data.media?.kind === 'video' && imageAssetKey(node.data.media) === imageAssetKey(asset.media)) : undefined;
  const position = nextAgentNodePosition(nodes);
  const node: WorkflowNode = {
    id: `motion-${crypto.randomUUID()}`,
    type: 'motion',
    position: { ...position, x: position.x + 500 },
    data: {
      ...createNodeData('motion'),
      title: plan.title,
      ...(sourceNode ? { motionCaptureSourceNodeId: sourceNode.id, motionCaptureSourceIsDirect: false }
        : { motionCaptureInputMedia: { ...asset.media }, motionCaptureSourceIsDirect: true }),
      motionCaptureConfig: { quality: plan.quality, contrast: plan.contrast, invert: plan.invert },
    },
  };
  const connections: WorkflowEdge[] = sourceNode ? [{ id: `edge-${crypto.randomUUID()}`, type: 'workflow', source: sourceNode.id, target: node.id }] : [];
  const task: AgentWorkflowTask = { id: crypto.randomUUID(), kind: 'motion-capture', version, plan, motionNodeId: node.id,
    materialNodeIds: [], status: 'ready', signature: motionCaptureWorkflowSignature(node.id, [...nodes, node], [...edges, ...connections]) };
  return { nodes: [node], edges: connections, task };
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
