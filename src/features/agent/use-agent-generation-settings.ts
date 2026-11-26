'use client';

import { useEffect, useState } from 'react';
import type { PublicImageProviderConfig } from '@/features/image-generation/types';
import type { PublicVideoProviderConfig } from '@/features/video-generation/types';
import { defaultAgentGenerationSettings, getAgentGenerationSelection, normalizeAgentGenerationSettings, type AgentGenerationSettings } from './generation-settings';

export function useAgentGenerationSettings(initial?: AgentGenerationSettings) {
  const [settings, setSettings] = useState(initial ?? defaultAgentGenerationSettings);
  const [imageConfig, setImageConfig] = useState<PublicImageProviderConfig | null>(null);
  const [videoConfig, setVideoConfig] = useState<PublicVideoProviderConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const readConfig = async <T,>(url: string): Promise<T> => {
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('无法读取模型配置');
      return response.json() as Promise<T>;
    };
    void Promise.allSettled([readConfig<PublicImageProviderConfig>('/api/image/config'), readConfig<PublicVideoProviderConfig>('/api/video/config')]).then(([image, video]) => {
      if (controller.signal.aborted) return;
      const imageValue = image.status === 'fulfilled' ? image.value : null;
      const videoValue = video.status === 'fulfilled' ? video.value : null;
      setImageConfig(imageValue);
      setVideoConfig(videoValue);
      setSettings((current) => {
        const normalized = normalizeAgentGenerationSettings(current, imageValue?.models.map((model) => model.value) ?? [], imageValue?.model ?? '', videoValue?.model ?? '');
        // A temporary config failure must not erase saved selections before retrying.
        return { ...normalized, image: imageValue ? normalized.image : current.image, video: videoValue ? normalized.video : current.video };
      });
      setLoading(false);
    });
    return () => controller.abort();
  }, [attempt]);
  const selection = getAgentGenerationSelection(settings);
  const available = selection.kind === 'image' ? Boolean(imageConfig?.supported && selection.model)
    : Boolean(videoConfig?.supported && videoConfig.apiKeyConfigured && videoConfig.modelConfigured);
  const error = loading || available ? '' : (settings.kind === 'image' ? imageConfig : videoConfig)
    ? `请先配置${settings.kind === 'image' ? '图片' : '视频'}模型。` : '无法读取模型配置，请重试。';
  return { settings, setSettings, selection, imageConfig, videoConfig, loading, ready: !loading && available, error, retry: () => setAttempt((value) => value + 1) };
}
