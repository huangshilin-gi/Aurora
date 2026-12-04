import { imageAspectRatios, imageResolutions, type ImageAspectRatio, type ImageResolution } from '@/features/image-generation/types';
import { getVideoModelProfile } from '@/features/video-generation/models';
import type { VideoAspectRatio, VideoResolution } from '@/lib/workflow-types';

export const imagePlanAspectRatios = [...imageAspectRatios];
export const imagePlanSizes = [...imageResolutions];

export type AgentImageSettingMode = 'auto' | 'manual';
export type AgentImageSelection = {
  kind: 'image';
  model: string;
  aspectRatio: ImageAspectRatio;
  size: ImageResolution;
  modelMode: AgentImageSettingMode;
  aspectRatioMode: AgentImageSettingMode;
  sizeMode: AgentImageSettingMode;
};
export type AgentVideoSelection = { kind: 'video'; model: string; aspectRatio: VideoAspectRatio; resolution: VideoResolution };
export type AgentGenerationSelection = AgentImageSelection | AgentVideoSelection;
export type AgentGenerationSettings = {
  kind: AgentGenerationSelection['kind'];
  image: Omit<AgentImageSelection, 'kind'>;
  video: Omit<AgentVideoSelection, 'kind'>;
};

export function defaultAgentGenerationSettings(): AgentGenerationSettings {
  return { kind: 'image', image: { model: '', aspectRatio: '16:9', size: '2K', modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto' },
    video: { model: '', aspectRatio: '16:9', resolution: '720p' } };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Validate panel settings. Older clients may still send count or duration, which are ignored. */
export function parseAgentGenerationSelection(value: unknown, imageModels: string[], videoModel: string, defaultImageModel = imageModels[0] ?? ''): AgentGenerationSelection | null {
  if (!isRecord(value) || typeof value.model !== 'string' || typeof value.aspectRatio !== 'string') return null;
  if (value.kind === 'image') {
    const modelMode = getImageSettingMode(value.modelMode, 'manual');
    const aspectRatioMode = getImageSettingMode(value.aspectRatioMode, 'manual');
    const sizeMode = getImageSettingMode(value.sizeMode, 'manual');
    const model = imageModels.includes(value.model) ? value.model : modelMode === 'auto' ? defaultImageModel : '';
    if (Object.keys(value).some((key) => !['kind', 'model', 'aspectRatio', 'size', 'modelMode', 'aspectRatioMode', 'sizeMode', 'count'].includes(key))
      || !model || (modelMode === 'manual' && !imageModels.includes(value.model)) || !imagePlanAspectRatios.includes(value.aspectRatio as ImageAspectRatio)
      || typeof value.size !== 'string' || !imagePlanSizes.includes(value.size as ImageResolution)) return null;
    if (!modelMode || !aspectRatioMode || !sizeMode) return null;
    return { kind: 'image', model, aspectRatio: value.aspectRatio as ImageAspectRatio, size: value.size as ImageResolution,
      modelMode, aspectRatioMode, sizeMode };
  }
  if (value.kind === 'video') {
    const profile = getVideoModelProfile(videoModel);
    if (Object.keys(value).some((key) => !['kind', 'model', 'aspectRatio', 'resolution', 'duration'].includes(key))
      || !videoModel || value.model !== videoModel || !profile.aspectRatios.includes(value.aspectRatio as VideoAspectRatio)
      || !profile.resolutions.includes(value.resolution as VideoResolution)) return null;
    return { kind: 'video', model: videoModel, aspectRatio: value.aspectRatio as VideoAspectRatio,
      resolution: value.resolution as VideoResolution };
  }
  return null;
}

/** Old saved settings are repaired when a configured model or its capabilities change. */
export function normalizeAgentGenerationSettings(value: AgentGenerationSettings | undefined, imageModels: string[], defaultImageModel: string, videoModel: string): AgentGenerationSettings {
  const defaults = defaultAgentGenerationSettings();
  const image = { ...defaults.image, ...value?.image };
  const video = { ...defaults.video, ...value?.video };
  const profile = getVideoModelProfile(videoModel);
  const storedImageSettings = value?.image;
  const modelMode = getImageSettingMode(storedImageSettings?.modelMode, storedImageSettings ? 'manual' : 'auto');
  const aspectRatioMode = getImageSettingMode(storedImageSettings?.aspectRatioMode, storedImageSettings ? 'manual' : 'auto');
  const sizeMode = getImageSettingMode(storedImageSettings?.sizeMode, storedImageSettings ? 'manual' : 'auto');
  return {
    kind: value?.kind === 'video' ? 'video' : 'image',
    image: {
      model: imageModels.includes(image.model) ? image.model : defaultImageModel,
      aspectRatio: imagePlanAspectRatios.includes(image.aspectRatio) ? image.aspectRatio : defaults.image.aspectRatio,
      size: imagePlanSizes.includes(image.size) ? image.size : defaults.image.size,
      modelMode: modelMode ?? 'auto',
      aspectRatioMode: aspectRatioMode ?? 'auto',
      sizeMode: sizeMode ?? 'auto',
    },
    video: {
      model: videoModel,
      aspectRatio: profile.aspectRatios.includes(video.aspectRatio) ? video.aspectRatio : profile.defaultAspectRatio,
      resolution: profile.resolutions.includes(video.resolution) ? video.resolution : profile.defaultResolution,
    },
  };
}

export function getAgentGenerationSelection(settings: AgentGenerationSettings): AgentGenerationSelection {
  const { kind, image, video } = settings;
  return kind === 'image' ? { kind, model: image.model, aspectRatio: image.aspectRatio, size: image.size,
    modelMode: image.modelMode ?? 'manual', aspectRatioMode: image.aspectRatioMode ?? 'manual', sizeMode: image.sizeMode ?? 'manual' }
    : { kind, model: video.model, aspectRatio: video.aspectRatio, resolution: video.resolution };
}

export function agentGenerationSummary(selection: AgentGenerationSelection): string {
  return selection.kind === 'image'
    ? `${selection.aspectRatioMode === 'auto' ? '智能比例' : selection.aspectRatio} · ${selection.sizeMode === 'auto' ? '智能清晰度' : selection.size}`
    : `${selection.aspectRatio} · ${selection.resolution}`;
}

function getImageSettingMode(value: unknown, fallback: AgentImageSettingMode): AgentImageSettingMode | null {
  if (value === undefined) return fallback;
  return value === 'auto' || value === 'manual' ? value : null;
}
