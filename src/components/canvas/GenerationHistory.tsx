'use client';

import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Clock3, Crosshair, Image as ImageIcon, Play, Plus, X } from 'lucide-react';
import { useElasticPopover } from '@/components/elastic-dialog-motion';
import { findHistoryNode, historyMedia } from '@/features/generation-history/history';
import type { GenerationHistoryEntry } from '@/features/generation-history/types';
import type { WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import styles from './GenerationHistory.module.css';

type Props = {
  entries: GenerationHistoryEntry[];
  nodes: WorkflowNode[];
  onLocate: (entry: GenerationHistoryEntry, index: number) => void;
  onRestore: (entry: GenerationHistoryEntry, index: number) => void;
};

const tabs = [{ value: 'all', label: '全部' }, { value: 'image', label: '图片' }, { value: 'video', label: '视频' }] as const;
const modelName = (model: string) => model === 'gpt-image-2' ? 'GPT Image 2' : model;
const dateLabel = (entry: GenerationHistoryEntry) => entry.createdAt
  ? new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' }).format(entry.createdAt) : '此前生成';
const durationLabel = (seconds?: number) => seconds && Number.isFinite(seconds)
  ? `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : '';

function HistoryThumbnail({ media, duration }: { media: WorkflowMediaAsset; duration?: number }) {
  const [loadedDuration, setLoadedDuration] = useState<number>();
  return media.kind === 'image' ? <img src={getWorkflowMediaUrl(media)} alt="" loading="lazy" draggable={false} /> : <>
    <video src={media.storageUrl || media.url} muted playsInline preload="metadata" onLoadedMetadata={(event) => {
      if (Number.isFinite(event.currentTarget.duration) && event.currentTarget.duration > 0) setLoadedDuration(event.currentTarget.duration);
    }} />
    <Play className={styles.play} size={19} fill="currentColor" aria-hidden="true" />
    <span className={styles.duration}>{durationLabel(loadedDuration || media.durationSeconds || duration)}</span>
  </>;
}

export function GenerationHistory({ entries, nodes, onLocate, onRestore }: Props) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'image' | 'video'>('all');
  const [active, setActive] = useState<{ id: string; index: number } | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number; previewLeft?: number; previewWidth?: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const panelId = useId();
  const panelPresent = useElasticPopover(open, position !== null, panelRef, triggerRef);
  const visible = useMemo(() => entries.filter((entry) => filter === 'all' || entry.kind === filter)
    .toSorted((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)), [entries, filter]);
  const current = active ? entries.find((entry) => entry.id === active.id) : undefined;
  const currentMedia = current ? historyMedia(current.node)[active?.index ?? 0] : undefined;
  const currentNode = current ? findHistoryNode(current, nodes) : undefined;

  useLayoutEffect(() => {
    if (active && position && !position.previewWidth) {
      const preview = previewRef.current;
      const scroller = panelRef.current?.querySelector('[role="tabpanel"]');
      preview?.scrollIntoView({ block: scroller && preview.offsetHeight > scroller.clientHeight ? 'start' : 'nearest' });
    }
  }, [active, position]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const update = () => {
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(360, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
      const top = Math.max(12, Math.min(rect.bottom + 10, window.innerHeight - 180));
      const maxHeight = window.innerHeight - top - 12;
      const leftSpace = left - 24;
      const rightSpace = window.innerWidth - left - width - 24;
      const previewWidth = leftSpace >= 280 ? Math.min(440, leftSpace) : rightSpace >= 280 ? Math.min(440, rightSpace) : undefined;
      const previewLeft = previewWidth ? leftSpace >= 280 ? left - previewWidth - 12 : left + width + 12 : undefined;
      setPosition({ left, top, width, maxHeight, previewLeft, previewWidth });
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target) && !trigger.contains(event.target)) setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target instanceof Element && event.target.closest('dialog[open]'))) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.focus();
    };
    update();
    const focusFrame = requestAnimationFrame(() => panel.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true }));
    window.addEventListener('resize', update);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      cancelAnimationFrame(focusFrame);
      window.removeEventListener('resize', update);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  const changeFilter = (value: typeof filter) => { setFilter(value); setActive(null); };
  const tabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
    changeFilter(tabs[next].value);
    panelRef.current?.querySelector<HTMLButtonElement>(`[data-history-tab="${tabs[next].value}"]`)?.focus();
  };

  const preview = current && currentMedia ? <section ref={previewRef} className={`${styles.preview} ${position?.previewWidth ? styles.sidePreview : styles.inlinePreview}`} aria-label="生成结果预览"
    style={position?.previewWidth ? { left: position.previewLeft, top: position.top, width: position.previewWidth, maxHeight: position.maxHeight } : undefined}>
    <div className={styles.previewBar}>
      <span>{currentNode ? '已在画布中' : '已从画布中移除'}</span>
      <button type="button" className={styles.action} onClick={() => {
        if (currentNode) onLocate(current, active?.index ?? 0); else onRestore(current, active?.index ?? 0);
        setOpen(false); triggerRef.current?.focus();
      }}>
        {currentNode ? <Crosshair size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}{currentNode ? '定位节点' : '重新添加'}
      </button>
      <button type="button" className={styles.close} onClick={() => setActive(null)} aria-label="关闭结果预览"><X size={15} aria-hidden="true" /></button>
    </div>
    {currentMedia.kind === 'image' ? <img src={getWorkflowMediaUrl(currentMedia)} alt={currentMedia.name} draggable={false} className={styles.previewMedia} />
      : <video key={currentMedia.storageUrl || currentMedia.url} src={currentMedia.storageUrl || currentMedia.url} controls playsInline preload="metadata" className={styles.previewMedia} aria-label="历史生成视频" />}
  </section> : null;

  return <>
    <button ref={triggerRef} type="button" className={styles.trigger} title="生成历史" aria-label="生成历史" aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? panelId : undefined}
      onClick={() => {
        if (!open) {
          if (!panelPresent) setPosition(null);
          setActive(null);
        }
        setOpen(!open);
      }}><Clock3 size={17} aria-hidden="true" /></button>
    {panelPresent ? createPortal(<div ref={rootRef} inert={!open} className="nodrag nopan nowheel" onKeyDown={(event) => event.stopPropagation()}>
      <div ref={panelRef} id={panelId} data-generation-history role="dialog" aria-label="生成历史" className={styles.panel}
        style={position ? { left: position.left, top: position.top, width: position.width, maxHeight: position.maxHeight } : { visibility: 'hidden' }}>
        <div className={styles.heading}><h2>生成历史</h2><button type="button" className={styles.close} aria-label="关闭生成历史" onClick={() => { setOpen(false); triggerRef.current?.focus(); }}><X size={16} aria-hidden="true" /></button></div>
        <div className={styles.tabs} role="tablist" aria-label="历史类型">
          {tabs.map((tab, index) => <button key={tab.value} id={`${panelId}-${tab.value}`} data-history-tab={tab.value} type="button" role="tab" aria-selected={filter === tab.value}
            aria-controls={`${panelId}-results`} tabIndex={filter === tab.value ? 0 : -1} onClick={() => changeFilter(tab.value)} onKeyDown={(event) => tabKeyDown(event, index)}>{tab.label}</button>)}
        </div>
        <div className={styles.scroll} role="tabpanel" id={`${panelId}-results`} aria-labelledby={`${panelId}-${filter}`}>
          {visible.length ? <div className={styles.list}>{visible.map((entry) => {
            const located = findHistoryNode(entry, nodes);
            return <article key={entry.id} className={styles.entry}>
              <div className={styles.entryHeading}><span title={modelName(entry.model)}>{modelName(entry.model)}</span><time dateTime={entry.createdAt ? new Date(entry.createdAt).toISOString() : undefined}>{dateLabel(entry)}</time></div>
              <div className={styles.thumbnails}>{historyMedia(entry.node).map((media, index) => <button type="button" key={`${entry.id}-${index}`} className={styles.thumbnail}
                aria-label={`预览${entry.kind === 'image' ? '图片' : '视频'}：${entry.node.data.title}${historyMedia(entry.node).length > 1 ? `，第${index + 1}张` : ''}`}
                aria-pressed={active?.id === entry.id && active.index === index} onPointerEnter={(event) => { if (position?.previewWidth && event.pointerType !== 'touch') setActive({ id: entry.id, index }); }}
                onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setActive({ id: entry.id, index }); }} onClick={() => setActive({ id: entry.id, index })}>
                <HistoryThumbnail media={media} duration={entry.node.data.videoConfig?.duration} />
                <span className={styles.thumbnailAction} aria-hidden="true">{located ? <Crosshair size={22} /> : <Plus size={22} />}</span>
              </button>)}</div>
              {!position?.previewWidth && active?.id === entry.id ? preview : null}
            </article>;
          })}</div> : <div className={styles.empty}><ImageIcon size={24} strokeWidth={1.5} aria-hidden="true" /><p>{filter === 'all' ? '还没有生成记录' : filter === 'image' ? '还没有生成图片' : '还没有生成视频'}</p><span>生成的结果会保存在这里</span></div>}
        </div>
      </div>
      {position?.previewWidth ? preview : null}
    </div>, document.body) : null}
  </>;
}
