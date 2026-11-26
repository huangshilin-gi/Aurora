import { getVideoRuntimeConfig } from './config';
import { getVideoProvider } from './providers/registry';
import { TosStorageError } from '@/lib/tos-storage';
import { persistGeneratedVideo } from './persist-output';
import type { CreateVideoInput, VideoTask } from './types';

export class VideoGenerationServiceError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'VideoGenerationServiceError';
  }
}

export async function createVideoTask(input: CreateVideoInput): Promise<VideoTask> {
  const config = getVideoRuntimeConfig();
  const provider = getVideoProvider(config.provider);
  if (!provider) throw new VideoGenerationServiceError(`尚未支持视频服务商：${config.provider}`, 501);
  if (!config.baseUrl) throw new VideoGenerationServiceError('请在 .env.local 配置有效的 HTTPS VIDEO_BASE_URL。', 503);
  if (!config.model) throw new VideoGenerationServiceError('请在 .env.local 配置 VIDEO_MODEL。', 503);
  if (!config.apiKey) throw new VideoGenerationServiceError('请在 .env.local 配置 VIDEO_API_KEY。', 503);
  try {
    return await persistGeneratedVideo(await provider.createTask(input, config));
  } catch (error) {
    if (error instanceof TosStorageError) throw new VideoGenerationServiceError(error.message, error.status);
    if (error instanceof Error) throw new VideoGenerationServiceError(error.message, 502);
    throw new VideoGenerationServiceError('视频服务暂时无法完成请求，请检查模型配置后重试。', 502);
  }
}

export async function getVideoTask(taskId: string): Promise<VideoTask> {
  const config = getVideoRuntimeConfig();
  const provider = getVideoProvider(config.provider);
  if (!provider) throw new VideoGenerationServiceError(`尚未支持视频服务商：${config.provider}`, 501);
  if (!config.baseUrl) throw new VideoGenerationServiceError('请在 .env.local 配置有效的 HTTPS VIDEO_BASE_URL。', 503);
  if (!config.model) throw new VideoGenerationServiceError('请在 .env.local 配置 VIDEO_MODEL。', 503);
  if (!config.apiKey) throw new VideoGenerationServiceError('请在 .env.local 配置 VIDEO_API_KEY。', 503);
  try {
    return await persistGeneratedVideo(await provider.getTask(taskId, config));
  } catch (error) {
    if (error instanceof TosStorageError) throw new VideoGenerationServiceError(error.message, error.status);
    if (error instanceof Error) throw new VideoGenerationServiceError(error.message, 502);
    throw new VideoGenerationServiceError('无法查询视频生成状态，请稍后重试。', 502);
  }
}
