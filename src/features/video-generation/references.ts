import { referenceNamePattern } from '@/features/image-generation/references';
import type { PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import type { WorkflowEdge, WorkflowNode, WorkflowMediaAsset } from '@/lib/workflow-types';
import { getUploadedReferenceNodes } from '@/features/node-references/references';
import { getWorkflowMediaUrl } from '@/lib/media-url';

export function getVideoReferenceMimeType(media: WorkflowMediaAsset): string {
  const mimeType = media.mimeType.toLowerCase();
  if (mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp'
    || mimeType === 'video/mp4' || mimeType === 'video/quicktime' || mimeType === 'video/webm' || mimeType === 'video/x-m4v'
    || ['audio/aac', 'audio/flac', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav'].includes(mimeType)) return mimeType;
  const extension = media.name.split('.').pop()?.toLowerCase();
  if (extension === 'png') return 'image/png';
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'webp') return 'image/webp';
  if (extension === 'mp4') return 'video/mp4';
  if (extension === 'mov') return 'video/quicktime';
  if (extension === 'm4v') return 'video/x-m4v';
  if (extension === 'webm') return 'video/webm';
  if (extension === 'mp3') return 'audio/mpeg';
  if (extension === 'wav') return 'audio/wav';
  if (extension === 'flac') return 'audio/flac';
  if (extension === 'm4a') return 'audio/mp4';
  if (extension === 'aac') return 'audio/aac';
  if (extension === 'ogg' || extension === 'oga' || extension === 'opus') return 'audio/ogg';
  return '';
}

export function getMediaDurationSeconds(url: string, kind: 'video' | 'audio'): Promise<number> {
  return new Promise((resolve, reject) => {
    const media = kind === 'video' ? document.createElement('video') : document.createElement('audio');
    const timeout = window.setTimeout(() => finish(new Error('读取素材时长超时，请检查素材是否可播放。')), 20_000);
    const finish = (error?: Error, duration?: number) => {
      window.clearTimeout(timeout);
      media.onloadedmetadata = null;
      media.onerror = null;
      media.removeAttribute('src');
      media.load();
      if (error) reject(error);
      else resolve(duration as number);
    };
    media.preload = 'metadata';
    media.onloadedmetadata = () => {
      const duration = media.duration;
      if (!Number.isFinite(duration) || duration <= 0) {
        finish(new Error('无法读取视频或音频素材时长。'));
      } else {
        finish(undefined, duration);
      }
    };
    media.onerror = () => finish(new Error('无法读取素材时长，请确认视频或音频可以播放。'));
    media.src = url;
    media.load();
  });
}


export function getVideoReferences(id: string, nodes: WorkflowNode[], edges: WorkflowEdge[]): PromptReferenceCandidate[] {
  const incoming = edges.filter((edge) => edge.target === id);
  const ids = new Set(incoming.map((edge) => edge.source));
  const promptIds = new Set(nodes.filter((node) => ids.has(node.id) && node.data.kind === 'prompt').map((node) => node.id));
  edges.filter((edge) => promptIds.has(edge.target)).forEach((edge) => ids.add(edge.source));
  const connected = [...nodes.filter((node) => ids.has(node.id)), ...getUploadedReferenceNodes(id, nodes, ids)];
  return connected.flatMap((node): PromptReferenceCandidate[] => {
    if (node.data.kind === 'storyboard') {
      return (node.data.storyboardFrames ?? []).map((frame) => ({
        nodeId: frame.id,
        referenceName: frame.referenceName,
        fileName: frame.media.name,
        mediaKind: 'image' as const,
        mimeType: frame.media.mimeType,
        url: frame.media.url,
        storageUrl: frame.media.storageUrl,
        durationSeconds: frame.media.durationSeconds,
        canReference: referenceNamePattern.test(frame.referenceName),
      }));
    }
    const media = node.data.media;
    if (!media || (media.kind !== 'image' && media.kind !== 'video' && media.kind !== 'audio')) return [];
    const mimeType = getVideoReferenceMimeType(media);
    const fallbackName = node.data.kind === 'material'
      ? ''
      : `${media.kind === 'video' ? '视频' : '图像'}-${node.id.normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(-24)}`;
    const referenceName = node.data.referenceName?.trim() || fallbackName;
    return [{
      nodeId: node.id,
      referenceName,
      fileName: media.name,
      mediaKind: media.kind,
      mimeType,
      url: getWorkflowMediaUrl(media),
      storageUrl: media.storageUrl,
      posterUrl: media.posterUrl,
      durationSeconds: media.durationSeconds,
      canReference: Boolean(mimeType && referenceName && referenceNamePattern.test(referenceName) && !media.uploadStatus),
    }];
  });
}
