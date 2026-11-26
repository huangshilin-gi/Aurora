import { getWorkflowMediaUrl } from '@/lib/media-url';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';
import { createZip } from '@/lib/zip';

function safeFileName(value: string, fallback: string) {
  return value.normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '-').trim().slice(0, 180) || fallback;
}

export async function prepareImageDownload(images: WorkflowMediaAsset[], title: string, signal?: AbortSignal): Promise<{ blob: Blob; fileName: string }> {
  signal?.throwIfAborted();
  if (!images.length) throw new Error('没有可下载的图片。');
  const entries = await Promise.all(images.map(async (image, index) => {
    const fallback = `image-${index + 1}.${image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType === 'image/webp' ? 'webp' : 'png'}`;
    try {
      const response = await fetch(getWorkflowMediaUrl(image), { signal });
      if (!response.ok) throw new Error('读取图片失败');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) throw new Error('图片为空');
      return { name: `${String(index + 1).padStart(2, '0')}-${safeFileName(image.name, fallback)}`, bytes };
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(`无法下载第 ${index + 1} 张图片，请重试。`, { cause: error });
    }
  }));
  signal?.throwIfAborted();
  if (entries.length === 1) return { blob: new Blob([entries[0].bytes], { type: images[0].mimeType }), fileName: safeFileName(images[0].name, '生成图片.png') };
  const blob = await createZip(entries, signal);
  return { blob, fileName: `${safeFileName(title, '生成图片')}-${images.length}张.zip` };
}

export function saveImageDownload({ blob, fileName }: { blob: Blob; fileName: string }) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser time to start reading the object URL before releasing it.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
