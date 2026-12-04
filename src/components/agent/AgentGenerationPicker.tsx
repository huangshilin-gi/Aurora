'use client';

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Box, Check, LoaderCircle, WandSparkles } from 'lucide-react';
import { useElasticPopover } from '@/components/elastic-dialog-motion';
import { GenerationOptions, moveOptionFocus, type GenerationOptionGroup } from '@/components/canvas/nodes/shared/GenerationControls';
import { agentGenerationSummary, getAgentGenerationSelection, imagePlanAspectRatios, imagePlanSizes, type AgentGenerationSettings } from '@/features/agent/generation-settings';
import { getVideoModelProfile } from '@/features/video-generation/models';
import type { PublicImageProviderConfig } from '@/features/image-generation/types';
import type { PublicVideoProviderConfig } from '@/features/video-generation/types';
import styles from './AgentGenerationPicker.module.css';

type Props = {
  settings: AgentGenerationSettings;
  onChange: (settings: AgentGenerationSettings) => void;
  imageConfig: PublicImageProviderConfig | null;
  videoConfig: PublicVideoProviderConfig | null;
  loading: boolean;
  disabled: boolean;
  error: string;
  onRetry: () => void;
};

export function AgentGenerationPicker({ settings, onChange, imageConfig, videoConfig, loading, disabled, error, onRetry }: Props) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const panelPresent = useElasticPopover(open && !disabled, position !== null, panelRef, triggerRef);
  const selection = getAgentGenerationSelection(settings);
  const models = settings.kind === 'image' ? imageConfig?.models ?? [] : videoConfig?.model ? [{ value: videoConfig.model, label: videoConfig.model }] : [];
  const automaticModelValue = '__agent_automatic_model__';
  const activeModelValue = settings.kind === 'image' && settings.image.modelMode === 'auto' ? automaticModelValue : selection.model;
  const label = activeModelValue === automaticModelValue ? '智能模型' : models.find((model) => model.value === selection.model)?.label || '选择模型';
  const profile = getVideoModelProfile(settings.video.model);
  const changeImage = (patch: Partial<AgentGenerationSettings['image']>) => onChange({ ...settings, image: { ...settings.image, ...patch } });
  const changeVideo = (patch: Partial<AgentGenerationSettings['video']>) => onChange({ ...settings, video: { ...settings.video, ...patch } });
  const options = (values: string[]) => values.map((value) => ({ label: value, value }));
  const groups: GenerationOptionGroup[] = settings.kind === 'image' ? [
    { label: '比例', kind: 'ratio', value: settings.image.aspectRatioMode === 'auto' ? 'auto' : settings.image.aspectRatio,
      options: [{ label: '智能', value: 'auto' }, ...options(imagePlanAspectRatios)],
      onChange: (value) => value === 'auto' ? changeImage({ aspectRatioMode: 'auto' })
        : changeImage({ aspectRatioMode: 'manual', aspectRatio: value as AgentGenerationSettings['image']['aspectRatio'] }) },
    { label: '清晰度', value: settings.image.sizeMode === 'auto' ? 'auto' : settings.image.size,
      options: [{ label: '智能', value: 'auto' }, ...options(imagePlanSizes)],
      onChange: (value) => value === 'auto' ? changeImage({ sizeMode: 'auto' })
        : changeImage({ sizeMode: 'manual', size: value as AgentGenerationSettings['image']['size'] }) },
  ] : [
    { label: '比例', kind: 'ratio', value: settings.video.aspectRatio, options: options(profile.aspectRatios), onChange: (value) => changeVideo({ aspectRatio: value as AgentGenerationSettings['video']['aspectRatio'] }) },
    { label: '清晰度', value: settings.video.resolution, options: options(profile.resolutions), onChange: (value) => changeVideo({ resolution: value as AgentGenerationSettings['video']['resolution'] }) },
  ];

  useLayoutEffect(() => {
    if (!open || disabled) return;
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!panel || !trigger) return;
    const update = () => {
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(620, window.innerWidth - 24);
      const maxHeight = Math.max(120, window.innerHeight - 24);
      const height = Math.min(panel.scrollHeight, maxHeight);
      setPosition({ left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
        top: Math.max(12, Math.min(rect.top - height - 10, window.innerHeight - height - 12)), width, maxHeight });
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target) && !trigger.contains(event.target)) setOpen(false);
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
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(focusFrame);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open, disabled]);

  const tabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const kind = event.key === 'Home' ? 'video' : event.key === 'End' ? 'image' : settings.kind === 'image' ? 'video' : 'image';
    onChange({ ...settings, kind });
    panelRef.current?.querySelector<HTMLButtonElement>(`[data-kind="${kind}"]`)?.focus();
  };

  return <>
    <button ref={triggerRef} type="button" className={styles.trigger} disabled={disabled} aria-label={`选择生成模型与规格，当前${settings.kind === 'image' ? '图片' : '视频'}：${label}，${agentGenerationSummary(selection)}`}
      title="选择生成模型与规格" aria-haspopup="dialog" aria-expanded={open && !disabled} aria-controls={open && !disabled ? panelId : undefined}
      onClick={() => { if (!open && !panelPresent) setPosition(null); setOpen((value) => !value); }}>
      <span className={styles.triggerIcon}>
        {loading ? <LoaderCircle size={17} className="animate-spin" aria-hidden="true" /> : <WandSparkles size={17} aria-hidden="true" />}
      </span>
    </button>
    {panelPresent ? createPortal(<div ref={panelRef} id={panelId} role="dialog" aria-label="生成模型与规格" data-agent-generation-picker inert={!open || disabled} className={`nodrag nopan nowheel ${styles.panel}`}
      style={position ?? { visibility: 'hidden', left: 0, top: 0, width: Math.min(620, window.innerWidth - 24) }} onKeyDown={(event) => event.stopPropagation()}>
      <div role="tablist" aria-label="生成类型" className={styles.tabs}>
        {(['video', 'image'] as const).map((kind) => <button key={kind} id={`${panelId}-${kind}-tab`} type="button" role="tab" data-kind={kind}
          aria-selected={settings.kind === kind} aria-controls={`${panelId}-content`} tabIndex={settings.kind === kind ? 0 : -1}
          onKeyDown={tabKeyDown} onClick={() => onChange({ ...settings, kind })}>{kind === 'video' ? '视频' : '图片'}</button>)}
      </div>
      <div role="tabpanel" id={`${panelId}-content`} aria-labelledby={`${panelId}-${settings.kind}-tab`} className={styles.body}>
        <div className={styles.models} role="radiogroup" aria-label={`${settings.kind === 'image' ? '图片' : '视频'}模型`} onKeyDown={moveOptionFocus}>
          {loading ? <p className={styles.notice} role="status">正在读取模型…</p> : models.length ? <>
            {settings.kind === 'image' ? <button type="button" role="radio" aria-checked={activeModelValue === automaticModelValue}
              tabIndex={activeModelValue === automaticModelValue ? 0 : -1} className={styles.model}
              onClick={() => changeImage({ modelMode: 'auto' })}>
              <WandSparkles size={18} aria-hidden="true" /><span>智能模型</span>{activeModelValue === automaticModelValue ? <Check size={17} aria-hidden="true" /> : null}
            </button> : null}
            {models.map((model) => <button key={model.value} type="button" role="radio" aria-checked={activeModelValue === model.value}
              tabIndex={activeModelValue === model.value ? 0 : -1}
              className={styles.model} onClick={() => settings.kind === 'image'
                ? changeImage({ model: model.value, modelMode: 'manual' }) : changeVideo({ model: model.value })}>
              <Box size={18} aria-hidden="true" /><span>{model.label}</span>{activeModelValue === model.value ? <Check size={17} aria-hidden="true" /> : null}
            </button>)}
          </> : <p className={styles.notice}>暂无可用模型</p>}
        </div>
        <div className={styles.parameters}>
          {!loading && models.length ? <GenerationOptions compact largeText groups={groups} /> : null}
          {error ? <div className={styles.notice} role="status">{error}<button type="button" className={styles.retry} onClick={onRetry}>重新读取</button></div> : null}
        </div>
      </div>
    </div>, document.body) : null}
  </>;
}
