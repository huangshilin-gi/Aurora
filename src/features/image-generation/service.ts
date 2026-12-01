import { imageProviders } from './providers/registry';
import { getImageProviderCredentials } from './config';
import type { GenerateImageInput, GeneratedImage } from './types';
import { applyImagePresetSkill } from './preset-skills';

export class ImageGenerationServiceError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'ImageGenerationServiceError';
  }
}

export async function generateImage(input: GenerateImageInput): Promise<GeneratedImage[]> {
  const provider = imageProviders.find(({ models }) => models.some(({ value }) => value === input.model));
  if (!provider) {
    throw new ImageGenerationServiceError(`暂未支持图像模型：${input.model}`, 400);
  }
  const credentials = getImageProviderCredentials(provider);
  if (!credentials.apiKey) {
    throw new ImageGenerationServiceError(`请在 .env.local 配置 ${provider.apiKeyEnv}。`, 503);
  }
  const validationError = provider.validateInput?.(input);
  if (validationError) throw new ImageGenerationServiceError(validationError, 400);

  let preparedInput: GenerateImageInput;
  try {
    preparedInput = await applyImagePresetSkill(input);
  } catch {
    console.error('[image] preset skill could not be loaded', { presetId: input.imagePresetId });
    throw new ImageGenerationServiceError('图片预设规则加载失败，请稍后重试。', 500);
  }
  if (preparedInput.prompt.length > 32_000) {
    throw new ImageGenerationServiceError('预设规则与用户提示词合计不能超过 32,000 个字符。', 400);
  }

  try {
    return await provider.generate(preparedInput, { ...credentials, model: input.model });
  } catch (error) {
    if (error instanceof ImageGenerationServiceError) throw error;
    // 只记录状态码与错误码，避免把提示词、服务地址或服务商响应原文写入日志。
    const details = typeof error === 'object' && error !== null
      ? error as { status?: unknown; code?: unknown }
      : {};
    console.error('[image] provider request failed', {
      status: typeof details.status === 'number' ? details.status : undefined,
      code: typeof details.code === 'string' ? details.code : undefined,
    });
    throw new ImageGenerationServiceError('图像服务暂时无法完成请求，请检查模型配置后重试。', 502);
  }
}
