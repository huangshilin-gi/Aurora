import OpenAI, { toFile } from 'openai';
import type { GenerateImageInput, GeneratedImage, ImageProviderCredentials } from '../../types';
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
  // 模型能力集中登记在 adapter；增加其他模型时只需扩充此列表并确认参数兼容。
  models: [{ value: 'gpt-image-2', label: 'GPT Image 2' }],
  async generate(input: GenerateImageInput, credentials: ImageProviderCredentials): Promise<GeneratedImage[]> {
    const client = new OpenAI({
      apiKey: credentials.apiKey,
      maxRetries: 0,
      ...(credentials.baseUrl ? { baseURL: credentials.baseUrl } : {}),
    });
    const params = {
      model: credentials.model,
      prompt: input.references?.length
        ? `${input.prompt}\n\n参考图对应关系（按上传顺序）：\n${input.references.map((reference, index) => `第 ${index + 1} 张参考图对应 @${reference.referenceName}`).join('\n')}`
        : input.prompt,
      size: imageSizes[input.aspectRatio][input.size],
      // 面板以 1K/2K/4K 选择输出尺寸；模型渲染质量固定为 high。
      quality: 'high' as const,
      output_format: 'png' as const,
      n: input.count,
    };
    const response = input.references?.length
      ? await client.images.edit({
          ...params,
          image: await Promise.all(input.references.map((reference) => toFile(
            reference.bytes,
            reference.fileName,
            { type: reference.mimeType },
          ))),
        })
      : await client.images.generate(params);
    const images = response.data?.flatMap((image) => image.b64_json ? [{ mimeType: 'image/png', base64: image.b64_json }] : []) ?? [];
    if (!images.length) throw new Error('图像服务没有返回图片数据');
    return images;
  },
};
