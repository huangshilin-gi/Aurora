import type { AgentAttachment } from '@/lib/workflow-types';

export const maxAgentAttachments = 8;
export const agentMaterialAccept = 'image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime,video/x-m4v,video/ogg,audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/aac,audio/flac,audio/opus,.jpg,.jpeg,.png,.webp,.gif,.avif,.mp4,.webm,.mov,.m4v,.ogv,.mp3,.wav,.ogg,.oga,.m4a,.aac,.flac,.opus';

export const agentMaterialLabels = { image: '图片', video: '视频', audio: '音频' };

export async function uploadAgentMaterials(files: File[], existingCount: number, signal: AbortSignal): Promise<AgentAttachment[]> {
  if (!files.length) return [];
  if (files.length + existingCount > maxAgentAttachments) throw new Error(`每条消息最多添加 ${maxAgentAttachments} 个素材，请减少文件后重试。`);
  if (files.some((file) => !file.size || file.size > 200 * 1024 * 1024)) throw new Error('单个素材需大于 0 字节且不超过 200 MB，请重新选择。');
  if (files.reduce((total, file) => total + file.size, 0) > 250 * 1024 * 1024) throw new Error('本次上传总大小不能超过 250 MB，请分批上传。');
  const form = new FormData();
  files.forEach((file) => form.append('files', file, file.name));
  const response = await fetch('/api/storage/upload', { method: 'POST', body: form, signal });
  const result = await response.json() as { assets?: Array<Omit<AgentAttachment, 'id'>>; error?: string };
  if (!response.ok) throw new Error(result.error || '素材上传失败，请重试。');
  if (result.assets?.length !== files.length || result.assets.some((asset) => !asset.url || !['image', 'video', 'audio'].includes(asset.kind))) {
    throw new Error('素材上传结果不完整，请重新选择文件后重试。');
  }
  return result.assets.map((asset) => ({ ...asset, id: crypto.randomUUID() }));
}
