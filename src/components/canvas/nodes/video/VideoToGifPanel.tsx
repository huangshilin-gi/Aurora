'use client';

import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { NodeToolbar, Position } from '@xyflow/react';
import { saveImageDownload } from '@/features/image-generation/download';
import { encodeVideoToGif } from '@/features/video-to-gif/encode';
import {
  estimateGifSize,
  getGifDimensions,
  gifFrameRates,
  gifResolutions,
  maxGifDurationSeconds,
  maxGifEstimatedBytes,
  type GifFrameRate,
  type GifResolution,
} from '@/features/video-to-gif/settings';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';

const selectGroupClass = 'relative flex shrink-0 items-center after:mx-1.5 after:h-3.5 after:w-px after:bg-white/[.10]';
const selectTriggerClass = 'flex h-9 min-w-[88px] items-center justify-between gap-2 rounded-[9px] px-2.5 text-sm font-medium text-ink transition-colors hover:bg-white/[.07] focus-visible:bg-white/[.1] focus-visible:outline-none disabled:cursor-default disabled:opacity-50';
const selectPopoverClass = 'absolute left-0 z-[80] max-h-[min(45vh,220px)] min-w-[152px] overflow-y-auto rounded-[12px] border border-white/[.12] bg-[#242424] p-1 shadow-[0_14px_40px_rgba(0,0,0,.45)]';
const selectOptionClass = 'flex min-h-11 w-full items-center justify-between gap-4 rounded-[9px] px-3 text-left text-sm text-ink transition-colors hover:bg-[#303030] focus-visible:bg-[#383838] focus-visible:outline-none';

function GifSelect<T extends string | number>({ label, value, options, onChange, disabled }: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  disabled: boolean;
}) {
  const selectId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [open, setOpen] = useState(false);
  const [opensAbove, setOpensAbove] = useState(false);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const bounds = triggerRef.current?.getBoundingClientRect();
      if (!bounds) return;
      const menuHeight = Math.min(options.length * 44 + 8, window.innerHeight * 0.45);
      setOpensAbove(bounds.bottom + menuHeight > window.innerHeight - 12
        && bounds.top > menuHeight + 12);
    };
    updatePosition();
    optionRefs.current[selectedIndex]?.focus({ preventScroll: true });
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [open, options.length, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick, true);
    return () => document.removeEventListener('pointerdown', closeOnOutsideClick, true);
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const handleOptionKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = optionRefs.current.indexOf(event.currentTarget);
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? options.length - 1
        : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    optionRefs.current[nextIndex]?.focus();
  };

  const selectedLabel = options.find((option) => option.value === value)?.label ?? '';

  return <div ref={rootRef} className="relative shrink-0" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
  }}>
    <button ref={triggerRef} type="button" disabled={disabled} aria-label={label} aria-haspopup="listbox"
      aria-expanded={open} aria-controls={open ? selectId : undefined} className={selectTriggerClass}
      onClick={() => setOpen((current) => !current)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        setOpen(true);
      }}>
      <span>{selectedLabel}</span>
      <ChevronDown size={14} className={open ? 'rotate-180' : ''} aria-hidden="true" />
    </button>
    {open ? <div id={selectId} role="listbox" aria-label={label}
      className={selectPopoverClass + ' ' + (opensAbove ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]')}>
      {options.map((option, index) => {
        const selected = option.value === value;
        return <button key={option.value} ref={(element) => { optionRefs.current[index] = element; }} type="button"
          role="option" aria-selected={selected} tabIndex={selected ? 0 : -1}
          className={selectOptionClass + (selected ? ' bg-[#383838]' : '')}
          onClick={() => { onChange(option.value); close(); }}
          onKeyDown={handleOptionKeyDown}>
          <span>{option.label}</span>
          {selected ? <Check size={16} aria-hidden="true" /> : null}
        </button>;
      })}
    </div> : null}
  </div>;
}

function formatMegabytes(bytes: number) {
  return (bytes / 1_000_000).toFixed(1);
}

function getGifFileName(fileName: string) {
  const baseName = fileName.replace(/\.[^.]+$/u, '').trim() || '视频';
  return `${baseName}.gif`;
}

export function VideoToGifPanel({ media, nodeRef, onDismiss }: {
  media: WorkflowMediaAsset;
  nodeRef: RefObject<HTMLElement | null>;
  onDismiss: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const operationRef = useRef<AbortController | null>(null);
  const [duration, setDuration] = useState(media.durationSeconds ?? 0);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [frameRate, setFrameRate] = useState<GifFrameRate>(15);
  const [resolution, setResolution] = useState<GifResolution>('original');
  const [converting, setConverting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [mediaError, setMediaError] = useState('');
  const [error, setError] = useState('');
  const [gifBlob, setGifBlob] = useState<Blob | null>(null);

  const sourceUrl = getWorkflowMediaUrl(media);
  const videoSource = sourceUrl.startsWith('https://t12.tos-cn-beijing.volces.com/llm-video/')
    ? `/api/motion-capture/source?url=${encodeURIComponent(sourceUrl)}`
    : sourceUrl;
  const outputDimensions = dimensions ? getGifDimensions(dimensions.width, dimensions.height, resolution) : null;
  const estimate = outputDimensions && duration > 0
    ? estimateGifSize(outputDimensions.width, outputDimensions.height, duration, frameRate)
    : null;
  const tooLong = duration > maxGifDurationSeconds;
  const tooLarge = Boolean(estimate && estimate.maximumBytes > maxGifEstimatedBytes);
  const canConvert = Boolean(estimate && !mediaError && !tooLong && !tooLarge && !converting);

  const clearOutput = () => {
    setGifBlob(null);
    setError('');
    if (videoRef.current && videoRef.current.readyState >= HTMLMediaElement.HAVE_METADATA) {
      videoRef.current.pause();
      videoRef.current.currentTime = 0;
    }
  };

  useEffect(() => () => operationRef.current?.abort(), []);

  useEffect(() => {
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !panelRef.current?.contains(event.target) && !nodeRef.current?.contains(event.target)) {
        onDismiss();
      }
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onDismiss();
    };
    document.addEventListener('pointerdown', closeOnOutsideClick, true);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick, true);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [nodeRef, onDismiss]);

  const onVideoMetadata = (video: HTMLVideoElement) => {
    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      setMediaError('无法读取视频时长，请检查素材后重试。');
      return;
    }
    setDuration(video.duration);
    if (video.videoWidth && video.videoHeight) setDimensions({ width: video.videoWidth, height: video.videoHeight });
  };

  const convert = async () => {
    const video = videoRef.current;
    if (!video || !canConvert || operationRef.current) return;
    const controller = new AbortController();
    operationRef.current = controller;
    setConverting(true);
    setProgress(0);
    setError('');
    video.pause();
    try {
      const blob = await encodeVideoToGif(video, { frameRate, resolution }, controller.signal, setProgress);
      controller.signal.throwIfAborted();
      setGifBlob(blob);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'GIF 转换失败，请重试。');
    } finally {
      if (operationRef.current === controller) operationRef.current = null;
      setConverting(false);
    }
  };

  const download = () => {
    if (!gifBlob) return;
    saveImageDownload({ blob: gifBlob, fileName: getGifFileName(media.name) });
  };

  const updateFrameRate = (value: GifFrameRate) => {
    clearOutput();
    setFrameRate(value);
  };

  const updateResolution = (value: GifResolution) => {
    clearOutput();
    setResolution(value);
  };

  const statusText = converting ? `正在生成 ${Math.round(progress * 100)}%`
    : mediaError || error || (tooLong ? `最长支持 ${maxGifDurationSeconds} 秒` : tooLarge ? '请降低分辨率或帧率'
      : gifBlob ? `已生成 · ${formatMegabytes(gifBlob.size)} MB`
        : estimate ? `预计 ${formatMegabytes(estimate.minimumBytes)}–${formatMegabytes(estimate.maximumBytes)} MB` : '正在读取视频');

  return <NodeToolbar isVisible position={Position.Bottom} offset={14} align="center"
    className="nodrag nopan !z-50 max-w-[calc(100vw-24px)]">
    <div ref={panelRef} data-node-config-panel role="group" aria-label={`视频转 GIF：${media.name}`}
      className="nodrag nopan relative flex w-max max-w-[calc(100vw-24px)] flex-wrap items-center justify-between gap-y-1 rounded-[14px] border border-white/[.08] bg-surface p-1 text-ink"
      onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      <video ref={videoRef} crossOrigin="anonymous" src={videoSource} playsInline preload="auto" aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 size-px opacity-0"
        onLoadedMetadata={(event) => onVideoMetadata(event.currentTarget)}
        onError={() => setMediaError('无法读取视频画面，请检查素材链接或重新上传视频。')} />
      <div className={selectGroupClass}>
        <GifSelect label="GIF 帧率" value={frameRate} disabled={converting}
          options={gifFrameRates.map((value) => ({ value, label: value + ' FPS' }))} onChange={updateFrameRate} />
      </div>
      <div className={selectGroupClass}>
        <GifSelect label="GIF 尺寸" value={resolution} disabled={converting}
          options={gifResolutions.map((value) => ({ value, label: value === 'original' ? '原尺寸' : value }))}
          onChange={updateResolution} />
      </div>
      <span role={converting ? 'progressbar' : 'status'} aria-label={converting ? 'GIF 转换进度' : undefined}
        aria-valuenow={converting ? Math.round(progress * 100) : undefined}
        className="max-w-[220px] px-2.5 py-1 text-sm tabular-nums text-secondary">
        {statusText}
      </span>
      <button type="button" disabled={!converting && !gifBlob && !canConvert}
        onClick={converting ? () => operationRef.current?.abort() : gifBlob ? download : () => { void convert(); }}
        className="inline-flex h-9 min-w-16 shrink-0 items-center justify-center rounded-[9px] bg-white px-3 text-sm font-semibold text-black transition-colors hover:bg-[#e4e4e4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40">
        {gifBlob ? '下载 GIF' : converting ? '取消' : '确认'}
      </button>
    </div>
  </NodeToolbar>;
}
