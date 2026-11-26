import { getImageProvider } from './providers/registry';
import type { ImageProviderCredentials, PublicImageProviderConfig } from './types';

export type ImageRuntimeConfig = ImageProviderCredentials & { provider: string };

export function getImageRuntimeConfig(): ImageRuntimeConfig {
  return {
    provider: process.env.IMAGE_PROVIDER?.trim() || 'openai',
    model: process.env.IMAGE_MODEL?.trim() || 'gpt-image-2',
    apiKey: process.env.IMAGE_API_KEY?.trim() || '',
    ...(process.env.IMAGE_BASE_URL?.trim() ? { baseUrl: process.env.IMAGE_BASE_URL.trim() } : {}),
  };
}

export function getPublicImageProviderConfig(): PublicImageProviderConfig {
  const config = getImageRuntimeConfig();
  const provider = getImageProvider(config.provider);
  const models = provider ? [...provider.models] : [];
  // 只将服务端已登记的模型暴露给界面，未知环境值回退到该 provider 的首个模型。
  const configuredModel = models.some((model) => model.value === config.model)
    ? config.model
    : models[0]?.value ?? config.model;

  return {
    provider: config.provider,
    providerLabel: provider?.label ?? config.provider,
    model: configuredModel,
    models,
    apiKeyConfigured: Boolean(config.apiKey),
    supported: Boolean(provider && models.length > 0),
  };
}
