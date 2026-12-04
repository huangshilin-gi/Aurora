import OpenAI, { toFile } from 'openai';
import { formatImagePromptWithReferences } from '../../references';
import { requestGeneratedImages } from '../generated-image-results';
import { imageAspectRatios, imageResolutions, type GenerateImageInput, type GeneratedImage, type ImageProviderCredentials } from '../../types';
import type { ImageGenerationProvider } from '../image-generation-provider';

// 把画幅和清晰度选择集中映射到模型接受的尺寸，后续替换模型时只需调整 adapter。
const imageSizes = {
  '16:9': { '1K': '1024x576', '2K': '2048x1152', '4K': '3840x2160' },
  '9:16': { '1K': '576x1024', '2K': '1152x2048', '4K': '2160x3840' },
  '4:3': { '1K': '1024x768', '2K': '2048x1536', '4K': '3840x2880' },
  '3:4': { '1K': '768x1024', '2K': '1536x2048', '4K': '2880x3840' },
  '1:1': { '1K': '1024x1024', '2K': '2048x2048', '4K': '2880x2880' },
  '3:2': { '1K': '768x512', '2K': '1536x1024', '4K': '3072x2048' },
  '2:3': { '1K': '512x768', '2K': '1024x1536', '4K': '2048x3072' },
  '21:9': { '1K': '1344x576', '2K': '2688x1152', '4K': '3584x1536' },
  '2:1': { '1K': '1024x512', '2K': '2048x1024', '4K': '3840x1920' },
} as const;

export const openAIImageProvider: ImageGenerationProvider = {
  id: 'openai',
  label: 'OpenAI-compatible Images API',
  apiKeyEnv: 'IMAGE_API_KEY',
  baseUrlEnv: 'IMAGE_BASE_URL',
  models: [{ value: 'gpt-image-2', label: 'GPT Image 2', capabilities: {
    aspectRatios: imageAspectRatios, resolutions: imageResolutions, referenceImages: true,
  } }],
  async generate(input: GenerateImageInput, credentials: ImageProviderCredentials): Promise<GeneratedImage[]> {
    const client = new OpenAI({
      apiKey: credentials.apiKey,
      maxRetries: 0,
      ...(credentials.baseUrl ? { baseURL: credentials.baseUrl } : {}),
    });
    const images = await Promise.all((input.references ?? []).map((reference) => toFile(
      reference.bytes, reference.fileName, { type: reference.mimeType },
    )));
    return requestGeneratedImages(input.count, (count) => {
      const params = {
        model: credentials.model,
        prompt: formatImagePromptWithReferences(input, count),
        size: imageSizes[input.aspectRatio][input.size],
        // 面板以 1K/2K/4K 选择输出尺寸；模型渲染质量固定为 high。
        quality: 'high' as const,
        output_format: 'png' as const,
        n: count,
      };
      return images.length ? client.images.edit({ ...params, image: images }) : client.images.generate(params);
    });
  },
};
