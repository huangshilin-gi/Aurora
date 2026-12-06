'use client';

import { Ellipsis, LoaderCircle, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  deleteCreationGeneration,
  listCreationGenerations,
  subscribeToCreationChanges,
  type CreationGenerationRecord,
} from './creation-records';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';
import { getImagePreviewUrl, getWorkflowMediaUrl } from '@/lib/media-url';
import { GenerationLoading } from '@/components/workspace/GenerationLoading';
import { captureDialogTrigger, ElasticDialog, type DialogTrigger } from '@/components/ElasticDialog';
import { Iconfont } from '@/components/Iconfont';
import { CreationComposer } from './CreationComposer';
import { useCreationSession } from './CreationSession';
import styles from './CreationStudio.module.css';

const creationDateFormatter = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

type ImagePreview = {
  src: string;
  alt: string;
  bounds: { left: number; top: number; width: number; height: number };
};

function getImagePreviewBounds(image: HTMLImageElement) {
  const rect = image.getBoundingClientRect();
  if (!rect.width || !rect.height || rect.right < 0 || rect.bottom < 0
    || rect.left > window.innerWidth || rect.top > window.innerHeight) return null;

  const padding = 16;
  const maxWidth = Math.max(0, window.innerWidth - padding * 2);
  const maxHeight = Math.max(0, window.innerHeight - padding * 2);
  const scale = Math.min(2, maxWidth / rect.width, maxHeight / rect.height);
  if (!scale) return null;

  const width = rect.width * scale;
  const height = rect.height * scale;
  const left = Math.min(Math.max(rect.left + rect.width / 2 - width / 2, padding), window.innerWidth - padding - width);
  const top = Math.min(Math.max(rect.top + rect.height / 2 - height / 2, padding), window.innerHeight - padding - height);
  return { left, top, width, height };
}

function CreationResultCard({ record, onDelete }: { record: CreationGenerationRecord; onDelete: (record: CreationGenerationRecord, trigger: DialogTrigger) => void }) {
  const node = record.node;
  const images = node.data.generatedImages?.length
    ? node.data.generatedImages
    : node.data.media?.kind === 'image' ? [node.data.media] : [];
  const video = node.data.media?.kind === 'video' ? node.data.media : undefined;
  const isImage = record.kind === 'image';
  const error = isImage ? node.data.imageError : node.data.videoError;
  const hasMedia = isImage ? images.length > 0 : Boolean(video);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const [imagePreview, setImagePreview] = useState<ImagePreview | null>(null);
  const previewTarget = useRef<HTMLImageElement | null>(null);
  const imagePreviewActive = imagePreview !== null;

  useEffect(() => {
    if (!imagePreviewActive) return;

    let frame = 0;
    const updatePreviewPosition = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const target = previewTarget.current;
        if (!target?.isConnected) {
          setImagePreview(null);
          return;
        }
        const bounds = getImagePreviewBounds(target);
        if (!bounds) {
          previewTarget.current = null;
          setImagePreview(null);
          return;
        }
        setImagePreview((current) => current && (current.bounds.left !== bounds.left || current.bounds.top !== bounds.top
          || current.bounds.width !== bounds.width || current.bounds.height !== bounds.height) ? { ...current, bounds } : current);
      });
    };

    window.addEventListener('resize', updatePreviewPosition);
    window.addEventListener('scroll', updatePreviewPosition, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', updatePreviewPosition);
      window.removeEventListener('scroll', updatePreviewPosition, true);
    };
  }, [imagePreviewActive]);

  const showImagePreview = (image: HTMLImageElement, src: string, alt: string) => {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const bounds = getImagePreviewBounds(image);
    if (!bounds) return;
    previewTarget.current = image;
    setImagePreview({ src, alt, bounds });
  };

  const hideImagePreview = () => {
    previewTarget.current = null;
    setImagePreview(null);
  };

  const downloadMedia = async () => {
    if (!hasMedia || downloading || record.status === 'generating') return;
    setDownloading(true);
    setDownloadError('');
    try {
      const { saveImageDownload, prepareImageDownload } = await import('@/features/image-generation/download');
      if (isImage) {
        saveImageDownload(await prepareImageDownload(images, node.data.title || '生成图片'));
      } else if (video) {
        const response = await fetch(getWorkflowMediaUrl(video));
        if (!response.ok) throw new Error('视频下载失败，请稍后重试。');
        const blob = await response.blob();
        if (!blob.size) throw new Error('视频文件为空，请稍后重试。');
        const extension = video.mimeType.includes('webm') ? 'webm' : video.mimeType.includes('quicktime') ? 'mov' : 'mp4';
        const fileName = (video.name || `生成视频.${extension}`).replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '-').trim() || `生成视频.${extension}`;
        saveImageDownload({ blob, fileName });
      }
    } catch (cause) {
      setDownloadError(cause instanceof Error ? cause.message : '下载失败，请重试。');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <article className="relative overflow-hidden rounded-[18px] bg-[#1b1b1b] shadow-[0_10px_36px_rgba(0,0,0,.22)]">
      {record.status === 'generating' ? (
        <div className="relative aspect-[4/3]">
          <GenerationLoading kind={record.kind} label={isImage ? '正在生成图片' : '正在生成视频'} />
        </div>
      ) : isImage && images.length ? (
        <div className={`grid gap-1 bg-[#111111] ${images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {images.map((image) => {
            const src = getImagePreviewUrl(image);
            return <img key={src} className="aspect-square w-full max-h-[520px] object-contain" src={src} alt={image.name} loading="lazy"
              onMouseEnter={(event) => showImagePreview(event.currentTarget, src, image.name)} onMouseLeave={hideImagePreview} />;
          })}
        </div>
      ) : video ? (
        <CreationVideoPreview media={video} />
      ) : (
        <div className={`grid aspect-[4/3] place-items-center bg-[#151515] px-5 text-center text-[12px] leading-5 ${record.status === 'failed' ? 'text-[#e8a6a6]' : 'text-[#a5a5a5]'}`}>
          {record.status === 'failed' ? error || '生成失败，请重试。' : '本次没有可展示的生成内容。'}
        </div>
      )}

      <div className="flex min-h-12 items-center justify-between gap-3 border-t border-white/[.06] px-3 pl-4">
        <time dateTime={new Date(record.createdAt).toISOString()} className="text-[12px] tabular-nums text-[#989898]">
          {creationDateFormatter.format(record.createdAt)}
        </time>
        <details data-creation-actions className="relative z-10">
          <summary aria-label="生成记录操作" className="grid size-9 cursor-pointer list-none place-items-center rounded-[9px] text-[#a9a9b5] transition-colors hover:bg-white/[.07] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white [&::-webkit-details-marker]:hidden">
            <Ellipsis size={19} aria-hidden="true" />
          </summary>
          <div className="absolute bottom-[calc(100%+8px)] right-0 z-30 grid min-w-[148px] rounded-[10px] bg-[#262626] p-1 shadow-[0_12px_30px_rgba(0,0,0,.45)]">
            <button type="button" disabled={!hasMedia || record.status === 'generating' || downloading} onClick={(event) => {
              event.currentTarget.closest('details')?.removeAttribute('open');
              void downloadMedia();
            }} className="min-h-[38px] rounded-md px-2.5 text-left text-[12px] text-[#ededed] transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-45">
              {downloading ? '正在准备下载…' : '下载素材'}
            </button>
            <button type="button" disabled={record.status === 'generating'} onClick={(event) => {
              const menu = event.currentTarget.closest('details');
              const trigger = captureDialogTrigger(event.currentTarget, menu?.querySelector('summary') ?? event.currentTarget);
              menu?.removeAttribute('open');
              onDelete(record, trigger);
            }} className="min-h-[38px] rounded-md px-2.5 text-left text-[12px] text-[#ffacb2] transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-45">
              删除
            </button>
          </div>
        </details>
      </div>
      {downloadError ? <p role="alert" className="px-4 pb-3 text-[11px] leading-5 text-[#e8a6a6]">{downloadError}</p> : null}
      {imagePreview ? createPortal(
        <div className={styles.imagePreview} style={{
          left: imagePreview.bounds.left,
          top: imagePreview.bounds.top,
          width: imagePreview.bounds.width,
          height: imagePreview.bounds.height,
        } satisfies CSSProperties} aria-hidden="true">
          <img src={imagePreview.src} alt={imagePreview.alt} draggable={false} />
        </div>,
        document.body,
      ) : null}
    </article>
  );
}

function CreationVideoPreview({ media }: { media: WorkflowMediaAsset }) {
  const resetToPoster = (event: ReactMouseEvent<HTMLVideoElement>) => {
    event.currentTarget.pause();
    event.currentTarget.currentTime = 0;
  };

  return (
    <video
      className="aspect-video w-full bg-[#111111] object-contain"
      src={media.storageUrl ?? media.url}
      muted
      playsInline
      preload="metadata"
      aria-label={media.name}
      onMouseEnter={(event) => { void event.currentTarget.play().catch(() => {}); }}
      onMouseLeave={resetToPoster}
      onTouchStart={(event) => { event.currentTarget.pause(); }}
    />
  );
}

export function CreationStudio() {
  const { nodes, flow, activeTab, selectTab, storageError, restorePendingGenerations } = useCreationSession();
  const [records, setRecords] = useState<CreationGenerationRecord[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [revision, setRevision] = useState(0);
  const [recordsLoaded, setRecordsLoaded] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CreationGenerationRecord | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteTrigger, setDeleteTrigger] = useState<DialogTrigger | null>(null);
  const deleted = useRef(false);
  const historyHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => subscribeToCreationChanges(() => setRevision((current) => current + 1)), []);

  useEffect(() => {
    let active = true;
    void listCreationGenerations().then((result) => {
      if (!active) return;
      setRecords(result);
      setRecordsLoaded(true);
      setHistoryError('');
      restorePendingGenerations(result);
    }).catch((error: unknown) => {
      if (active) {
        setHistoryError(error instanceof Error ? error.message : '读取创作记录失败。');
        setRecordsLoaded(true);
      }
    });
    return () => { active = false; };
  }, [restorePendingGenerations, revision]);

  useEffect(() => {
    const closeMenusOnOutsideClick = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      document.querySelectorAll<HTMLDetailsElement>('details[data-creation-actions][open]').forEach((menu) => {
        if (!menu.contains(target)) menu.open = false;
      });
    };
    document.addEventListener('pointerdown', closeMenusOnOutsideClick);
    return () => document.removeEventListener('pointerdown', closeMenusOnOutsideClick);
  }, []);

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteCreationGeneration(deleteTarget.id);
      setRecords((current) => current.filter((record) => record.id !== deleteTarget.id));
      deleted.current = true;
      setDeleteTrigger(null);
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : '删除创作记录失败。');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <main className="mx-auto flex min-h-full w-full flex-col px-11 pb-12 pt-5 max-[900px]:px-6 max-[620px]:px-4">
        <header className="mb-8 flex flex-col items-center text-center sm:mb-10">
          <h1 className="text-[27px] font-semibold tracking-[-.035em] text-[#f1f1f1] sm:text-[34px]">你好，今天想要创作什么？</h1>
          <div className="mt-6 grid h-[54px] w-full max-w-[480px] grid-cols-2 rounded-full bg-[#3a3a3a] p-1" role="tablist" aria-label="创作类型">
            <button type="button" role="tab" aria-selected={activeTab === 'image'} onClick={() => selectTab('image')}
              className={`rounded-full text-[14px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none sm:text-[15px] ${activeTab === 'image' ? 'bg-[linear-gradient(180deg,#d9cdf9_0%,#e5ddff_55%,#f2edff_100%)] text-[#241e34] shadow-[0_1px_3px_rgba(0,0,0,.24)]' : 'text-[#d7d7d7] hover:text-white'}`}>
              图片生成
            </button>
            <button type="button" role="tab" aria-selected={activeTab === 'video'} onClick={() => selectTab('video')}
              className={`rounded-full text-[14px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none sm:text-[15px] ${activeTab === 'video' ? 'bg-[linear-gradient(180deg,#d9cdf9_0%,#e5ddff_55%,#f2edff_100%)] text-[#241e34] shadow-[0_1px_3px_rgba(0,0,0,.24)]' : 'text-[#d7d7d7] hover:text-white'}`}>
              视频生成
            </button>
          </div>
        </header>

        <section aria-label={`${activeTab === 'image' ? '图片' : '视频'}生成面板`} className="mx-auto w-full max-w-[1200px]">
          <CreationComposer kind={activeTab} flow={flow} node={nodes[activeTab === 'image' ? 0 : 1]} />
          {storageError || historyError ? <p role="alert" className="mt-3 rounded-xl bg-[#2a1b1b] px-4 py-3 text-[12px] leading-5 text-[#efb2b2]">{storageError || historyError}</p> : null}
        </section>

        <section className="mx-auto mt-12 w-full" aria-labelledby="creation-history-heading">
          <div className="mb-4 flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-[10px] bg-white/[.06] text-[#dedede]"><Sparkles size={15} aria-hidden="true" /></span>
            <h2 ref={historyHeading} tabIndex={-1} id="creation-history-heading" className="text-[15px] font-medium text-[#e5e5e5]">生成记录</h2>
          </div>
          {!recordsLoaded ? (
            <div className="flex min-h-32 items-center justify-center gap-2 text-[12px] text-[#888888]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />正在读取创作记录…</div>
          ) : records.length ? (
            <div className={styles.historyGrid}>
              {records.map((record) => <CreationResultCard key={record.id} record={record} onDelete={(target, trigger) => {
                setDeleteError('');
                setDeleteTarget(target);
                setDeleteTrigger(trigger);
              }} />)}
            </div>
          ) : (
            <div className="flex min-h-36 flex-col items-center justify-center rounded-[18px] bg-white/[.025] text-center">
              <span className="mb-2 grid size-9 place-items-center rounded-full bg-white/[.05] text-[#929292]">
                <Iconfont name={activeTab === 'image' ? 'icon-tuxiangshengcheng' : 'icon-shipinshengcheng'} size={17} />
              </span>
              <p className="text-[12px] text-[#979797]">生成的图片和视频会保存在这里</p>
            </div>
          )}
        </section>
      </main>
      <ElasticDialog trigger={deleteTrigger} aria-labelledby="delete-creation-title" aria-describedby="delete-creation-description"
        className="workspace-delete-dialog w-[calc(100%-48px)] max-w-md rounded-2xl border-0 bg-[#1a1a1a] p-6 text-ink shadow-[0_24px_70px_rgba(0,0,0,.56)]"
        dismissDisabled={deleting} onDismiss={() => setDeleteTrigger(null)} onAfterClose={() => {
          setDeleteTarget(null);
          if (deleted.current) {
            deleted.current = false;
            historyHeading.current?.focus({ preventScroll: true });
          }
        }}>
        <h2 id="delete-creation-title" className="text-xl font-semibold">删除这条生成记录？</h2>
        <p id="delete-creation-description" className="mt-3 break-words text-sm leading-6 text-secondary">删除后将无法从创作记录中恢复。</p>
        {deleteError ? <p role="alert" className="mt-4 text-sm text-danger">{deleteError}</p> : null}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" data-dialog-focus className="workspace-secondary" disabled={deleting} onClick={() => setDeleteTrigger(null)}>取消</button>
          <button type="button" className="workspace-primary workspace-delete-button" disabled={deleting} onClick={() => { void confirmDelete(); }}>
            {deleting ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Iconfont name="icon-shanchu" size={16} />}
            {deleting ? '正在删除…' : '确认删除'}
          </button>
        </div>
      </ElasticDialog>
    </>
  );
}
