import type { ImagePresetId } from './presets';

// UI 支持的画幅比例；顺序与设计稿保持一致。
export type ImageAspectRatio = '16:9' | '9:16' | '4:3' | '3:4' | '1:1' | '3:2' | '2:3' | '21:9' | '2:1';
export type ImageResolution = '1K' | '2K' | '4K';
export type ImageModelOption = { value: string; label: string };

export type GenerateImageInput = {
  prompt: string;
  imagePresetId?: ImagePresetId;
  aspectRatio: ImageAspectRatio;
  size: ImageResolution;
  model: string;
  count: number;
  references?: ImageReferenceFile[];
};

export type ImageReferenceFile = {
  referenceName: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
};

export type GeneratedImage = {
  mimeType: string;
  base64: string;
};

export type PublicImageProviderConfig = {
  provider: string;
  providerLabel: string;
  model: string;
  models: Array<ImageModelOption & { providerLabel: string }>;
  apiKeyConfigured: boolean;
  supported: boolean;
};

export type ImageProviderCredentials = {
  apiKey: string;
  model: string;
  baseUrl?: string;
};


