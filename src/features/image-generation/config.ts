import type { ImageGenerationProvider } from './providers/image-generation-provider';
import { imageProviders } from './providers/registry';
import type { ImageProviderCredentials, PublicImageProviderConfig } from './types';

export function getImageProviderCredentials(provider: ImageGenerationProvider): Omit<ImageProviderCredentials, 'model'> {
  return {
    apiKey: process.env[provider.apiKeyEnv]?.trim() || '',
    baseUrl: process.env[provider.baseUrlEnv]?.trim() || undefined,
  };
}

export function getPublicImageProviderConfig(): PublicImageProviderConfig {
  const preferredId = process.env.IMAGE_PROVIDER?.trim() || 'openai';
  const preferredProvider = imageProviders.find((provider) => provider.id === preferredId);
  const configuredProviders = imageProviders.filter((provider) => getImageProviderCredentials(provider).apiKey);
  const provider = configuredProviders.find(({ id }) => id === preferredId) ?? configuredProviders[0] ?? preferredProvider;
  const visibleProviders = configuredProviders.length ? configuredProviders : provider ? [provider] : [];
  const models = visibleProviders.flatMap(({ label, models }) => models.map((model) => ({ ...model, providerLabel: label })));
  const preferredModel = process.env.IMAGE_MODEL?.trim();
  const model = provider?.models.find(({ value }) => value === preferredModel) ?? provider?.models[0];

  return {
    provider: provider?.id ?? preferredId,
    providerLabel: provider?.label ?? preferredId,
    model: model?.value ?? preferredModel ?? '',
    models,
    apiKeyConfigured: configuredProviders.length > 0,
    supported: models.length > 0,
  };
}
