import type { VideoAspectRatio, VideoResolution } from '@/lib/workflow-types';

export type VideoModelProfile = {
  resolutions: VideoResolution[];
  aspectRatios: VideoAspectRatio[];
  defaultResolution: VideoResolution;
  defaultAspectRatio: VideoAspectRatio;
  minDuration: number;
  maxDuration: number;
  defaultDuration: number;
  maxImages?: number;
  maxVideos?: number;
  maxAudios?: number;
  maxReferences: number;
};

const h3Profile: VideoModelProfile = {
  resolutions: ['768p'],
  aspectRatios: ['16:9', '9:16', '1:1'],
  defaultResolution: '768p',
  defaultAspectRatio: '16:9',
  minDuration: 4,
  maxDuration: 15,
  defaultDuration: 15,
  maxImages: 9,
  maxVideos: 3,
  maxAudios: 3,
  maxReferences: 15,
};

const compatibleModelProfile: VideoModelProfile = {
  resolutions: ['480p', '720p', '1080p', '4k'],
  aspectRatios: ['1:1', '3:4', '16:9', '4:3', '9:16', '21:9'],
  defaultResolution: '720p',
  defaultAspectRatio: '16:9',
  minDuration: 1,
  maxDuration: 30,
  defaultDuration: 5,
  maxImages: 30,
  maxVideos: 10,
  maxAudios: 10,
  maxReferences: 50,
};

export function getVideoModelProfile(model: string): VideoModelProfile {
  return model.trim().toLowerCase() === 'minimax-h3' ? h3Profile : compatibleModelProfile;
}
