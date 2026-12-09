import { isTosStorageConfigured, TosStorageError, uploadToTos } from '@/lib/tos-storage';
import { describeUploadFile, maxUploadFileBytes, maxUploadFileCount, maxUploadTotalBytes } from '@/lib/storage-upload-files';

export const runtime = 'nodejs';
export const maxDuration = 120;

const maxVideoPosterBytes = 256 * 1024;

export async function POST(request: Request) {
  if (!isTosStorageConfigured()) {
    return Response.json({ error: '请在 .env.local 配置 TOS_ACCESS_KEY 和 TOS_SECRET_KEY。' }, { status: 503 });
  }
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > maxUploadTotalBytes + maxUploadFileCount * maxVideoPosterBytes + 2 * 1024 * 1024) {
    return Response.json({ error: '本次上传总大小不能超过 250 MB。' }, { status: 413 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: '上传请求格式无效，请重新选择素材。' }, { status: 400 });
  }
  const files = formData.getAll('files');
  if (files.length === 0 || files.length > maxUploadFileCount || !files.every((value) => value instanceof File)) {
    return Response.json({ error: `请选择 1 到 ${maxUploadFileCount} 个图片、视频、音频或 Markdown 文件。` }, { status: 400 });
  }
  const uploads = files as File[];
  const totalBytes = uploads.reduce((total, file) => total + file.size, 0);
  if (uploads.some((file) => file.size === 0 || file.size > maxUploadFileBytes) || totalBytes > maxUploadTotalBytes) {
    return Response.json({ error: '单个素材不能超过 200 MB，本次上传总大小不能超过 250 MB。' }, { status: 413 });
  }

  const posters = new Map<number, File>();
  let posterBytes = 0;
  for (const [field, value] of formData.entries()) {
    if (!field.startsWith('poster-')) continue;
    const index = Number(field.slice('poster-'.length));
    const file = value instanceof File ? value : undefined;
    const source = Number.isInteger(index) && index >= 0 ? uploads[index] : undefined;
    const sourceDetails = source ? describeUploadFile(source) : undefined;
    if (!file || !sourceDetails || sourceDetails.kind !== 'video' || file.type !== 'image/jpeg'
      || !file.size || file.size > maxVideoPosterBytes || posters.has(index)) {
      return Response.json({ error: '视频封面格式或大小无效。' }, { status: 400 });
    }
    posters.set(index, file);
    posterBytes += file.size;
  }
  if (posterBytes > maxVideoPosterBytes * maxUploadFileCount) {
    return Response.json({ error: '视频封面文件过大。' }, { status: 413 });
  }

  try {
    const assets = [];
    for (const [index, file] of uploads.entries()) {
      const details = describeUploadFile(file);
      if (!details) return Response.json({ error: `不支持该素材格式：${file.name}` }, { status: 400 });
      const bytes = Buffer.from(await file.arrayBuffer());
      const stored = await uploadToTos({ kind: details.kind, fileName: file.name, mimeType: details.mimeType, bytes });
      let posterUrl: string | undefined;
      const poster = posters.get(index);
      if (poster) {
        try {
          const posterStored = await uploadToTos({
            kind: 'image',
            fileName: poster.name,
            mimeType: 'image/jpeg',
            bytes: Buffer.from(await poster.arrayBuffer()),
          });
          posterUrl = posterStored.url;
        } catch {
          console.warn('[tos] optional video poster upload failed');
        }
      }
      assets.push({ name: file.name, mimeType: details.mimeType, kind: details.kind, url: stored.url,
        ...(posterUrl ? { posterUrl } : {}) });
    }
    return Response.json({ assets });
  } catch (error) {
    if (error instanceof TosStorageError) {
      if (error.status >= 500) console.error('[tos] upload request failed', { status: error.status });
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error('[tos] upload request failed');
    return Response.json({ error: '素材上传到火山 TOS 失败，请稍后重试。' }, { status: 502 });
  }
}
