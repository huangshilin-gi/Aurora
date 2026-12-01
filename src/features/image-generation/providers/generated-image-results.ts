import { isIP } from 'node:net';
import type { GeneratedImage } from '../types';

const maxGeneratedImageBytes = 50 * 1024 * 1024;

type ImageResponseItem = { b64_json?: string; url?: string; error?: unknown };
type ImageResponse = { data?: readonly ImageResponseItem[]; error?: unknown };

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

async function readGeneratedImageResults(data?: readonly ImageResponseItem[]): Promise<GeneratedImage[]> {
  const results = await Promise.allSettled((data ?? []).map(async (image) => {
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
}

export async function requestGeneratedImages(count: number, request: (count: number) => Promise<ImageResponse>): Promise<GeneratedImage[]> {
  const response = await request(count);
  const images = await readGeneratedImageResults(response.data);
  if (images.length >= count) return images;
  console.info('[image] partial provider output', {
    requested: count, returned: response.data?.length ?? 0, usable: images.length,
  });
  // A rejected image or an unreadable URL may already represent an attempted generation.
  if (images.length !== response.data?.length || response.error || response.data.some((image) => image.error)) {
    return images;
  }

  const missing = count - images.length;
  const additional = await Promise.allSettled(Array.from({ length: missing }, async () => {
    const response = await request(1);
    const [image] = await readGeneratedImageResults(response.data);
    return image;
  }));
  return [...images, ...additional.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])];
}
