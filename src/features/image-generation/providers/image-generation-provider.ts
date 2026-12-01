import type { GenerateImageInput, GeneratedImage, ImageModelOption, ImageProviderCredentials } from '../types';

/**
 * 统一各家图像服务的输入与结果，业务路由不直接依赖某个厂商的 SDK。
 */
export interface ImageGenerationProvider {
  readonly id: string;
  readonly label: string;
  readonly apiKeyEnv: string;
  readonly baseUrlEnv: string;
  readonly models: readonly ImageModelOption[];
  validateInput?(input: GenerateImageInput): string | undefined;
  generate(input: GenerateImageInput, credentials: ImageProviderCredentials): Promise<GeneratedImage[]>;
}
