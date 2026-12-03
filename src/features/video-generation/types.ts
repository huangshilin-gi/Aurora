import type { VideoAspectRatio, VideoResolution } from '@/lib/workflow-types';

export type VideoReferenceKind = 'image' | 'video' | 'audio';
export type VideoGenerationMode = 'text-to-video' | 'image-to-video' | 'video-reference' | 'audio-reference' | 'mixed-reference';
export type VideoTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export type VideoReferenceFile = {
  referenceName: string;
  fileName: string;
  mimeType: string;
  kind: VideoReferenceKind;
  publicUrl: string;
  durationSeconds?: number;
};

export type CreateVideoInput = {
  prompt: string;
  model: string;
  resolution: VideoResolution;
  aspectRatio: VideoAspectRatio;
  duration: number;
  references: VideoReferenceFile[];
  mode: VideoGenerationMode;
};

export type VideoTask = {
  id: string;
  status: VideoTaskStatus;
  videoUrl?: string;
  pointsSpent?: number;
  error?: string;
};

export type VideoProviderCredentials = {
  apiKey: string;
  model: string;
  baseUrl: string;
};

export type PublicVideoProviderConfig = {
  provider: string;
  providerLabel: string;
  model: string;
  modelConfigured: boolean;
  baseUrlConfigured: boolean;
  apiKeyConfigured: boolean;
  supported: boolean;
};
