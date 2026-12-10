import type { AgentAttachment, WorkflowMediaAsset } from '@/lib/workflow-types';
import { uploadMediaFiles } from '@/features/video/upload-media';
import { describeUploadFile } from '@/lib/storage-upload-files';

export const maxAgentAttachments = 8;
export const agentMaterialAccept = 'image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime,video/x-m4v,video/ogg,audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/aac,audio/flac,audio/opus,.jpg,.jpeg,.png,.webp,.gif,.avif,.mp4,.webm,.mov,.m4v,.ogv,.mp3,.wav,.ogg,.oga,.m4a,.aac,.flac,.opus';

function validateAgentMaterialFiles(files: File[], existingCount: number) {
  if (files.length + existingCount > maxAgentAttachments) throw new Error(`每条消息最多添加 ${maxAgentAttachments} 个素材，请减少文件后重试。`);
  if (files.some((file) => !file.size || file.size > 200 * 1024 * 1024)) throw new Error('单个素材需大于 0 字节且不超过 200 MB，请重新选择。');
  if (files.reduce((total, file) => total + file.size, 0) > 250 * 1024 * 1024) throw new Error('本次上传总大小不能超过 250 MB，请分批上传。');
  const details = files.map(describeUploadFile);
  if (details.some((detail) => !detail || detail.kind === 'file')) throw new Error('请选择支持的图片、视频或音频素材。');
  return details as Array<NonNullable<(typeof details)[number]>>;
}

export function prepareAgentMaterialUploads(files: File[], existingCount: number): AgentAttachment[] {
  const details = validateAgentMaterialFiles(files, existingCount);
  return files.map((file, index) => ({
    id: crypto.randomUUID(),
    name: file.name,
    mimeType: details[index].mimeType,
    kind: details[index].kind as AgentAttachment['kind'],
    url: URL.createObjectURL(file),
    uploadStatus: 'uploading',
  }));
}

export async function uploadAgentMaterials(files: File[], existingCount: number, signal: AbortSignal): Promise<AgentAttachment[]> {
  if (!files.length) return [];
  validateAgentMaterialFiles(files, existingCount);
  const assets = await uploadMediaFiles(files, signal);
  const supportedAssets = assets.filter((asset): asset is WorkflowMediaAsset & { kind: AgentAttachment['kind'] } => asset.kind !== 'file');
  if (assets.length !== files.length || supportedAssets.length !== assets.length || assets.some((asset) => !asset.url)) {
    throw new Error('素材上传结果不完整，请重新选择文件后重试。');
  }
  return supportedAssets.map((asset) => ({ ...asset, id: crypto.randomUUID() }));
}
