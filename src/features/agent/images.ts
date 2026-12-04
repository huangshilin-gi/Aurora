import type { AgentAttachment, AgentMessage, WorkflowImageSource, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import { getSupportedImageMimeType, referenceNamePattern } from '@/features/image-generation/references';
import type { PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { getVideoReferenceMimeType } from '@/features/video-generation/references';
import type { AgentProductProfile } from '@/lib/workflow-types';
import { productReferenceSignature } from './plans';

export type AgentMediaAsset = PromptReferenceCandidate & {
  media: WorkflowMediaAsset;
  canvasSource?: { nodeId: string; image: WorkflowImageSource };
};
export type AgentImageAsset = AgentMediaAsset;
export const imageAssetKey = (media: WorkflowMediaAsset) => media.storageUrl ?? media.url;

export function collectAgentProductProfiles(messages: AgentMessage[], images: AgentMediaAsset[]): AgentProductProfile[] {
  const imageNamesByKey = new Map(images.filter(({ mediaKind }) => mediaKind === 'image')
    .map(({ media, referenceName }) => [imageAssetKey(media), referenceName]));
  const availableNames = new Set([...imageNamesByKey.values()].map((name) => name.toLowerCase()));
  const profiles = new Map<string, { profile: AgentProductProfile; priority: number }>();
  const addProfile = (profile: AgentProductProfile, priority: number) => {
    const scoped = profile.productInfo.some(({ referenceNames }) => referenceNames?.length)
      || profile.productEvidence?.some(({ referenceNames }) => referenceNames?.length);
    const candidates = scoped ? profile.referenceNames.map((referenceName) => ({
      ...profile,
      referenceNames: [referenceName],
      productInfo: profile.productInfo.filter((row) => !row.referenceNames?.length || row.referenceNames.includes(referenceName)),
      productSources: profile.productSources?.filter((source) => !source.referenceNames?.length || source.referenceNames.includes(referenceName)),
      productEvidence: profile.productEvidence?.filter((source) => !source.referenceNames?.length || source.referenceNames.includes(referenceName)),
    })) : [profile];
    for (const candidate of candidates) {
      if (scoped && (candidate.productSources?.length || candidate.productEvidence?.length)) delete candidate.productResearchStatus;
      const signature = productReferenceSignature(candidate.referenceNames);
      const key = `${candidate.skillId}:${signature}`;
      if ((profiles.get(key)?.priority ?? -1) < priority) profiles.set(key, { profile: candidate, priority });
    }
  };
  for (const message of [...messages].reverse()) {
    const saved = message.role === 'assistant' ? message.productProfile : undefined;
    if (saved) {
      const referenceNames = saved.productReferenceKeys.map((key) => imageNamesByKey.get(key));
      if (!referenceNames.length || !referenceNames.every((name): name is string => Boolean(name))) continue;
      const { productReferenceKeys: _keys, ...profile } = saved;
      addProfile({ ...profile, referenceNames }, 2);
      continue;
    }
    const proposal = message.imageSetProposal;
    if (!proposal?.productInfo) continue;
    const referenceNames = proposal.productReferenceKeys
      ? proposal.productReferenceKeys.map((key) => imageNamesByKey.get(key))
      : [...new Set(proposal.items.flatMap(({ plan }) => plan.referenceNames))];
    if (!referenceNames.length || !referenceNames.every((name): name is string => Boolean(name && availableNames.has(name.toLowerCase())))) continue;
    // Older plans never carried forward research. Prefer their researched snapshot over a later, text-only draft.
    const researched = proposal.productSources?.length
      || message.executionSteps?.some(({ id, status }) => (id === 'research' || id === 'vision') && status === 'complete');
    const priority = proposal.productReferenceKeys ? 2 : researched ? 1 : 0;
    const info = proposal.productInfo;
    const productInfo = Array.isArray(info) ? info.map((row) => row.label === '商品' ? { ...row, label: '商品名称' } : row) : [
      { label: '商品名称', values: [info.product] },
      { label: '类目', values: [info.category] },
      { label: '卖点池', values: info.sellingPoints },
    ];
    addProfile({ skillId: proposal.skillId, referenceNames, productInfo, globalStyle: proposal.globalStyle,
      productSources: proposal.productSources, productEvidence: proposal.productEvidence, productResearchStatus: proposal.productResearchStatus }, priority);
  }
  return [...profiles.values()].slice(0, 12).map(({ profile }) => profile);
}

/** One catalogue covers uploads, previous messages, node outputs and storyboard images in this canvas. */
export function collectAgentAssets(nodes: WorkflowNode[], messages: AgentMessage[], attachments: AgentAttachment[], aliases: Record<string, string> = {}): AgentMediaAsset[] {
  const entries: Array<{ media: WorkflowMediaAsset; preferred?: string; nodeName?: boolean; canvasSource?: AgentMediaAsset['canvasSource'] }> = [];
  const uploads = new Map([...messages.flatMap((message) => message.attachments ?? []), ...attachments].map((asset) => [asset.url, asset]));
  nodes.forEach((node) => {
    const media = node.data.media;
    if (media && ['image', 'video', 'audio'].includes(media.kind)) entries.push({ media, preferred: node.data.referenceName,
      nodeName: node.data.kind === 'material' || node.data.kind === 'draw',
      canvasSource: media.kind === 'image' ? { nodeId: node.id, image: { kind: 'media' } } : undefined });
    node.data.generatedImages?.forEach((media, index) => entries.push({ media, canvasSource: { nodeId: node.id, image: { kind: 'generated', index } } }));
    node.data.storyboardFrames?.forEach((frame) => entries.push({ media: frame.media, preferred: frame.referenceName,
      canvasSource: { nodeId: node.id, image: { kind: 'frame', row: frame.row, column: frame.column } } }));
    node.data.referenceAssets?.filter((asset) => !asset.media.uploadStatus && asset.media.url)
      .forEach((asset) => entries.push({ media: asset.media, preferred: asset.referenceName }));
  });
  const canvasMediaKeys = new Set(nodes.flatMap(({ data }) => [
    ...(data.media ? [imageAssetKey(data.media)] : []),
    ...(data.generatedImages ?? []).map(imageAssetKey),
    ...(data.storyboardFrames ?? []).map(({ media }) => imageAssetKey(media)),
  ]));
  uploads.forEach((asset) => {
    entries.push({ media: { name: asset.name, mimeType: asset.mimeType, url: asset.url, storageUrl: asset.url, kind: asset.kind, durationSeconds: asset.durationSeconds } });
  });
  const uniqueByKey = new Map<string, (typeof entries)[number]>();
  entries.forEach((entry) => {
    const key = imageAssetKey(entry.media);
    const current = uniqueByKey.get(key);
    if (!current || (entry.nodeName && !current.nodeName) || (entry.canvasSource && !current.canvasSource)) uniqueByKey.set(key, entry);
  });
  const unique = [...uniqueByKey.values()];
  // Reserve existing aliases before allocating image1, image2, ... for newly uploaded images.
  const reserved = new Set([...Object.values(aliases), ...unique.map((entry) => entry.preferred ?? '')].map((name) => name.toLocaleLowerCase()));
  const used = new Set<string>();
  return unique.map(({ media, preferred, nodeName, canvasSource }) => {
    const key = imageAssetKey(media);
    const upload = uploads.get(key);
    let desired = aliases[key] ?? preferred ?? '';
    // Old canvases can contain duplicate or invalid names. Keep their cached
    // fallback once assigned, instead of allocating a new alias on every render.
    if (nodeName && preferred && referenceNamePattern.test(preferred) && !used.has(preferred.toLocaleLowerCase())) {
      desired = preferred;
    }
    let referenceName = desired;
    if (!referenceNamePattern.test(referenceName) || used.has(referenceName.toLocaleLowerCase())) {
      let number = 1;
      while (reserved.has(`${media.kind}${number}`) || used.has(`${media.kind}${number}`)) number += 1;
      referenceName = `${media.kind}${number}`;
    }
    used.add(referenceName.toLocaleLowerCase());
    const mimeType = media.kind === 'image' ? getSupportedImageMimeType(media.mimeType, media.name) : getVideoReferenceMimeType(media);
    return { nodeId: key, referenceName, fileName: upload?.name ?? media.name, mediaKind: media.kind as 'image' | 'video' | 'audio', mimeType: mimeType ?? media.mimeType,
      url: getWorkflowMediaUrl(media), storageUrl: media.storageUrl, media,
      durationSeconds: media.durationSeconds, canvasSource,
      menuGroup: upload ? 'direct' : canvasMediaKeys.has(key) ? 'category' : 'hidden',
      canReference: Boolean(mimeType && media.uploadStatus !== 'uploading' && media.uploadStatus !== 'failed') };
  });
}

export function collectAgentImages(nodes: WorkflowNode[], messages: AgentMessage[], attachments: AgentAttachment[], aliases: Record<string, string> = {}): AgentImageAsset[] {
  return collectAgentAssets(nodes, messages, attachments, aliases).filter((asset) => asset.mediaKind === 'image');
}
