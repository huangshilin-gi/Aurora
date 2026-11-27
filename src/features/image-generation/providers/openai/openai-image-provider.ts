import OpenAI, { toFile } from 'openai';
import { isIP } from 'node:net';
import type { GenerateImageInput, GeneratedImage, ImageProviderCredentials } from '../../types';
import type { ImageGenerationProvider } from '../image-generation-provider';

const maxGeneratedImageBytes = 50 * 1024 * 1024;

function imageOutputError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function detectImageMimeType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e
    && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

async function downloadGeneratedImage(value: string): Promise<GeneratedImage> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw imageOutputError('IMAGE_RESULT_URL_INVALID', '图像服务返回了无效的图片地址。');
  }
  const hostname = url.hostname.toLocaleLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(hostname)
    || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw imageOutputError('IMAGE_RESULT_URL_INVALID', '图像服务返回了不受支持的图片地址。');
  }

  let response: Response;
  try {
    response = await fetch(url, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw imageOutputError('IMAGE_RESULT_DOWNLOAD_FAILED', '无法读取图像服务返回的图片。');
  }
  if (!response.ok) throw imageOutputError('IMAGE_RESULT_DOWNLOAD_FAILED', '读取图像服务返回的图片失败。');

  const contentLength = Number(response.headers.get('content-length') ?? 0);
  if (contentLength > maxGeneratedImageBytes) {
    throw imageOutputError('IMAGE_RESULT_TOO_LARGE', '图像服务返回的图片超过 50 MB。');
  }

  const reader = response.body?.getReader();
  if (!reader) throw imageOutputError('IMAGE_RESULT_EMPTY', '图像服务返回了空图片。');

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      totalBytes += chunk.byteLength;
      if (totalBytes > maxGeneratedImageBytes) {
        await reader.cancel().catch(() => {});
        throw imageOutputError('IMAGE_RESULT_TOO_LARGE', '图像服务返回的图片超过 50 MB。');
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    if (typeof code === 'string' && code.startsWith('IMAGE_RESULT_')) throw error;
    throw imageOutputError('IMAGE_RESULT_DOWNLOAD_FAILED', '下载图像服务返回的图片时连接中断。');
  } finally {
    reader.releaseLock();
  }

  const bytes = Buffer.concat(chunks, totalBytes);
  const mimeType = detectImageMimeType(bytes);
  if (!mimeType) throw imageOutputError('IMAGE_RESULT_INVALID_CONTENT', '图像服务返回内容不是受支持的图片格式。');
  return { mimeType, base64: bytes.toString('base64') };
}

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
    const results = await Promise.allSettled((response.data ?? []).map(async (image) => {
      if (image.b64_json) return { mimeType: 'image/png', base64: image.b64_json };
      if (image.url) return downloadGeneratedImage(image.url);
      return null;
    }));
    const images = results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : []);
    if (!images.length) {
      const failedDownload = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      throw failedDownload?.reason ?? imageOutputError('IMAGE_RESULT_MISSING', '图像服务没有返回图片数据。');
    }
    return images;
  },
};
