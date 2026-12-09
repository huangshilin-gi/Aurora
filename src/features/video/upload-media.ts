import { describeUploadFile } from '@/lib/storage-upload-files';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';
import { createVideoPoster, type CapturedVideoPoster } from './video-poster';

const posterGenerationConcurrency = 2;

async function createUploadPosters(files: File[], signal: AbortSignal) {
  const posters: Array<CapturedVideoPoster | undefined> = Array.from({ length: files.length });
  const videoIndexes = files.flatMap((file, index) => describeUploadFile(file)?.kind === 'video' ? [index] : []);
  let nextVideo = 0;

  const generateNextPoster = async () => {
    while (nextVideo < videoIndexes.length) {
      signal.throwIfAborted();
      const index = videoIndexes[nextVideo++];
      posters[index] = await createVideoPoster(files[index], files[index].name, signal);
    }
  };

  await Promise.all(Array.from(
    { length: Math.min(posterGenerationConcurrency, videoIndexes.length) },
    () => generateNextPoster(),
  ));
  return posters;
}

export async function uploadMediaFiles(files: File[], signal: AbortSignal): Promise<WorkflowMediaAsset[]> {
  const posters = await createUploadPosters(files, signal);
  signal.throwIfAborted();

  const form = new FormData();
  files.forEach((file, index) => {
    form.append('files', file, file.name);
    const poster = posters[index]?.file;
    if (poster) form.append(`poster-${index}`, poster, poster.name);
  });

  const response = await fetch('/api/storage/upload', { method: 'POST', body: form, signal });
  const result = await response.json() as { assets?: WorkflowMediaAsset[]; error?: string };
  if (!response.ok || result.assets?.length !== files.length || result.assets.some((asset) => !asset.url)) {
    throw new Error(result.error || '素材上传结果不完整，请重新选择文件。');
  }

  return result.assets.map((asset, index) => ({
    ...asset,
    storageUrl: asset.url,
    ...(posters[index] ? { durationSeconds: asset.durationSeconds ?? posters[index].durationSeconds } : {}),
  }));
}

export async function createAndUploadVideoPoster(url: string, fileName: string, signal: AbortSignal) {
  const poster = await createVideoPoster(url, fileName, signal);
  if (!poster) return undefined;
  const [uploaded] = await uploadMediaFiles([poster.file], signal);
  return uploaded?.url ? { posterUrl: uploaded.url, durationSeconds: poster.durationSeconds } : undefined;
}
