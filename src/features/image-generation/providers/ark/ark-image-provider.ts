import OpenAI from 'openai';
import { continuousStoryboardPresetId } from '../../presets';
import { formatImagePromptWithReferences } from '../../references';
import { imageAspectRatios, imageResolutions, type ImageAspectRatio, type ImageResolution } from '../../types';
import { requestGeneratedImages } from '../generated-image-results';
import type { ImageGenerationProvider } from '../image-generation-provider';

const maxTotalImages = 15;

// Seedream 4.0 的尺寸规格。全景使用 2:1，并保持在模型的总像素范围内。
const imageSizes: Record<ImageAspectRatio, Record<ImageResolution, string>> = {
  '16:9': { '1K': '1280x720', '2K': '2848x1600', '4K': '5504x3040' },
  '9:16': { '1K': '720x1280', '2K': '1600x2848', '4K': '3040x5504' },
  '4:3': { '1K': '1152x864', '2K': '2304x1728', '4K': '4704x3520' },
  '3:4': { '1K': '864x1152', '2K': '1728x2304', '4K': '3520x4704' },
  '1:1': { '1K': '1024x1024', '2K': '2048x2048', '4K': '4096x4096' },
  '3:2': { '1K': '1248x832', '2K': '2496x1664', '4K': '4992x3328' },
  '2:3': { '1K': '832x1248', '2K': '1664x2496', '4K': '3328x4992' },
  '21:9': { '1K': '1512x648', '2K': '3136x1344', '4K': '6240x2656' },
  '2:1': { '1K': '1408x704', '2K': '2880x1440', '4K': '5760x2880' },
};

export const arkImageProvider: ImageGenerationProvider = {
  id: 'ark',
  label: '火山方舟',
  apiKeyEnv: 'ARK_API_KEY',
  baseUrlEnv: 'ARK_BASE_URL',
  models: [{ value: 'doubao-seedream-4-0-20260415', label: 'Doubao-Seedream-4.0', capabilities: {
    aspectRatios: imageAspectRatios, resolutions: imageResolutions, referenceImages: true,
  } }],
  validateInput(input) {
    if ((input.references?.length ?? 0) + input.count > maxTotalImages) {
      return `Doubao-Seedream-4.0 的参考图和生成图合计最多 ${maxTotalImages} 张，请减少后重试。`;
    }
  },
  async generate(input, credentials) {
    const client = new OpenAI({
      apiKey: credentials.apiKey,
      baseURL: credentials.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3',
      maxRetries: 0,
    });
    const references = input.references?.map(({ mimeType, bytes }) =>
      `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`);
    const isStoryboard = input.imagePresetId === continuousStoryboardPresetId;
    return requestGeneratedImages(input.count, (count) => {
      const isBatch = count > 1;
      let prompt = formatImagePromptWithReferences(input, count);
      if (isBatch) {
        prompt = isStoryboard
          ? `输出 ${count} 张结果图。每张结果图默认是一套完整的静态分镜网格。各图的帧分配以用户指定为准。\n\n${prompt}`
          : `${prompt}\n\n请输出一组包含 ${count} 张独立图片的组图。`;
      }
      const params = {
        model: credentials.model,
        prompt,
        size: imageSizes[input.aspectRatio][input.size],
        response_format: 'url' as const,
        watermark: !isStoryboard,
        ...(references?.length ? { image: references.length === 1 ? references[0] : references } : {}),
        sequential_image_generation: isBatch ? 'auto' : 'disabled',
        ...(isBatch ? { sequential_image_generation_options: { max_images: count } } : {}),
      };
      return client.images.generate(params);
    });
  },
};
