import { ImageGenerationServiceError, generateImage } from '@/features/image-generation/service';
import { extractMentionedReferenceNames, referenceNamePattern } from '@/features/image-generation/references';
import type { GenerateImageInput } from '@/features/image-generation/types';
import { isImageCount } from '@/features/image-generation/count';
import { getFixedImagePresetAspectRatio, isPromptSkillPreset } from '@/features/image-generation/presets';
import { getImagePointsCost } from '@/features/points/pricing';
import { refundPoints, requirePointsUser, reserveGenerationPoints } from '@/lib/points';
import { downloadFromTos, isTosStorageConfigured, TosStorageError, uploadToTos } from '@/lib/tos-storage';

export const runtime = 'nodejs';
export const maxDuration = 120;

const maxPromptLength = 32_000;
const maxReferenceCount = 16;
const maxReferenceImageBytes = 20 * 1024 * 1024;
const maxTotalImageBytes = 50 * 1024 * 1024;
const aspectRatios = ['16:9', '9:16', '4:3', '3:4', '1:1', '3:2', '2:3', '21:9', '2:1'] as const;
const sizes = ['1K', '2K', '4K'] as const;
const imageMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);

class ImagePayloadTooLargeError extends Error {}

function parseReferenceNames(value: FormDataEntryValue | null): string[] | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length > maxReferenceCount) return null;
    if (!parsed.every((name) => typeof name === 'string' && referenceNamePattern.test(name))) return null;
    const normalized = parsed.map((name: string) => name.toLocaleLowerCase());
    if (new Set(normalized).size !== normalized.length) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function parseInput(formData: FormData): Promise<GenerateImageInput | null> {
  const promptValue = formData.get('prompt');
  const aspectRatioValue = formData.get('aspectRatio');
  const sizeValue = formData.get('size');
  const modelValue = formData.get('model');
  const countValue = formData.get('count');
  const imagePresetValue = formData.get('imagePresetId');
  const count = countValue === null ? 1 : typeof countValue === 'string' ? Number(countValue) : NaN;
  if (!isImageCount(count)) return null;
  if (typeof promptValue !== 'string' || typeof aspectRatioValue !== 'string'
    || typeof sizeValue !== 'string' || typeof modelValue !== 'string') return null;
  const imagePresetId = imagePresetValue === null || imagePresetValue === '' ? undefined
    : typeof imagePresetValue === 'string' && isPromptSkillPreset(imagePresetValue) ? imagePresetValue : null;
  if (imagePresetId === null) return null;
  const prompt = imagePresetId ? promptValue.replaceAll('\r\n', '\n') : promptValue.trim();
  if ((!prompt && !imagePresetId) || prompt.length > maxPromptLength || modelValue.length > 120) return null;
  if (isPromptSkillPreset(imagePresetId) && extractMentionedReferenceNames(prompt).length === 0) return null;
  if (!aspectRatios.includes(aspectRatioValue as (typeof aspectRatios)[number])) return null;
  const fixedAspectRatio = getFixedImagePresetAspectRatio(imagePresetId);
  if (fixedAspectRatio && aspectRatioValue !== fixedAspectRatio) return null;
  if (!sizes.includes(sizeValue as (typeof sizes)[number])) return null;

  const referenceNames = parseReferenceNames(formData.get('referenceNames'));
  if (!referenceNames) return null;
  if (isPromptSkillPreset(imagePresetId) && referenceNames.length === 0) return null;
  const promptReferenceNames = extractMentionedReferenceNames(prompt);
  if (promptReferenceNames.length !== referenceNames.length
    || promptReferenceNames.some((name, index) => name.toLocaleLowerCase() !== referenceNames[index].toLocaleLowerCase())) {
    return null;
  }
  const imageValues = formData.getAll('images');
  let referenceUrls: Array<string | null>;
  try {
    const parsed: unknown = JSON.parse(String(formData.get('referenceUrls') ?? '[]'));
    if (!Array.isArray(parsed) || parsed.length !== referenceNames.length
      || !parsed.every((value) => value === null || typeof value === 'string')) return null;
    referenceUrls = parsed;
  } catch {
    return null;
  }
  const localReferenceCount = referenceUrls.filter((url) => url === null).length;
  if (localReferenceCount !== imageValues.length) return null;
  if (imageValues.length > maxReferenceCount || !imageValues.every((value) => value instanceof File)) return null;

  const files = imageValues as File[];
  const totalBytes = files.reduce((total, file) => total + file.size, 0);
  if (totalBytes > maxTotalImageBytes) throw new ImagePayloadTooLargeError();
  if (files.some((file) => file.size === 0 || file.size > maxReferenceImageBytes || !imageMimeTypes.has(file.type.toLowerCase()))) {
    throw new Error('图片格式或大小不符合要求');
  }
  let fileIndex = 0;
  const references = await Promise.all(referenceNames.map(async (referenceName, index) => {
    const url = referenceUrls[index];
    if (url) {
      const bytes = await downloadFromTos(url, 'image', maxReferenceImageBytes);
      const mimeType = url.toLowerCase().endsWith('.jpg') || url.toLowerCase().endsWith('.jpeg') ? 'image/jpeg'
        : url.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png';
      if (!matchesImageSignature(bytes, mimeType)) throw new Error('TOS 图片文件内容与格式不匹配');
      return { referenceName, fileName: `${referenceName}.${mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice(6)}`, mimeType, bytes: new Uint8Array(bytes) };
    }
    const file = files[fileIndex++];
    if (!file) throw new Error('引用图片数量与提示词中的素材标签不匹配。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!matchesImageSignature(bytes, file.type.toLowerCase())) throw new Error('图片文件内容与格式不匹配');
    return {
      referenceName,
      fileName: file.name.slice(0, 180) || `reference-${index + 1}.png`,
      mimeType: file.type.toLowerCase(),
      bytes,
    };
  }));
  if (references.reduce((total, reference) => total + reference.bytes.byteLength, 0) > maxTotalImageBytes) {
    throw new ImagePayloadTooLargeError();
  }

  return {
    prompt,
    imagePresetId,
    aspectRatio: aspectRatioValue as GenerateImageInput['aspectRatio'],
    size: sizeValue as GenerateImageInput['size'],
    model: modelValue,
    count,
    references,
  };
}

function matchesImageSignature(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/png') {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e
      && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (mimeType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/webp') {
    return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  }
  return false;
}

export async function POST(request: Request) {
  const user = await requirePointsUser();
  if (user instanceof Response) return user;
  if (!isTosStorageConfigured()) {
    return Response.json({ error: '请先在 .env.local 配置 TOS_ACCESS_KEY 和 TOS_SECRET_KEY，生成结果需要保存到火山 TOS。' }, { status: 503 });
  }
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > maxTotalImageBytes + 2 * 1024 * 1024) {
    return Response.json({ error: '引用图片总大小不能超过 50 MB。' }, { status: 413 });
  }
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: '图像请求格式无效，请重新提交。' }, { status: 400 });
  }

  let input: GenerateImageInput | null;
  try {
    input = await parseInput(formData);
  } catch (error) {
    if (error instanceof ImagePayloadTooLargeError) {
      return Response.json({ error: '引用图片总大小不能超过 50 MB。' }, { status: 413 });
    }
    if (error instanceof TosStorageError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: '引用图片仅支持 PNG、JPEG 或 WebP，单张不超过 20 MB。' }, { status: 400 });
  }
  if (!input) return Response.json({ error: '提示词、引用名称、图片文件或图像参数无效，请检查后重试。' }, { status: 400 });
  const cost = getImagePointsCost(input.model, input.count);
  if (cost === undefined) return Response.json({ error: '该图像模型暂无积分定价。' }, { status: 400 });
  if (request.signal.aborted) return new Response(null, { status: 499 });
  const reservationError = await reserveGenerationPoints(user.id, cost);
  if (reservationError) return reservationError;

  try {
    request.signal.throwIfAborted();
    const generated = (await generateImage(input)).slice(0, input.count);
    const batchId = crypto.randomUUID();
    const images = await Promise.all(generated.map(async (image, index) => {
      const extension = image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType === 'image/webp' ? 'webp' : 'png';
      const name = `generated-image-${batchId}-${index + 1}.${extension}`;
      const stored = await uploadToTos({
        kind: 'image', fileName: name, mimeType: image.mimeType,
        bytes: Buffer.from(image.base64, 'base64'),
      });
      return { name, mimeType: image.mimeType, url: stored.url };
    }));
    const pointsSpent = getImagePointsCost(input.model, images.length)!;
    if (pointsSpent < cost) await refundPoints(user.id, cost - pointsSpent);
    // Keep the first-result field for single-image callers such as panorama generation.
    return Response.json({ image: images[0], images, pointsSpent });
  } catch (error) {
    await refundPoints(user.id, cost);
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof TosStorageError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof ImageGenerationServiceError) {
      if (error.status >= 500) console.error('[image] 图像生成服务不可用', { status: error.status });
      return Response.json({ error: error.message }, { status: error.status });
    }

    console.error('[image] 未处理的图像生成错误');
    return Response.json({ error: '图像生成失败，请稍后重试。' }, { status: 500 });
  }
}
