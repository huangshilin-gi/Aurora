'use client';

import { useRef } from 'react';
import { useReactFlow } from '@xyflow/react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { WorkflowNodeIcon } from '@/components/canvas/WorkflowNodeIcon';
import { GenerationLoading } from '@/components/workspace/GenerationLoading';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import { prepareMissingImageNodes } from '@/features/image-generation/workflow';
import type { WorkflowNode } from '@/lib/workflow-types';

const navigationClass = 'nodrag nopan grid size-11 place-items-center rounded-[9px] text-secondary transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-25 disabled:hover:bg-transparent';

export function GeneratedImageGallery({ id, data }: { id: string; data: WorkflowNode['data'] }) {
  const flow = useReactFlow<WorkflowNode>();
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const images = data.generatedImages?.length ? data.generatedImages : data.media?.kind === 'image' ? [data.media] : [];
  const multiple = images.length > 1;
  const selectedIndex = Math.max(0, images.findIndex((image) => (image.storageUrl ?? image.url) === (data.media?.storageUrl ?? data.media?.url)));
  const generating = data.imageGenerationStatus === 'generating';
  const requestedCount = data.imageConfig?.count ?? 1;
  const missingCount = data.imageGenerationStatus === 'succeeded' && data.generatedImages?.length
    ? Math.max(0, requestedCount - images.length) : 0;
  const showImage = (index: number) => {
    if (generating || index < 0 || index >= images.length || index === selectedIndex) return;
    flow.updateNodeData(id, { media: images[index] });
  };

  return (
    <section aria-label="生成图片" aria-roledescription={multiple ? '轮播' : undefined}
      tabIndex={multiple ? 0 : undefined} className="outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/50"
      onKeyDown={(event) => {
        if (!multiple || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        showImage(event.key === 'Home' ? 0 : event.key === 'End' ? images.length - 1 : selectedIndex + (event.key === 'ArrowRight' ? 1 : -1));
      }}>
      <div className={`relative overflow-hidden ${multiple ? 'touch-pan-y' : ''}`}
        style={multiple || !images.length ? { aspectRatio: (data.imageConfig?.aspectRatio ?? '16:9').replace(':', ' / ') } : undefined}
        onTouchStartCapture={(event) => {
          if (!multiple || generating || event.touches.length !== 1) { touchStart.current = null; return; }
          event.stopPropagation();
          touchStart.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
        }}
        onTouchMoveCapture={(event) => { if (touchStart.current) event.stopPropagation(); }}
        onTouchCancelCapture={() => { touchStart.current = null; }}
        onTouchEndCapture={(event) => {
          const start = touchStart.current;
          touchStart.current = null;
          if (!start || !event.changedTouches[0]) return;
          event.stopPropagation();
          const dx = event.changedTouches[0].clientX - start.x;
          const dy = event.changedTouches[0].clientY - start.y;
          if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.2) showImage(selectedIndex + (dx < 0 ? 1 : -1));
        }}>
        <span className="pointer-events-none absolute right-2 top-2 z-20 rounded-[7px] border border-line-strong bg-black/70 px-2.5 py-1.5 text-[10px] font-medium text-ink">{data.imageConfig?.aspectRatio ?? '16:9'} {data.imageConfig?.size ?? '2K'}</span>
        {images.length ? (
          <div aria-hidden={generating || undefined} className={`flex w-full transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${multiple ? 'absolute inset-0' : ''}`}
            style={{ transform: `translateX(-${selectedIndex * 100}%)` }}>
            {images.map((image, index) => (
              <div key={`${image.storageUrl ?? image.url}-${index}`} className="w-full min-w-full shrink-0" role="group" aria-roledescription="幻灯片"
                aria-label={`第 ${index + 1} 张，共 ${images.length} 张`} aria-hidden={index !== selectedIndex}>
                <img className={`block w-full object-contain ${multiple ? 'h-full' : 'h-auto'}`} src={getWorkflowMediaUrl(image)} alt={image.name} draggable={false} loading={index === selectedIndex ? 'eager' : 'lazy'} />
              </div>
            ))}
          </div>
        ) : !generating ? <div className="flex h-full flex-col items-center justify-center gap-2 text-muted"><WorkflowNodeIcon kind="image" size={22} /><span className="text-[10px]">生成结果预览</span></div> : null}
        {generating ? <GenerationLoading kind="image" label={`正在生成 ${data.imageConfig?.count ?? 1} 张图片`} /> : null}
        {data.imageGenerationStatus === 'failed' ? <div role="alert" className="absolute inset-x-2 bottom-2 z-10 rounded-md bg-black/75 px-2 py-1.5 text-[10px] text-danger">生成失败：{data.imageError}</div> : null}
      </div>
      {multiple ? (
        <div className="nodrag nopan flex items-center justify-center gap-3 pt-1" role="group" aria-label="图片翻页">
          <button type="button" className={navigationClass} aria-label="上一张图片" title="上一张" disabled={generating || selectedIndex === 0} onClick={(event) => { event.stopPropagation(); showImage(selectedIndex - 1); }}><ChevronLeft size={18} aria-hidden="true" /></button>
          <span className="min-w-12 text-center text-[11px] tabular-nums text-secondary" role="status" aria-live="polite" aria-atomic="true">{selectedIndex + 1} / {images.length}</span>
          <button type="button" className={navigationClass} aria-label="下一张图片" title="下一张" disabled={generating || selectedIndex === images.length - 1} onClick={(event) => { event.stopPropagation(); showImage(selectedIndex + 1); }}><ChevronRight size={18} aria-hidden="true" /></button>
        </div>
      ) : null}
      {missingCount > 0 ? (
        <div className="flex flex-wrap items-center justify-center gap-x-2 px-3 text-[10px] text-muted">
          <span>本次返回 {images.length} / {requestedCount} 张</span>
          <button type="button" className="nodrag nopan min-h-9 px-1 text-secondary underline underline-offset-4 hover:text-ink focus-visible:rounded focus-visible:outline-2"
            onClick={(event) => { event.stopPropagation(); prepareMissingImageNodes(id, flow); }}>添加 {missingCount} 个补生成节点</button>
        </div>
      ) : null}
    </section>
  );
}
