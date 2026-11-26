import type { ImageAspectRatio, ImageResolution } from '@/features/image-generation/types';
import { maxImageCount } from '@/features/image-generation/count';
import { getVideoModelProfile } from '@/features/video-generation/models';
import type { VideoAspectRatio, VideoResolution } from '@/lib/workflow-types';

export const imagePlanAspectRatios = ['16:9', '9:16', '4:3', '3:4', '1:1', '3:2', '2:3', '21:9', '2:1'];
export const imagePlanSizes = ['1K', '2K', '4K'];

export type AgentImageSelection = { kind: 'image'; model: string; aspectRatio: ImageAspectRatio; size: ImageResolution; count: number };
export type AgentVideoSelection = { kind: 'video'; model: string; aspectRatio: VideoAspectRatio; resolution: VideoResolution; duration: number };
export type AgentGenerationSelection = AgentImageSelection | AgentVideoSelection;
export type AgentGenerationSettings = {
  kind: AgentGenerationSelection['kind'];
  image: Omit<AgentImageSelection, 'kind'>;
  video: Omit<AgentVideoSelection, 'kind'>;
};

export function defaultAgentGenerationSettings(): AgentGenerationSettings {
  return { kind: 'image', image: { model: '', aspectRatio: '16:9', size: '2K', count: 1 },
    video: { model: '', aspectRatio: '16:9', resolution: '720p', duration: 5 } };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Validate independently of the prompt and only accept models supplied by the server. */
export function parseAgentGenerationSelection(value: unknown, imageModels: string[], videoModel: string): AgentGenerationSelection | null {
  if (!isRecord(value) || typeof value.model !== 'string' || typeof value.aspectRatio !== 'string') return null;
  if (value.kind === 'image') {
    if (Object.keys(value).some((key) => !['kind', 'model', 'aspectRatio', 'size', 'count'].includes(key))
      || !imageModels.includes(value.model) || !imagePlanAspectRatios.includes(value.aspectRatio)
      || typeof value.size !== 'string' || !imagePlanSizes.includes(value.size)
      || typeof value.count !== 'number' || !Number.isInteger(value.count) || value.count < 1 || value.count > maxImageCount) return null;
    return { kind: 'image', model: value.model, aspectRatio: value.aspectRatio as ImageAspectRatio, size: value.size as ImageResolution, count: value.count };
  }
  if (value.kind === 'video') {
    const profile = getVideoModelProfile(videoModel);
    if (Object.keys(value).some((key) => !['kind', 'model', 'aspectRatio', 'resolution', 'duration'].includes(key))
      || !videoModel || value.model !== videoModel || !profile.aspectRatios.includes(value.aspectRatio as VideoAspectRatio)
      || !profile.resolutions.includes(value.resolution as VideoResolution)
      || typeof value.duration !== 'number' || !Number.isInteger(value.duration) || value.duration < profile.minDuration || value.duration > profile.maxDuration) return null;
    return { kind: 'video', model: videoModel, aspectRatio: value.aspectRatio as VideoAspectRatio,
      resolution: value.resolution as VideoResolution, duration: value.duration };
  }
  return null;
}

/** Old saved settings are repaired when a configured model or its capabilities change. */
export function normalizeAgentGenerationSettings(value: AgentGenerationSettings | undefined, imageModels: string[], defaultImageModel: string, videoModel: string): AgentGenerationSettings {
  const defaults = defaultAgentGenerationSettings();
  const image = { ...defaults.image, ...value?.image };
  const video = { ...defaults.video, ...value?.video };
  const profile = getVideoModelProfile(videoModel);
  return {
    kind: value?.kind === 'video' ? 'video' : 'image',
    image: {
      model: imageModels.includes(image.model) ? image.model : defaultImageModel,
      aspectRatio: imagePlanAspectRatios.includes(image.aspectRatio) ? image.aspectRatio : defaults.image.aspectRatio,
      size: imagePlanSizes.includes(image.size) ? image.size : defaults.image.size,
      count: Number.isInteger(image.count) && image.count >= 1 && image.count <= maxImageCount ? image.count : 1,
    },
    video: {
      model: videoModel,
      aspectRatio: profile.aspectRatios.includes(video.aspectRatio) ? video.aspectRatio : profile.defaultAspectRatio,
      resolution: profile.resolutions.includes(video.resolution) ? video.resolution : profile.defaultResolution,
      duration: video.model === videoModel && Number.isInteger(video.duration) && video.duration >= profile.minDuration && video.duration <= profile.maxDuration
        ? video.duration : profile.defaultDuration,
    },
  };
}

export function getAgentGenerationSelection(settings: AgentGenerationSettings): AgentGenerationSelection {
  return settings.kind === 'image' ? { kind: 'image', ...settings.image } : { kind: 'video', ...settings.video };
}

export function agentGenerationSummary(selection: AgentGenerationSelection): string {
  return selection.kind === 'image' ? `${selection.aspectRatio} · ${selection.size} · ${selection.count}张`
    : `${selection.aspectRatio} · ${selection.resolution} · ${selection.duration}s`;
}
