import { createUniqueReferenceName, getSupportedImageMimeType } from '@/features/image-generation/references';
import { getVideoReferenceMimeType } from '@/features/video-generation/references';
import type { NodeReferenceAsset, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';

export const imageReferenceAccept = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
export const videoReferenceAccept = `${imageReferenceAccept},video/mp4,video/quicktime,video/webm,video/x-m4v,audio/aac,audio/flac,audio/mp4,audio/mpeg,audio/ogg,audio/wav,.mp4,.mov,.webm,.m4v,.aac,.flac,.m4a,.mp3,.ogg,.oga,.wav`;

export function prepareReferenceUploads(files: File[], kind: 'image' | 'video', nodes: WorkflowNode[], maxCount: number, existingCount: number): NodeReferenceAsset[] {
  if (files.length + existingCount > maxCount) throw new Error(`最多添加 ${maxCount} 个参考素材，请减少文件后重试。`);
  if (files.length > 40) throw new Error('每次最多上传 40 个素材，请分批上传。');
  const maxFileBytes = (kind === 'image' ? 20 : 100) * 1024 * 1024;
  if (files.some((file) => !file.size || file.size > maxFileBytes)) throw new Error(`单个参考素材需大于 0 字节且不超过 ${kind === 'image' ? 20 : 100} MB。`);
  if (files.reduce((sum, file) => sum + file.size, 0) > (kind === 'image' ? 50 : 200) * 1024 * 1024) {
    throw new Error(`本次参考素材总大小不能超过 ${kind === 'image' ? 50 : 200} MB，请分批上传。`);
  }
  const usedNames = nodes.flatMap((node) => [node.data.referenceName ?? '',
    ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
    ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName)]);
  return files.map((file) => {
    const mimeType = kind === 'image' ? getSupportedImageMimeType(file.type, file.name)
      : getVideoReferenceMimeType({ name: file.name, mimeType: file.type, kind: 'file', url: '' });
    if (!mimeType) throw new Error(`不支持的参考素材格式：${file.name}。${kind === 'image' ? '请选择 PNG、JPEG 或 WebP 图片。' : '请选择图片、视频或音频。'}`);
    const mediaKind = mimeType.split('/')[0] as 'image' | 'video' | 'audio';
    const referenceName = createUniqueReferenceName(file.name, usedNames);
    usedNames.push(referenceName);
    return { id: `reference-${crypto.randomUUID()}`, referenceName,
      media: { name: file.name, mimeType, kind: mediaKind, url: '', uploadStatus: 'uploading' } };
  });
}

export async function uploadReferenceFiles(files: File[], signal: AbortSignal): Promise<WorkflowMediaAsset[]> {
  const form = new FormData();
  files.forEach((file) => form.append('files', file, file.name));
  const response = await fetch('/api/storage/upload', { method: 'POST', body: form, signal });
  const result = await response.json() as { assets?: WorkflowMediaAsset[]; error?: string };
  if (!response.ok) throw new Error(result.error || '参考素材上传失败，请重试。');
  if (result.assets?.length !== files.length || result.assets.some((asset) => !asset.url || !['image', 'video', 'audio'].includes(asset.kind))) {
    throw new Error('参考素材上传结果不完整，请重新选择文件。');
  }
  return result.assets.map((asset) => ({ ...asset, storageUrl: asset.url }));
}
