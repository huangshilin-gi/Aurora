import { isTosStorageConfigured, TosStorageError, uploadToTos } from '@/lib/tos-storage';
import { describeUploadFile, maxUploadFileBytes, maxUploadFileCount, maxUploadTotalBytes } from '@/lib/storage-upload-files';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: Request) {
  if (!isTosStorageConfigured()) {
    return Response.json({ error: '请在 .env.local 配置 TOS_ACCESS_KEY 和 TOS_SECRET_KEY。' }, { status: 503 });
  }
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > maxUploadTotalBytes + 2 * 1024 * 1024) {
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

  try {
    const assets = [];
    for (const file of uploads) {
      const details = describeUploadFile(file);
      if (!details) return Response.json({ error: `不支持该素材格式：${file.name}` }, { status: 400 });
      const bytes = Buffer.from(await file.arrayBuffer());
      const stored = await uploadToTos({ kind: details.kind, fileName: file.name, mimeType: details.mimeType, bytes });
      assets.push({ name: file.name, mimeType: details.mimeType, kind: details.kind, url: stored.url });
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
