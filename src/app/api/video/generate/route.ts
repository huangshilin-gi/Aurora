import { extractMentionedReferenceNames, referenceNamePattern } from '@/features/image-generation/references';
import { getVideoRuntimeConfig } from '@/features/video-generation/config';
import { getVideoModelProfile } from '@/features/video-generation/models';
import { VideoGenerationServiceError, createVideoTask } from '@/features/video-generation/service';
import type { CreateVideoInput, VideoReferenceFile } from '@/features/video-generation/types';
import type { VideoAspectRatio, VideoResolution } from '@/lib/workflow-types';
import { getVideoPointsCost } from '@/features/points/pricing';
import { insufficientPoints, requirePointsUser } from '@/lib/points';
import { databaseErrorResponse } from '@/lib/database';
import { holdVideoPoints, linkVideoTask, reportVideoTask, settleVideoPoints } from '@/features/video-generation/points';
import { isTosPublicObjectUrl, isTosStorageConfigured, TosStorageError, uploadToTos, type TosMediaKind } from '@/lib/tos-storage';
import { isVideoGenerationEnabled, videoGenerationMaintenanceError } from '@/features/video-generation/availability';

export const runtime = 'nodejs';
export const maxDuration = 120;

const maxPromptLength = 20_000;
const maxReferenceBytes = 100 * 1024 * 1024;
const maxTotalReferenceBytes = 200 * 1024 * 1024;
const imageMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const videoMimeTypes = new Set(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v']);
const audioMimeTypes = new Set(['audio/aac', 'audio/flac', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav']);

type ReferenceManifestItem = { referenceName: string; kind: 'image' | 'video' | 'audio'; fileName: string; url?: string; durationSeconds?: number };

function parseManifest(value: FormDataEntryValue | null, model: string): ReferenceManifestItem[] | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    const profile = getVideoModelProfile(model);
    if (!Array.isArray(parsed) || parsed.length > profile.maxReferences) return null;
    if (!parsed.every((item) => typeof item === 'object' && item !== null
      && 'referenceName' in item && typeof item.referenceName === 'string' && referenceNamePattern.test(item.referenceName)
      && 'kind' in item && (item.kind === 'image' || item.kind === 'video' || item.kind === 'audio')
      && 'fileName' in item && typeof item.fileName === 'string' && item.fileName.length <= 180
      && (!('url' in item) || typeof item.url === 'string')
      && (!('durationSeconds' in item) || typeof item.durationSeconds === 'number' && Number.isFinite(item.durationSeconds)))) return null;
    const names = parsed.map((item) => (item as ReferenceManifestItem).referenceName.toLocaleLowerCase());
    if (new Set(names).size !== names.length) return null;
    const manifest = parsed as ReferenceManifestItem[];
    if (profile.maxImages !== undefined && manifest.filter((item) => item.kind === 'image').length > profile.maxImages) return null;
    if (profile.maxVideos !== undefined && manifest.filter((item) => item.kind === 'video').length > profile.maxVideos) return null;
    if (profile.maxAudios !== undefined && manifest.filter((item) => item.kind === 'audio').length > profile.maxAudios) return null;
    if (manifest.some((item) => (item.kind === 'video' || item.kind === 'audio')
      && (!Number.isFinite(item.durationSeconds) || Number(item.durationSeconds) <= 0))) return null;
    return manifest;
  } catch {
    return null;
  }
}

function isSupportedReference(file: File, kind: ReferenceManifestItem['kind']): boolean {
  return isSupportedMimeType(file.type.toLowerCase(), kind);
}

function isSupportedMimeType(mimeType: string, kind: ReferenceManifestItem['kind']): boolean {
  return kind === 'image' ? imageMimeTypes.has(mimeType)
    : kind === 'video' ? videoMimeTypes.has(mimeType)
      : audioMimeTypes.has(mimeType);
}

function matchesImageSignature(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (mimeType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/webp') return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  return false;
}

function matchesVideoSignature(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'video/webm') return bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  if (['video/mp4', 'video/quicktime', 'video/x-m4v'].includes(mimeType)) {
    return bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
  }
  return false;
}

async function parseInput(formData: FormData): Promise<CreateVideoInput | null> {
  const promptValue = formData.get('prompt');
  const resolutionValue = formData.get('resolution');
  const aspectRatioValue = formData.get('aspectRatio');
  const durationValue = formData.get('duration');
  if (typeof promptValue !== 'string' || typeof resolutionValue !== 'string' || typeof aspectRatioValue !== 'string'
    || typeof durationValue !== 'string') return null;
  const prompt = promptValue.trim();
  const duration = Number(durationValue);
  const model = getVideoRuntimeConfig().model;
  const profile = getVideoModelProfile(model);
  if (!model || !prompt || prompt.length > maxPromptLength
    || !profile.resolutions.includes(resolutionValue as VideoResolution)
    || !profile.aspectRatios.includes(aspectRatioValue as VideoAspectRatio)
    || !Number.isInteger(duration) || duration < profile.minDuration || duration > profile.maxDuration) return null;

  const manifest = parseManifest(formData.get('referenceManifest'), model);
  if (!manifest) return null;
  const mentionedNames = extractMentionedReferenceNames(prompt);
  if (mentionedNames.length !== manifest.length || mentionedNames.some((name, index) => name.toLocaleLowerCase() !== manifest[index].referenceName.toLocaleLowerCase())) return null;
  const referenceValues = formData.getAll('references');
  const fileCount = manifest.filter((item) => !item.url).length;
  if (referenceValues.length !== fileCount || !referenceValues.every((value) => value instanceof File)) return null;

  const files = referenceValues as File[];
  const totalBytes = files.reduce((total, file) => total + file.size, 0);
  if (totalBytes > maxTotalReferenceBytes) throw new Error('连接素材总大小不能超过 200 MB。');

  let fileIndex = 0;
  const references: VideoReferenceFile[] = await Promise.all(manifest.map(async (item) => {
    const kind: TosMediaKind = item.kind;
    if (item.url) {
      if (!isTosPublicObjectUrl(item.url, kind)) throw new Error('视频引用只能使用此 TOS 桶内的公开素材地址。');
      const extension = item.fileName.split('.').pop()?.toLowerCase();
      const mimeType = item.kind === 'image'
        ? extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : extension === 'webp' ? 'image/webp' : 'image/png'
        : item.kind === 'video'
          ? extension === 'mov' ? 'video/quicktime' : extension === 'webm' ? 'video/webm' : 'video/mp4'
          : extension === 'wav' ? 'audio/wav' : extension === 'flac' ? 'audio/flac' : extension === 'm4a' ? 'audio/mp4'
            : extension === 'aac' ? 'audio/aac' : extension === 'ogg' || extension === 'oga' || extension === 'opus' ? 'audio/ogg' : 'audio/mpeg';
      if (!isSupportedMimeType(mimeType, item.kind)) throw new Error('TOS 引用素材格式不受支持。');
      return {
        referenceName: item.referenceName,
        fileName: item.fileName,
        mimeType,
        kind: item.kind,
        publicUrl: item.url,
        ...(item.durationSeconds ? { durationSeconds: item.durationSeconds } : {}),
      };
    }

    const file = files[fileIndex++];
    if (!file || file.size === 0 || file.size > maxReferenceBytes || !isSupportedReference(file, item.kind)) {
      throw new Error('视频引用仅支持 PNG、JPEG、WebP 图片，MP4、MOV、WebM 视频及常见音频格式，每个素材不超过 100 MB。');
    }
    const mimeType = file.type.toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const validSignature = item.kind === 'image' ? matchesImageSignature(bytes, mimeType)
      : item.kind === 'video' ? matchesVideoSignature(bytes, mimeType)
        : bytes.length > 4;
    if (!validSignature) throw new Error('素材文件内容与格式不匹配，请重新上传后重试。');
    const stored = await uploadToTos({ kind, fileName: item.fileName, mimeType, bytes: Buffer.from(bytes) });
    return {
      referenceName: item.referenceName,
      fileName: item.fileName,
      mimeType,
      kind: item.kind,
      publicUrl: stored.url,
      ...(item.durationSeconds ? { durationSeconds: item.durationSeconds } : {}),
    };
  }));

  const referenceKinds = new Set(references.map((reference) => reference.kind));
  const mode = referenceKinds.size > 1 ? 'mixed-reference'
    : referenceKinds.has('video') ? 'video-reference'
      : referenceKinds.has('audio') ? 'audio-reference'
        : referenceKinds.has('image') ? 'image-to-video' : 'text-to-video';
  return {
    prompt,
    model: getVideoRuntimeConfig().model,
    resolution: resolutionValue as VideoResolution,
    aspectRatio: aspectRatioValue as VideoAspectRatio,
    duration,
    references,
    mode,
  };
}

export async function POST(request: Request) {
  if (!isVideoGenerationEnabled()) {
    return Response.json({ error: videoGenerationMaintenanceError }, { status: 503 });
  }
  const user = await requirePointsUser();
  if (user instanceof Response) return user;
  if (!isTosStorageConfigured()) {
    return Response.json({ error: '请在 .env.local 配置 TOS_ACCESS_KEY 和 TOS_SECRET_KEY，视频引用素材需要先上传到 TOS。' }, { status: 503 });
  }
  const runtimeConfig = getVideoRuntimeConfig();
  if (!runtimeConfig.baseUrl) return Response.json({ error: '请在 .env.local 配置中转服务提供的 HTTPS VIDEO_BASE_URL。' }, { status: 503 });
  if (!runtimeConfig.model) return Response.json({ error: '请在 .env.local 配置 VIDEO_MODEL。' }, { status: 503 });
  if (!runtimeConfig.apiKey) return Response.json({ error: '请在 .env.local 配置 VIDEO_API_KEY。' }, { status: 503 });
  const cost = getVideoPointsCost(runtimeConfig.model);
  if (cost === undefined) return Response.json({ error: '当前视频模型暂无积分定价。' }, { status: 400 });

  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > maxTotalReferenceBytes + 2 * 1024 * 1024) {
    return Response.json({ error: '连接素材总大小不能超过 200 MB。' }, { status: 413 });
  }
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: '视频生成请求格式无效，请重新提交。' }, { status: 400 });
  }

  let input: CreateVideoInput | null;
  try {
    input = await parseInput(formData);
  } catch (error) {
    if (error instanceof TosStorageError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: error instanceof Error ? error.message : '连接素材无效，请检查格式和大小。' }, { status: 400 });
  }
  if (!input) return Response.json({ error: '提示词、引用素材或视频参数无效，请检查后重试。' }, { status: 400 });
  if (request.signal.aborted) return new Response(null, { status: 499 });
  const id = crypto.randomUUID();
  try {
    if (!await holdVideoPoints(id, user.id, cost)) return insufficientPoints(cost);
  } catch (error) {
    return databaseErrorResponse(error);
  }
  try {
    request.signal.throwIfAborted();
    const task = await createVideoTask(input);
    await linkVideoTask(id, task.id);
    return Response.json({ task: await reportVideoTask(task, id, cost) });
  } catch (error) {
    await settleVideoPoints(id, 'failed').catch(() => console.error('[video] 无法释放积分预留', { id }));
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof TosStorageError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof VideoGenerationServiceError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: '视频生成任务创建失败，请稍后重试。' }, { status: 500 });
  }
}
