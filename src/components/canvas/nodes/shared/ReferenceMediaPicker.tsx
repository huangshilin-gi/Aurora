'use client';

import { CircleAlert, ImageIcon, Link2, LoaderCircle, Music2, Plus, Type, Video, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { WorkflowNodeIcon } from '@/components/canvas/WorkflowNodeIcon';
import { getImagePreviewUrl } from '@/lib/media-url';
import type { NodeReferenceAsset } from '@/lib/workflow-types';
import { UploadStatusOverlay } from './UploadStatusOverlay';
import type { PromptReferenceCandidate, PromptTextNodeReference } from './PromptReferenceEditor';

function ReferenceTooltip({ label, children }: { label: string; children: ReactNode }) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; above: boolean } | null>(null);

  const show = (event?: ReactPointerEvent<HTMLDivElement>) => {
    if (event?.pointerType === 'touch') return;
    const trigger = triggerRef.current;
    if (!trigger) return;

    const bounds = trigger.getBoundingClientRect();
    const maxWidth = Math.min(360, window.innerWidth - 24);
    const estimatedWidth = Math.min(maxWidth, Math.max(96, label.length * 13 + 24));
    const estimatedHeight = Math.ceil((label.length * 12) / estimatedWidth) * 16 + 12;
    const left = Math.min(window.innerWidth - estimatedWidth / 2 - 12,
      Math.max(estimatedWidth / 2 + 12, bounds.left + bounds.width / 2));
    const above = bounds.top >= estimatedHeight + 7 || bounds.bottom + estimatedHeight + 7 > window.innerHeight;
    const top = above ? bounds.top - 7 : bounds.bottom + 7;
    setPosition((current) => current?.left === left && current.top === top && current.above === above
      ? current : { left, top, above });
  };

  return (
    <>
      <div ref={triggerRef} className="w-16 shrink-0" aria-describedby={position ? tooltipId : undefined}
        onPointerEnter={show} onPointerMove={show} onPointerLeave={() => setPosition(null)}
        onFocusCapture={() => show()} onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPosition(null);
        }} onScrollCapture={() => setPosition(null)}>
        {children}
      </div>
      {position ? createPortal(
        <div id={tooltipId} role="tooltip" className={`pointer-events-none fixed z-[130] max-w-[min(360px,calc(100vw-24px))] -translate-x-1/2 rounded-md border border-white/20 bg-panel px-2.5 py-1.5 text-[12px] leading-4 text-ink shadow-lg ${position.above ? '-translate-y-full' : ''}`}
          style={{ left: position.left, top: position.top }}>
          {label}
        </div>, document.body,
      ) : null}
    </>
  );
}

type ReferenceMediaPickerProps = {
  candidates: PromptReferenceCandidate[];
  textNodes?: PromptTextNodeReference[];
  uploads: NodeReferenceAsset[];
  accept: string;
  label: string;
  disabled: boolean;
  isUploading: boolean;
  error: string;
  onUpload: (files: File[]) => void;
  onRemove: (id: string) => void;
};

export function ReferenceMediaPicker({ candidates, textNodes = [], uploads, accept, label, disabled, isUploading, error, onUpload, onRemove }: ReferenceMediaPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadedById = new Map(uploads.map((asset) => [asset.id, asset]));
  const failed = uploads.find((asset) => asset.media.uploadStatus === 'failed');

  return (
    <div className="mb-2">
      <input ref={inputRef} type="file" multiple accept={accept} className="hidden" aria-label={label} disabled={disabled || isUploading}
        onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; onUpload(files); }} />
      <div className="flex items-start gap-2.5 overflow-x-auto overscroll-contain pb-1 pt-1 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]" aria-label="参考素材">
        {textNodes.map((node) => (
          <ReferenceTooltip key={`text-${node.nodeId}`} label={node.title}>
            <div role="img" className="relative" aria-label={`连线文本 ${node.title}`}>
              <div className="relative grid size-16 place-items-center overflow-hidden rounded-xl border border-white/[.12] bg-white/[.035] text-secondary">
                <Type size={23} aria-hidden="true" />
                <span className="absolute bottom-1 right-1 rounded bg-black/70 p-0.5 text-white" aria-hidden="true"><Link2 size={10} /></span>
              </div>
              <span className="sr-only">{node.title}</span>
            </div>
          </ReferenceTooltip>
        ))}
        {candidates.map((candidate) => {
          const upload = uploadedById.get(candidate.nodeId);
          const status = upload?.media.uploadStatus;
          const storyboardPreview = candidate.storyboardGridPreview;
          const Icon = candidate.mediaKind === 'audio' ? Music2 : candidate.mediaKind === 'video' ? Video : ImageIcon;
          const tooltipLabel = storyboardPreview
            ? `${storyboardPreview.title} · ${storyboardPreview.rows}×${storyboardPreview.columns} · ${storyboardPreview.frameCount} 格分镜`
            : `${candidate.fileName}${candidate.referenceName ? ` · @${candidate.referenceName}` : ''} · ${upload ? '直接上传' : '连线素材'}`;
          return (
            <ReferenceTooltip key={candidate.nodeId} label={tooltipLabel}>
              <div className="group relative">
                <div className={`relative grid size-16 place-items-center overflow-hidden rounded-xl border bg-white/[.035] ${status === 'failed' ? 'border-danger/60 text-danger' : 'border-white/[.12] text-secondary'}`}>
                  {storyboardPreview ? (
                    candidate.url ? <img src={getImagePreviewUrl(candidate)} alt="" className="size-full object-cover" />
                      : <WorkflowNodeIcon kind="storyboard" size={24} />
                  ) : candidate.mediaKind === 'image' && candidate.url ? <img src={getImagePreviewUrl(candidate)} alt={candidate.fileName} className="size-full object-cover" />
                    : candidate.mediaKind === 'video' && candidate.posterUrl ? <img src={getImagePreviewUrl(candidate.posterUrl)} alt={candidate.fileName} className="size-full object-cover" />
                      : candidate.mediaKind === 'video' && status && candidate.url.startsWith('blob:') ? (
                        <video src={candidate.url} className="size-full object-cover" muted autoPlay loop playsInline preload="metadata" aria-hidden="true" />
                      ) : <Icon size={23} aria-hidden="true" />}
                  {status ? <UploadStatusOverlay status={status} /> : null}
                  {storyboardPreview ? (
                    <>
                      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                        {Array.from({ length: Math.max(0, storyboardPreview.columns - 1) }, (_, index) => (
                          <span key={`column-${index}`} className="absolute inset-y-0 border-l border-dashed border-white/90 drop-shadow-[0_0_2px_rgba(0,0,0,.9)]"
                            style={{ left: `${((index + 1) / storyboardPreview.columns) * 100}%` }} />
                        ))}
                        {Array.from({ length: Math.max(0, storyboardPreview.rows - 1) }, (_, index) => (
                          <span key={`row-${index}`} className="absolute inset-x-0 border-t border-dashed border-white/90 drop-shadow-[0_0_2px_rgba(0,0,0,.9)]"
                            style={{ top: `${((index + 1) / storyboardPreview.rows) * 100}%` }} />
                        ))}
                      </div>
                      <span className="absolute right-1 top-1 rounded bg-black/75 px-1 py-0.5 text-[8px] font-semibold tabular-nums text-white">
                        {storyboardPreview.rows}×{storyboardPreview.columns} · {storyboardPreview.frameCount}
                      </span>
                    </>
                  ) : null}
                  {!upload ? <span className="absolute bottom-1 right-1 rounded bg-black/70 p-0.5 text-white" aria-label="连线素材"><Link2 size={10} aria-hidden="true" /></span> : null}
                </div>
                <span className="sr-only">
                  {storyboardPreview ? `${storyboardPreview.title}，${storyboardPreview.rows} 行 ${storyboardPreview.columns} 列，共 ${storyboardPreview.frameCount} 张分镜`
                    : status === 'uploading' ? '上传中…' : status === 'failed' ? '上传失败' : candidate.referenceName ? `@${candidate.referenceName}` : '未设置引用名'}
                </span>
                {upload ? <button type="button" disabled={disabled} onClick={() => onRemove(upload.id)} aria-label={`移除参考素材 ${upload.referenceName}`} title="移除参考素材"
                  className="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full border border-line-strong bg-panel text-ink opacity-0 transition-opacity hover:bg-surface focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white group-hover:opacity-100 disabled:opacity-30 [@media(hover:none)]:opacity-100"><X size={12} aria-hidden="true" /></button> : null}
              </div>
            </ReferenceTooltip>
          );
        })}
        <button type="button" onClick={() => inputRef.current?.click()} aria-label={label} title={label} disabled={disabled || isUploading}
          className="grid size-16 shrink-0 place-items-center rounded-xl border border-white/[.12] bg-white/[.035] text-secondary transition-colors hover:border-white/30 hover:bg-white/[.08] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50">
          {isUploading ? <LoaderCircle size={24} className="animate-spin" aria-hidden="true" /> : <Plus size={26} strokeWidth={1.5} aria-hidden="true" />}
        </button>
      </div>
      {error || failed ? <p role="alert" className="mt-1 text-[11px] leading-5 text-danger">{error || failed?.media.uploadError || '参考素材上传失败，请移除后重新上传。'}</p> : null}
    </div>
  );
}
