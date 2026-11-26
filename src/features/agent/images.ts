import type { AgentAttachment, AgentMessage, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import { getSupportedImageMimeType, referenceNamePattern } from '@/features/image-generation/references';
import type { PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { getVideoReferenceMimeType } from '@/features/video-generation/references';

export type AgentMediaAsset = PromptReferenceCandidate & { media: WorkflowMediaAsset };
export type AgentImageAsset = AgentMediaAsset;
export const imageAssetKey = (media: WorkflowMediaAsset) => media.storageUrl ?? media.url;

/** One catalogue covers uploads, previous messages, node outputs and storyboard images in this canvas. */
export function collectAgentAssets(nodes: WorkflowNode[], messages: AgentMessage[], attachments: AgentAttachment[], aliases: Record<string, string> = {}): AgentMediaAsset[] {
  const entries: Array<{ media: WorkflowMediaAsset; preferred?: string; nodeName?: boolean }> = [];
  nodes.forEach((node) => {
    if (node.data.media && ['image', 'video', 'audio'].includes(node.data.media.kind)) entries.push({ media: node.data.media, preferred: node.data.referenceName, nodeName: node.data.kind === 'material' || node.data.kind === 'draw' });
    node.data.generatedImages?.forEach((media) => entries.push({ media }));
    node.data.storyboardFrames?.forEach((frame) => entries.push({ media: frame.media, preferred: frame.referenceName }));
    node.data.referenceAssets?.filter((asset) => !asset.media.uploadStatus && asset.media.url)
      .forEach((asset) => entries.push({ media: asset.media, preferred: asset.referenceName }));
  });
  [...messages.flatMap((message) => message.attachments ?? []), ...attachments].forEach((asset) => {
    entries.push({ media: { name: asset.name, mimeType: asset.mimeType, url: asset.url, storageUrl: asset.url, kind: asset.kind, durationSeconds: asset.durationSeconds } });
  });
  const uniqueByKey = new Map<string, (typeof entries)[number]>();
  entries.forEach((entry) => {
    const key = imageAssetKey(entry.media);
    const current = uniqueByKey.get(key);
    if (!current || (entry.nodeName && !current.nodeName)) uniqueByKey.set(key, entry);
  });
  const unique = [...uniqueByKey.values()];
  // Reserve existing aliases before allocating image1, image2, ... for newly uploaded images.
  const reserved = new Set([...Object.values(aliases), ...unique.map((entry) => entry.preferred ?? '')].map((name) => name.toLocaleLowerCase()));
  const used = new Set<string>();
  return unique.map(({ media, preferred, nodeName }) => {
    const key = imageAssetKey(media);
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
    return { nodeId: key, referenceName, fileName: media.name, mediaKind: media.kind as 'image' | 'video' | 'audio', mimeType: mimeType ?? media.mimeType,
      url: getWorkflowMediaUrl(media), storageUrl: media.storageUrl, media,
      durationSeconds: media.durationSeconds,
      canReference: Boolean(mimeType && media.uploadStatus !== 'uploading' && media.uploadStatus !== 'failed') };
  });
}

export function collectAgentImages(nodes: WorkflowNode[], messages: AgentMessage[], attachments: AgentAttachment[], aliases: Record<string, string> = {}): AgentImageAsset[] {
  return collectAgentAssets(nodes, messages, attachments, aliases).filter((asset) => asset.mediaKind === 'image');
}
