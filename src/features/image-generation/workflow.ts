import type { AgentGenerationResult, ImageNodeConfig, WorkflowEdge, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { defaultImageNodeConfig } from '@/components/canvas/node-palette';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import { createUniqueReferenceName, extractMentionedReferenceNames, getSupportedImageMimeType, referenceNamePattern, type StoryboardReferenceGridPreview } from './references';
import { isImageCount } from './count';
import { getUploadedReferenceNodes, withUploadedReferenceMentions } from '@/features/node-references/references';
import { getFixedImagePresetAspectRatio, getImagePresetLabel, getPresetReferencePrompt, isPromptSkillPreset, withImagePresetTag } from './presets';
import { distributeImageBatchResults } from './batch-results';
import { resizeWorkflowGroup } from '@/lib/workflow-groups';
import { fetchWithPointsUpdate } from '@/features/points/balance';
import { getWorkflowImageSource } from '@/lib/workflow-reference-assets';
import { getLinkedPromptText, syncLinkedPrompt } from '@/lib/workflow-prompts';

export type ImageReferenceCandidate = {
  nodeId: string;
  referenceName: string;
  fileName: string;
  mediaKind: 'image';
  mimeType: string;
  url: string;
  storageUrl?: string;
  canReference: boolean;
  storyboardGridPreview?: StoryboardReferenceGridPreview;
};

export { syncLinkedPrompt } from '@/lib/workflow-prompts';

export function getImageNodeConfig(node: WorkflowNode, nodes: WorkflowNode[], edges: WorkflowEdge[]): ImageNodeConfig {
  const linkedPrompt = getLinkedPromptText(node.id, nodes, edges);
  const config = { ...defaultImageNodeConfig, ...node.data.imageConfig };
  const prompt = syncLinkedPrompt(config.prompt, node.data.linkedPromptSnapshot ?? '', linkedPrompt);
  return { ...config, prompt: withImagePresetTag(prompt, node.data.imagePresetId) };
}

export function getImageReferences(id: string, nodes: WorkflowNode[], edges: WorkflowEdge[]): ImageReferenceCandidate[] {
  const incoming = edges.filter((edge) => edge.target === id);
  const direct = new Set(incoming.filter((edge) => !edge.data?.imageReferences).map((edge) => edge.source));
  const prompts = new Set(nodes.filter((node) => direct.has(node.id) && node.data.kind === 'prompt').map((node) => node.id));
  const sources = new Set([...direct, ...edges.filter((edge) => prompts.has(edge.target)).map((edge) => edge.source)]);
  const uploaded = getUploadedReferenceNodes(id, nodes, sources);
  const imageCandidate = (nodeId: string, referenceName: string, media: WorkflowMediaAsset): ImageReferenceCandidate => {
    const mimeType = getSupportedImageMimeType(media.mimeType, media.name);
    return { nodeId, referenceName, fileName: media.name, mediaKind: 'image',
      mimeType: mimeType ?? media.mimeType, url: getWorkflowMediaUrl(media), storageUrl: media.storageUrl,
      canReference: Boolean(mimeType && referenceNamePattern.test(referenceName) && !media.uploadStatus) };
  };
  const candidates = [...nodes.filter((node) => sources.has(node.id)), ...uploaded].flatMap((node) => {
    if (node.data.kind === 'storyboard') {
      return (node.data.storyboardFrames ?? []).flatMap((frame) => frame.media.kind === 'image'
        ? [imageCandidate(frame.id, frame.referenceName, frame.media)] : []);
    }
    const media = node.data.media;
    if (media?.kind !== 'image') return [];
    const referenceName = node.data.referenceName?.trim()
      || (node.data.kind === 'image' || node.data.kind === 'panorama' ? `图像-${node.id.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(-24)}` : '');
    return [imageCandidate(node.id, referenceName, media)];
  });
  for (const edge of incoming) {
    if (!edge.data?.imageReferences) continue;
    const node = nodes.find(({ id: sourceId }) => sourceId === edge.source);
    for (const { referenceName, source } of edge.data.imageReferences) {
      const media = getWorkflowImageSource(node, source);
      if (media && !candidates.some((ref) => ref.referenceName.toLowerCase() === referenceName.toLowerCase()
        && (ref.storageUrl ?? ref.url) === (media.storageUrl ?? media.url))) {
        candidates.push(imageCandidate(`${edge.id}-${referenceName}`, referenceName, media));
      }
    }
  }
  return candidates;
}

/** Collapse connected storyboard frames to one thumbnail while keeping the full candidate list for @ lookup. */
export function getImageReferencePreviewCandidates(candidates: ImageReferenceCandidate[], nodes: WorkflowNode[]): ImageReferenceCandidate[] {
  const storyboardFrameIds = new Set<string>();
  const storyboardPreviews = nodes.flatMap((node) => {
    const frames = node.data.kind === 'storyboard' ? node.data.storyboardFrames ?? [] : [];
    if (!frames.length) return [];

    const frameCandidates = frames.flatMap((frame) => {
      const candidate = candidates.find(({ nodeId }) => nodeId === frame.id);
      if (!candidate) return [];
      storyboardFrameIds.add(candidate.nodeId);
      return [candidate];
    });
    if (!frameCandidates.length) return [];

    const sourceNode = node.data.storyboardSourceNodeId
      ? nodes.find(({ id }) => id === node.data.storyboardSourceNodeId)
      : undefined;
    const sourceMedia = node.data.storyboardSourceIsDirect || !node.data.storyboardSourceNodeId
      ? node.data.media
      : sourceNode?.data.media;
    const previewMedia = sourceMedia?.kind === 'image' && sourceMedia.url ? sourceMedia : undefined;
    const rows = Math.max(1, Math.min(6, node.data.storyboardRows ?? Math.max(...frames.map(({ row }) => row))));
    const columns = Math.max(1, Math.min(6, node.data.storyboardColumns ?? Math.max(...frames.map(({ column }) => column))));
    const title = node.data.title || '分镜';

    return [{
      ...frameCandidates[0],
      nodeId: `storyboard-preview-${node.id}`,
      referenceName: '',
      fileName: title,
      url: previewMedia ? getWorkflowMediaUrl(previewMedia) : frameCandidates[0].url,
      storageUrl: previewMedia?.storageUrl,
      canReference: false,
      storyboardGridPreview: { title, rows, columns, frameCount: frameCandidates.length },
    }];
  });

  return [...candidates.filter(({ nodeId }) => !storyboardFrameIds.has(nodeId)), ...storyboardPreviews];
}

export function selectImageReferences(prompt: string, candidates: ImageReferenceCandidate[]): ImageReferenceCandidate[] {
  const names = extractMentionedReferenceNames(prompt);
  if (names.length > 16) throw new Error('一次最多引用 16 张图片。');
  return names.map((name) => {
    const matches = candidates.filter((candidate) => candidate.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (matches.length > 1) throw new Error(`@${name} 对应多个素材，请修改为唯一引用名。`);
    if (!matches[0]?.canReference) throw new Error(`找不到可用的 @${name}，请检查上传状态、素材和连线。`);
    return matches[0];
  });
}

/** The confirmation is valid only for the exact prompt, options and image sources shown to the user. */
export function imageWorkflowSignature(id: string, nodes: WorkflowNode[], edges: WorkflowEdge[]): string {
  const node = nodes.find((item) => item.id === id && item.data.kind === 'image');
  if (!node) return '';
  const config = getImageNodeConfig(node, nodes, edges);
  const references = getImageReferences(id, nodes, edges);
  const uploads = node.data.referenceAssets?.filter((asset) => !asset.sourceNodeId).map((asset) => asset.id).sort();
  return JSON.stringify({ config, imagePresetId: node.data.imagePresetId,
    ...(uploads?.length ? { uploads } : {}),
    references: references.map((ref) => ({ name: ref.referenceName, source: ref.storageUrl ?? ref.url, valid: ref.canReference })).sort((a, b) => a.name.localeCompare(b.name)) });
}

type ImageGenerationFlow = {
  getNodes: () => WorkflowNode[];
  getEdges: () => WorkflowEdge[];
  updateNodeData: (id: string, data: Partial<WorkflowNode['data']>) => void;
  setNodes?: (update: (nodes: WorkflowNode[]) => WorkflowNode[]) => void;
  addEdges?: (edges: WorkflowEdge[]) => void;
  fitView?: (options: { nodes: WorkflowNode[]; padding: number; duration: number }) => Promise<boolean>;
};

const activeGenerations = new Set<string>();

function placeImageBatch(flow: ImageGenerationFlow, batch: NonNullable<ReturnType<typeof distributeImageBatchResults>>): boolean {
  if (!flow.setNodes || !flow.addEdges) return false;
  const { firstNode, addedNodes, addedEdges, group } = batch;
  flow.setNodes((items) => {
    if (!items.some((item) => item.id === firstNode.id)) return items;
    const updated = resizeWorkflowGroup(items, group.id, group.bounds);
    return [...updated.map((item) => item.id === firstNode.id ? { ...item, selected: false, data: firstNode.data } : item), ...addedNodes];
  });
  flow.addEdges(addedEdges);
  if (flow.fitView) requestAnimationFrame(() => {
    void flow.fitView!({ nodes: [firstNode, ...addedNodes], padding: 0.22, duration: 360 });
  });
  return true;
}

export function prepareMissingImageNodes(id: string, flow: ImageGenerationFlow): void {
  const nodes = flow.getNodes();
  const node = nodes.find((item) => item.id === id && item.data.kind === 'image');
  const { generatedImages, imageConfig } = node?.data ?? {};
  if (!node || activeGenerations.has(id) || node.data.imageGenerationStatus !== 'succeeded'
    || !generatedImages?.length || !imageConfig || !isImageCount(imageConfig.count) || generatedImages.length >= imageConfig.count) return;
  const batch = distributeImageBatchResults(id, generatedImages, nodes, flow.getEdges(), {
    ...node.data, imageConfig, generatedAt: node.data.generatedAt ?? Date.now(),
  });
  if (batch) placeImageBatch(flow, batch);
}

/** Both the node toolbar and Agent call this runner; nothing calls it merely by creating a node. */
export async function runImageNodeGeneration(id: string, flow: ImageGenerationFlow, options: {
  config?: ImageNodeConfig;
  beforeSubmit?: () => Promise<void>;
  onResult?: (result: AgentGenerationResult) => void;
  signal?: AbortSignal;
} = {}): Promise<WorkflowMediaAsset[]> {
  options.signal?.throwIfAborted();
  const node = flow.getNodes().find((item) => item.id === id && item.data.kind === 'image');
  if (!node) throw new Error('生图节点已被移除。');
  if (activeGenerations.has(id) || node.data.imageGenerationStatus === 'generating') throw new Error('该节点正在生成，请勿重复提交。');
  const requestedConfig = options.config ?? getImageNodeConfig(node, flow.getNodes(), flow.getEdges());
  const usesPromptSkill = isPromptSkillPreset(node.data.imagePresetId);
  const config = { ...defaultImageNodeConfig, ...requestedConfig,
    aspectRatio: getFixedImagePresetAspectRatio(node.data.imagePresetId) ?? requestedConfig.aspectRatio,
    prompt: withImagePresetTag(requestedConfig.prompt, node.data.imagePresetId) };
  if (!config.prompt.trim() || config.prompt.length > 32_000) throw new Error('提示词不能为空，且不能超过 32,000 个字符。');
  if (!isImageCount(config.count)) throw new Error('生成张数必须是 1–10 之间的整数。');
  if (node.data.referenceAssets?.some((asset) => asset.media.uploadStatus)) throw new Error('参考素材尚未上传完成，请等待上传或移除失败的素材。');
  const imagePresetId = node.data.imagePresetId;
  const generationPrompt = usesPromptSkill
    ? getPresetReferencePrompt(config.prompt, imagePresetId)
    : withUploadedReferenceMentions(config.prompt, node.data.referenceAssets?.filter((asset) => !asset.sourceEdgeId));
  if (usesPromptSkill && extractMentionedReferenceNames(generationPrompt).length === 0) {
    throw new Error(`${getImagePresetLabel(imagePresetId)}预设需要至少选择一张参考素材，请输入 @ 选择素材。`);
  }
  if (generationPrompt.length > 32_000) throw new Error('提示词和参考素材名称合计不能超过 32,000 个字符。');
  const references = selectImageReferences(generationPrompt, getImageReferences(id, flow.getNodes(), flow.getEdges()));
  activeGenerations.add(id);
  flow.updateNodeData(id, { imageConfig: config, imageGenerationStatus: 'generating', imageError: undefined });
  const stop = () => flow.updateNodeData(id, { imageGenerationStatus: node.data.imageGenerationStatus, imageError: node.data.imageError });
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    const providerResponse = await fetch('/api/image/config', { cache: 'no-store', signal: options.signal });
    if (!providerResponse.ok) throw new Error('无法读取图像服务配置，请稍后重试。');
    const provider = await providerResponse.json() as { supported: boolean; apiKeyConfigured: boolean; models: Array<{ value: string }> };
    if (!provider.supported || !provider.apiKeyConfigured) throw new Error('图片服务尚未配置，请检查图片 API 设置。');
    if (!provider.models.some((model) => model.value === config.model)) throw new Error('所选图片模型不可用，请在节点中重新选择。');
    const form = new FormData();
    form.set('prompt', usesPromptSkill ? generationPrompt : generationPrompt.trim());
    if (usesPromptSkill && imagePresetId) form.set('imagePresetId', imagePresetId);
    form.set('aspectRatio', config.aspectRatio);
    form.set('size', config.size);
    form.set('model', config.model);
    form.set('count', String(config.count));
    form.set('referenceNames', JSON.stringify(references.map((ref) => ref.referenceName)));
    const uploads = await Promise.all(references.map(async (ref) => {
      if (ref.storageUrl) return { ref, remoteUrl: ref.storageUrl };
      const response = await fetch(ref.url, { signal: options.signal });
      if (!response.ok) throw new Error(`无法读取引用图片：${ref.fileName}`);
      const blob = new Blob([await response.blob()], { type: ref.mimeType });
      if (blob.size > 20 * 1024 * 1024) throw new Error('单张引用图片不能超过 20 MB。');
      return { ref, blob, remoteUrl: undefined };
    }));
    if (uploads.reduce((total, upload) => total + (upload.blob?.size ?? 0), 0) > 50 * 1024 * 1024) throw new Error('引用图片总大小不能超过 50 MB。');
    form.set('referenceUrls', JSON.stringify(uploads.map((upload) => upload.remoteUrl ?? null)));
    uploads.forEach((upload) => { if (upload.blob) form.append('images', upload.blob, upload.ref.fileName); });
    await options.beforeSubmit?.();
    options.signal?.throwIfAborted();
    const response = await fetchWithPointsUpdate('/api/image/generate', { method: 'POST', body: form, signal: options.signal });
    type ImageResult = { name: string; mimeType: string; url: string };
    const result = await response.json() as { image?: ImageResult; images?: ImageResult[]; error?: string; pointsSpent?: number };
    options.signal?.throwIfAborted();
    const returned = result.images ?? (result.image ? [result.image] : []);
    if (!response.ok || !returned.length || returned.some((image) => !image.url)) throw new Error(result.error || '图像生成失败，请稍后重试。');
    const generatedImages: WorkflowMediaAsset[] = returned.map((image) => ({ ...image, storageUrl: image.url, kind: 'image' }));
    const media = generatedImages[0];
    const currentNodes = flow.getNodes();
    const currentNode = currentNodes.find((item) => item.id === id);
    const generatedAt = Date.now();
    if (config.count > 1 && flow.setNodes && flow.addEdges) {
      const batch = distributeImageBatchResults(id, generatedImages, currentNodes, flow.getEdges(), {
        title: currentNode?.data.title ?? node.data.title,
        body: config.prompt,
        imageConfig: config,
        imagePresetId,
        linkedPromptSnapshot: node.data.linkedPromptSnapshot,
        referenceAssets: node.data.referenceAssets,
        referenceName: currentNode?.data.referenceName,
        generatedAt,
      });
      if (batch && placeImageBatch(flow, batch)) {
        const outputs = [batch.firstNode, ...batch.addedNodes].flatMap((output) => output.data.media
          ? [{ nodeId: output.id, title: output.data.title, media: output.data.media }] : []);
        options.onResult?.({ outputs, pointsSpent: result.pointsSpent });
        return generatedImages;
      }
    }
    const existingNames = currentNodes.flatMap((item) => [item.id !== id ? item.data.referenceName ?? '' : '',
      ...(item.data.referenceAssets ?? []).map((asset) => asset.referenceName),
      ...(item.data.storyboardFrames ?? []).map((frame) => frame.referenceName)]);
    flow.updateNodeData(id, { body: config.prompt, imageConfig: config, media, generatedImages,
      generationId: crypto.randomUUID(), generatedAt,
      referenceName: node.data.referenceName || createUniqueReferenceName('生成图', existingNames), imageGenerationStatus: 'succeeded', imageError: undefined });
    options.onResult?.({ outputs: generatedImages.map((asset) => ({ nodeId: id, title: currentNode?.data.title ?? node.data.title, media: asset })),
      pointsSpent: result.pointsSpent });
    return generatedImages;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '图像生成失败，请稍后重试。';
    if (!options.signal?.aborted) flow.updateNodeData(id, { imageGenerationStatus: 'failed', imageError: message });
    throw cause;
  } finally {
    options.signal?.removeEventListener('abort', stop);
    activeGenerations.delete(id);
  }
}
