'use client';

import { CircleAlert, ImageIcon, Link2, LoaderCircle, Music2, Plus, Video, X } from 'lucide-react';
import { useRef } from 'react';
import type { NodeReferenceAsset } from '@/lib/workflow-types';
import type { PromptReferenceCandidate } from './PromptReferenceEditor';

type ReferenceMediaPickerProps = {
  candidates: PromptReferenceCandidate[];
  uploads: NodeReferenceAsset[];
  accept: string;
  label: string;
  disabled: boolean;
  isUploading: boolean;
  error: string;
  onUpload: (files: File[]) => void;
  onRemove: (id: string) => void;
};

export function ReferenceMediaPicker({ candidates, uploads, accept, label, disabled, isUploading, error, onUpload, onRemove }: ReferenceMediaPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadedById = new Map(uploads.map((asset) => [asset.id, asset]));
  const failed = uploads.find((asset) => asset.media.uploadStatus === 'failed');

  return (
    <div className="mb-2">
      <input ref={inputRef} type="file" multiple accept={accept} className="hidden" aria-label={label} disabled={disabled || isUploading}
        onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; onUpload(files); }} />
      <div className="flex items-start gap-2.5 overflow-x-auto overscroll-contain pb-1 pt-1 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]" aria-label="参考素材">
        {candidates.map((candidate) => {
          const upload = uploadedById.get(candidate.nodeId);
          const status = upload?.media.uploadStatus;
          const Icon = candidate.mediaKind === 'audio' ? Music2 : candidate.mediaKind === 'video' ? Video : ImageIcon;
          return (
            <div key={candidate.nodeId} className="group relative w-16 shrink-0" title={`${candidate.referenceName ? `@${candidate.referenceName}` : candidate.fileName} · ${upload ? '直接上传' : '连线素材'}`}>
              <div className={`relative grid size-16 place-items-center overflow-hidden rounded-xl border bg-white/[.035] ${status === 'failed' ? 'border-danger/60 text-danger' : 'border-white/[.12] text-secondary'}`}>
                {status === 'uploading' ? <LoaderCircle size={20} className="animate-spin" aria-label="正在上传" />
                  : status === 'failed' ? <CircleAlert size={20} aria-label="上传失败" />
                    : candidate.mediaKind === 'image' && candidate.url ? <img src={candidate.url} alt={candidate.fileName} className="size-full object-cover" />
                      : candidate.mediaKind === 'video' && candidate.url ? <video src={candidate.url} preload="metadata" muted playsInline tabIndex={-1} className="pointer-events-none size-full object-cover" />
                        : <Icon size={23} aria-hidden="true" />}
                {!upload ? <span className="absolute bottom-1 right-1 rounded bg-black/70 p-0.5 text-white" aria-label="连线素材"><Link2 size={10} aria-hidden="true" /></span> : null}
              </div>
              <span className="sr-only">
                {status === 'uploading' ? '上传中…' : status === 'failed' ? '上传失败' : candidate.referenceName ? `@${candidate.referenceName}` : '未设置引用名'}
              </span>
              {upload ? <button type="button" disabled={disabled} onClick={() => onRemove(upload.id)} aria-label={`移除参考素材 ${upload.referenceName}`} title="移除参考素材"
                className="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full border border-line-strong bg-panel text-ink opacity-0 transition-opacity hover:bg-surface focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white group-hover:opacity-100 disabled:opacity-30 [@media(hover:none)]:opacity-100"><X size={12} aria-hidden="true" /></button> : null}
            </div>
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
