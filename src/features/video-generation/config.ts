import { getVideoProvider } from './providers/registry';
import type { PublicVideoProviderConfig, VideoProviderCredentials } from './types';

function getConfiguredBaseUrl(): string {
  const value = process.env.VIDEO_BASE_URL?.trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return '';
    const pathWithoutVersion = url.pathname.replace(/\/$/, '').replace(/\/v1$/, '');
    url.pathname = pathWithoutVersion || '/';
    return url.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

export function getVideoRuntimeConfig(): VideoProviderCredentials & { provider: string } {
  return {
    provider: process.env.VIDEO_PROVIDER?.trim() || 'xcmapi',
    model: process.env.VIDEO_MODEL?.trim() || '',
    apiKey: process.env.VIDEO_API_KEY?.trim() || '',
    baseUrl: getConfiguredBaseUrl(),
  };
}

export function getPublicVideoProviderConfig(): PublicVideoProviderConfig {
  const config = getVideoRuntimeConfig();
  const provider = getVideoProvider(config.provider);
  return {
    provider: config.provider,
    providerLabel: provider?.label ?? 'XCMAPI',
    model: config.model,
    modelConfigured: Boolean(config.model),
    baseUrlConfigured: Boolean(config.baseUrl),
    apiKeyConfigured: Boolean(config.apiKey),
    supported: Boolean(provider && config.baseUrl),
  };
}
