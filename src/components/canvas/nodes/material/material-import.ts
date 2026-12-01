import { createContext } from 'react';
import { createUniqueReferenceName } from '../../../../features/image-generation/references';
import { describeUploadFile, maxUploadFileBytes, maxUploadFileCount, maxUploadTotalBytes } from '../../../../lib/storage-upload-files';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';

export const OpenMaterialPickerContext = createContext<(nodeId: string) => void>(() => {});

type MaterialFile = NonNullable<ReturnType<typeof describeUploadFile>> & { file: File };

export function prepareMaterialFiles(selectedFiles: File[]) {
  const materials = selectedFiles.flatMap((file): MaterialFile[] => {
    const details = describeUploadFile(file);
    return details ? [{ file, ...details }] : [];
  });
  if (!materials.length) throw new Error('请选择支持的图片、视频、音频或 Markdown 文件。');
  if (materials.length > maxUploadFileCount) throw new Error(`每次最多上传 ${maxUploadFileCount} 个素材，请分批选择。`);
  if (materials.some(({ file }) => file.size === 0 || file.size > maxUploadFileBytes)) {
    throw new Error('单个素材需大于 0 字节且不超过 200 MB。');
  }
  if (materials.reduce((total, { file }) => total + file.size, 0) > maxUploadTotalBytes) {
    throw new Error('本次素材总大小不能超过 250 MB，请分批上传。');
  }
  return materials;
}

export function createMaterialData({ file, kind, mimeType }: MaterialFile, url: string, usedNames: string[], existingName?: string) {
  const referenceName = existingName || createUniqueReferenceName(file.name, usedNames);
  usedNames.push(referenceName);
  const media: WorkflowMediaAsset = { name: file.name, mimeType, url, kind, uploadStatus: 'uploading' };
  return { body: `已选择素材：${file.name}`, media, referenceName };
}

export async function uploadMaterials(files: File[], signal: AbortSignal) {
  const form = new FormData();
  files.forEach((file) => form.append('files', file, file.name));
  const response = await fetch('/api/storage/upload', { method: 'POST', body: form, signal });
  const result = await response.json() as { assets?: WorkflowMediaAsset[]; error?: string };
  if (!response.ok || result.assets?.length !== files.length || result.assets.some((asset) => !asset.url)) {
    throw new Error(result.error || '素材上传结果不完整，请重新选择文件。');
  }
  return result.assets.map((asset) => ({
    ...asset,
    storageUrl: asset.url,
    uploadStatus: undefined,
    uploadError: undefined,
  }));
}
