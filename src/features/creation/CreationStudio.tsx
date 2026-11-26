'use client';

import { Film, Image as ImageIcon, LoaderCircle, Sparkles } from 'lucide-react';
import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  listCreationGenerations,
  subscribeToCreationChanges,
  type CreationGenerationRecord,
} from './creation-records';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';
import { CreationComposer } from './CreationComposer';
import { useCreationSession } from './CreationSession';

const creationDateFormatter = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function CreationResultCard({ record }: { record: CreationGenerationRecord }) {
  const node = record.node;
  const images = node.data.generatedImages?.length
    ? node.data.generatedImages
    : node.data.media?.kind === 'image' ? [node.data.media] : [];
  const video = node.data.media?.kind === 'video' ? node.data.media : undefined;
  const isImage = record.kind === 'image';
  const error = isImage ? node.data.imageError : node.data.videoError;
  const prompt = isImage ? node.data.imageConfig?.prompt : node.data.body;
  const title = isImage ? '图片生成' : '视频生成';

  return (
    <article className="overflow-hidden rounded-[18px] bg-[#1b1b1b] shadow-[0_10px_36px_rgba(0,0,0,.22)]">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-white/[.06] text-[#e8e8e8]">
            {isImage ? <ImageIcon size={16} aria-hidden="true" /> : <Film size={16} aria-hidden="true" />}
          </span>
          <div className="min-w-0">
            <h3 className="text-[13px] font-medium text-[#eeeeee]">{title}</h3>
            <p className="mt-0.5 text-[11px] text-[#858585]">{creationDateFormatter.format(record.createdAt)}</p>
          </div>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-[#a5a5a5]" role="status">
          {record.status === 'generating' ? <LoaderCircle size={13} className="animate-spin" aria-hidden="true" /> : null}
          {record.status === 'generating' ? '生成中' : record.status === 'failed' ? '生成失败' : '已完成'}
        </span>
      </div>

      {record.status === 'generating' ? (
        <div className="grid aspect-[4/3] place-items-center bg-[#151515] text-[12px] text-[#929292]">
          <div className="flex items-center gap-2"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />正在生成{isImage ? '图片' : '视频'}…</div>
        </div>
      ) : isImage && images.length ? (
        <div className={`grid gap-1 bg-[#111111] ${images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {images.map((image) => <img key={image.storageUrl ?? image.url} className="aspect-square w-full max-h-[520px] object-contain" src={image.storageUrl ?? image.url} alt={image.name} loading="lazy" />)}
        </div>
      ) : video ? (
        <CreationVideoPreview media={video} />
      ) : (
        <div className="grid aspect-[4/3] place-items-center bg-[#151515] px-5 text-center text-[12px] leading-5 text-[#a5a5a5]">
          本次没有可展示的生成内容。
        </div>
      )}

      {prompt ? <p className="line-clamp-3 px-4 py-3 text-[12px] leading-5 text-[#b9b9b9]" title={prompt}>{prompt}</p> : null}
      {record.status === 'failed' && error ? <p className="px-4 pb-3 text-[11px] leading-5 text-[#e8a6a6]">{error}</p> : null}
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

  return (
    <>
      <main className="mx-auto flex min-h-full w-full max-w-[1420px] flex-col px-5 pb-12 pt-5 sm:px-8 lg:px-12">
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

        <section className="mx-auto mt-12 w-full max-w-[1200px]" aria-labelledby="creation-history-heading">
          <div className="mb-4 flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-[10px] bg-white/[.06] text-[#dedede]"><Sparkles size={15} aria-hidden="true" /></span>
            <h2 id="creation-history-heading" className="text-[15px] font-medium text-[#e5e5e5]">生成记录</h2>
          </div>
          {!recordsLoaded ? (
            <div className="flex min-h-32 items-center justify-center gap-2 text-[12px] text-[#888888]"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />正在读取创作记录…</div>
          ) : records.length ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {records.map((record) => <CreationResultCard key={record.id} record={record} />)}
            </div>
          ) : (
            <div className="flex min-h-36 flex-col items-center justify-center rounded-[18px] bg-white/[.025] text-center">
              <span className="mb-2 grid size-9 place-items-center rounded-full bg-white/[.05] text-[#929292]">
                {activeTab === 'image' ? <ImageIcon size={17} aria-hidden="true" /> : <Film size={17} aria-hidden="true" />}
              </span>
              <p className="text-[12px] text-[#979797]">生成的图片和视频会保存在这里</p>
            </div>
          )}
        </section>
      </main>

    </>
  );
}
