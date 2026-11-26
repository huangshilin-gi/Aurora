'use client';

import { Download, Expand, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';

export function GeneratedImageActions({ media, images, title = '生成图片', selected }: { media: WorkflowMediaAsset; images?: WorkflowMediaAsset[]; title?: string; selected: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const downloadOperation = useRef<AbortController | null>(null);
  const allImages = images?.length ? images : [media];
  const downloadKey = allImages.map((image) => image.storageUrl ?? image.url).join('\n');
  const downloadLabel = allImages.length > 1 ? '下载全部图片' : '下载生成的图片';

  useEffect(() => () => downloadOperation.current?.abort(), []);
  useEffect(() => { setDownloadError(''); }, [downloadKey]);

  const download = async () => {
    if (downloadOperation.current) return;
    const operation = new AbortController();
    downloadOperation.current = operation;
    setIsDownloading(true);
    setDownloadError('');
    try {
      const { prepareImageDownload, saveImageDownload } = await import('@/features/image-generation/download');
      const result = await prepareImageDownload(allImages, title, operation.signal);
      operation.signal.throwIfAborted();
      saveImageDownload(result);
    } catch (error) {
      if (!operation.signal.aborted) setDownloadError(error instanceof Error ? error.message : '图片下载失败，请重试。');
    } finally {
      operation.abort();
      downloadOperation.current = null;
      setIsDownloading(false);
    }
  };

  // 使用原生 dialog 的模态焦点管理，并将预览放在 body 顶层，避免被画布缩放或裁切。
  useEffect(() => {
    const dialog = dialogRef.current;
    if (isPreviewOpen && dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, [isPreviewOpen]);

  return (
    <>
      <div
        className={`relative ml-auto flex items-center gap-1 transition-opacity duration-150 delay-100 group-hover:delay-0 group-focus-within:delay-0 hover:delay-0 ${selected || isDownloading || downloadError ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:opacity-100'}`}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="nodrag nopan grid h-8 w-8 place-items-center rounded-[9px] border border-white/25 bg-black text-white transition-colors hover:bg-white/10 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait"
          onClick={() => void download()} disabled={isDownloading} aria-busy={isDownloading}
          aria-label={isDownloading ? '正在准备图片下载' : downloadLabel}
          title={isDownloading ? '正在准备下载…' : allImages.length > 1 ? `下载全部 ${allImages.length} 张图片（ZIP）` : '下载图片'}
        >
          {isDownloading ? <LoaderCircle className="animate-spin" size={16} aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
        </button>
        {downloadError && !isPreviewOpen ? <p role="alert" className="nodrag nopan absolute right-0 top-10 z-50 w-60 rounded-[9px] border border-line-strong bg-panel px-3 py-2 text-[11px] leading-relaxed text-danger">{downloadError}</p> : null}
        <button
          type="button"
          className="nodrag nopan grid h-8 w-8 place-items-center rounded-[9px] border border-white/25 bg-black text-white transition-colors hover:bg-white/10 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          onClick={() => setIsPreviewOpen(true)}
          aria-label="放大查看生成的图片"
          title="放大查看"
        >
          <Expand size={16} aria-hidden="true" />
        </button>
      </div>

      {isPreviewOpen ? createPortal(
        <dialog
          ref={dialogRef}
          className="fixed inset-0 m-auto h-[min(92vh,1000px)] w-[min(94vw,1440px)] max-w-none overflow-hidden rounded-[18px] border border-white/20 bg-[#101010] p-0 text-white shadow-[0_24px_100px_rgba(0,0,0,.7)] backdrop:bg-black/85"
          aria-label={`图片预览：${media.name}`}
          onClose={() => setIsPreviewOpen(false)}
        >
          <div className="flex h-full min-h-0 flex-col">
            <div className="flex min-h-14 items-center gap-3 border-b border-white/10 px-4">
              <span className="min-w-0 flex-1 truncate text-xs text-[#e7e9eb]" title={media.name}>{media.name}</span>
              <button
                type="button"
                className="grid h-9 w-9 place-items-center rounded-[10px] border border-white/25 bg-black text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait"
                onClick={() => void download()} disabled={isDownloading} aria-busy={isDownloading}
                aria-label={isDownloading ? '正在准备图片下载' : downloadLabel}
                title={allImages.length > 1 ? `下载全部 ${allImages.length} 张图片（ZIP）` : '下载图片'}
              >
                {isDownloading ? <LoaderCircle className="animate-spin" size={17} aria-hidden="true" /> : <Download size={17} aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="grid h-9 w-9 place-items-center rounded-[10px] border border-white/25 bg-black text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                onClick={() => dialogRef.current?.close()}
                aria-label="关闭图片预览"
                title="关闭预览"
              >
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            {downloadError ? <p role="alert" className="px-4 py-2 text-xs text-danger">{downloadError}</p> : null}
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-black/50 p-4">
              <img className="max-h-full max-w-full object-contain" src={getWorkflowMediaUrl(media)} alt={media.name} />
            </div>
          </div>
        </dialog>,
        document.body,
      ) : null}
    </>
  );
}
