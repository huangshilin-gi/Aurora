'use client';

import { Check, ChevronDown, LoaderCircle } from 'lucide-react';
import { useStoreApi } from '@xyflow/react';
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useElasticPopover } from '@/components/elastic-dialog-motion';
import styles from './GenerationControls.module.css';

type Option = { label: string; value: string };
type ChoiceGroup = {
  label: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  kind?: 'ratio' | 'segments';
};
type SliderGroup = {
  kind: 'slider';
  label: string;
  value: string;
  min: number;
  max: number;
  onChange: (value: string) => void;
};
export type GenerationOptionGroup = ChoiceGroup | SliderGroup;

type GenerationControlsProps = {
  model: { value: string; options: Option[]; onChange: (value: string) => void; description?: string };
  groups: GenerationOptionGroup[];
  summary: string[];
  disabled: boolean;
  loading?: boolean;
};

function RatioPreview({ value }: { value: string }) {
  const [width, height] = value.split(':').map(Number);
  const scale = 19 / Math.max(width, height);
  return <span className={styles.ratioPreview} aria-hidden="true"><span style={{ width: width * scale, height: height * scale }} /></span>;
}

function DurationSlider({ group }: { group: SliderGroup }) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = Number(group.value);
  const span = group.max - group.min;
  const progress = span > 0 ? (value - group.min) / span * 100 : 0;
  const tickStep = span > 20 ? 10 : 5;
  const ticks = [group.min, ...Array.from({ length: Math.ceil(group.max / tickStep) }, (_, index) => (index + 1) * tickStep)
    .filter((tick) => tick > group.min && tick < group.max), ...(span > 0 ? [group.max] : [])];

  const commitDraft = () => {
    const parsed = draft?.trim() ? Number(draft) : value;
    const next = Number.isFinite(parsed) ? Math.min(group.max, Math.max(group.min, Math.round(parsed))) : value;
    if (next !== value) group.onChange(String(next));
    setDraft(null);
  };

  return (
    <div className={styles.durationControl}>
      <div className={styles.durationScale}>
        <input type="range" className={styles.durationRange} min={group.min} max={group.max} step={1} value={value}
          disabled={span === 0} aria-label={group.label} aria-valuetext={`${value} 秒`}
          style={{ '--duration-progress': `${progress}%` } as CSSProperties}
          onChange={(event) => group.onChange(event.currentTarget.value)} />
        <div className={styles.durationTicks} aria-hidden="true">
          {ticks.map((tick, index) => <span key={tick} style={{ left: `${span > 0 ? (tick - group.min) / span * 100 : 0}%`, transform: index === 0 ? 'none' : index === ticks.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)' }}>{tick}</span>)}
        </div>
      </div>
      <label className={styles.durationValue}>
        <input type="number" aria-label={`${group.label}（秒）`} min={group.min} max={group.max} step={1} inputMode="numeric"
          value={draft ?? group.value} onFocus={() => setDraft(group.value)} onBlur={commitDraft}
          onChange={(event) => {
            const text = event.currentTarget.value;
            setDraft(text);
            const next = Number(text);
            if (text.trim() && Number.isInteger(next) && next >= group.min && next <= group.max) group.onChange(String(next));
          }}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />
        <span aria-hidden="true">s</span>
      </label>
    </div>
  );
}

export function moveOptionFocus(event: KeyboardEvent<HTMLElement>) {
  event.stopPropagation();
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const group = (event.target as HTMLElement).closest('[role="radiogroup"], [role="listbox"]');
  if (!group) return;
  const options = Array.from(group.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  const index = options.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + direction + options.length) % options.length;
  options[next]?.focus();
  if (group.getAttribute('role') === 'radiogroup') options[next]?.click();
}

/** Shared parameter choices for node toolbars and the Agent model picker. */
export function GenerationOptions({ groups, compact = false, largeText = false }: { groups: GenerationOptionGroup[]; compact?: boolean; largeText?: boolean }) {
  return <div className={[compact ? styles.compactOptions : '', largeText ? styles.largeText : ''].filter(Boolean).join(' ') || undefined} onKeyDown={moveOptionFocus}>{groups.map((group) => <div key={group.label} className={styles.group}>
            <p className={styles.groupLabel}>{group.label}</p>
            {group.kind === 'slider' ? <DurationSlider group={group} /> : <div role="radiogroup" aria-label={group.label} className={`${styles.options} ${group.kind === 'ratio' ? styles.ratioOptions : ''}`}
              style={{
                '--option-count': Math.ceil(group.options.length / Math.ceil(group.options.length / 10)),
                '--mobile-option-count': Math.ceil(group.options.length / Math.ceil(group.options.length / 5)),
              } as CSSProperties}>
              {group.options.map((option, index) => <button key={option.value} type="button" role="radio" aria-checked={group.value === option.value}
                tabIndex={group.value === option.value || (!group.options.some((item) => item.value === group.value) && index === 0) ? 0 : -1}
                className={styles.option} onClick={() => group.onChange(option.value)}>
                {group.kind === 'ratio' && option.value.includes(':') ? <RatioPreview value={option.value} /> : null}<span>{option.label}</span>
              </button>)}
            </div>}
          </div>)}</div>;
}

/** One compact footer with an upward parameter panel, shared by image and video nodes. */
export function GenerationControls({ model, groups, summary, disabled, loading = false }: GenerationControlsProps) {
  const flowStore = useStoreApi();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<'model' | 'settings' | null>(null);
  const [lastMenu, setLastMenu] = useState<'model' | 'settings'>('settings');
  const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const selectedModel = model.options.find((option) => option.value === model.value)?.label || model.value || '未配置模型';
  const shownMenu = open ?? lastMenu;
  const popoverPresent = useElasticPopover(Boolean(open) && !disabled, position !== null, popoverRef, shownMenu === 'model' ? modelRef : settingsRef);

  useLayoutEffect(() => {
    if (!open || disabled) return;
    const trigger = open === 'model' ? modelRef.current : settingsRef.current;
    const popover = popoverRef.current;
    if (!trigger || !popover) return;

    const updatePosition = () => {
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(open === 'settings' ? 560 : 280, window.innerWidth - 24);
      const maxHeight = window.innerHeight - 24;
      const height = Math.min(popover.scrollHeight, maxHeight);
      const above = rect.top - height - 10;
      const top = above >= 12 ? above : Math.max(12, Math.min(rect.bottom + 10, window.innerHeight - height - 12));
      setPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)), top, width, maxHeight });
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target) && !popover.contains(event.target)) setOpen(null);
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target instanceof Element && event.target.closest('dialog[open]'))) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(null);
      trigger.focus();
    };
    updatePosition();
    popover.querySelector<HTMLButtonElement>('[aria-checked="true"], [aria-selected="true"], button')?.focus({ preventScroll: true });
    const observer = new ResizeObserver(updatePosition);
    observer.observe(popover);
    const unsubscribeViewport = flowStore.subscribe((state, previous) => {
      if (state.transform !== previous.transform) updatePosition();
    });
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      observer.disconnect();
      unsubscribeViewport();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, disabled, flowStore]);

  const toggle = (menu: 'model' | 'settings') => {
    if (open === menu) {
      setOpen(null);
      return;
    }
    if (!popoverPresent) setPosition(null);
    setLastMenu(menu);
    setOpen(menu);
  };
  const openFromKeyboard = (event: KeyboardEvent<HTMLButtonElement>, menu: 'model' | 'settings') => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (open === menu) {
      popoverRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"], [aria-selected="true"], button')?.focus();
      return;
    }
    toggle(menu);
  };

  return (
    <div ref={rootRef} className={styles.controls} onKeyDown={(event) => event.stopPropagation()}>
      <button ref={modelRef} type="button" className={styles.trigger} disabled={disabled || loading} aria-label="选择生成模型"
        aria-expanded={open === 'model'} aria-haspopup="listbox" aria-controls={open === 'model' ? menuId : undefined}
        title={model.description} onClick={() => toggle('model')} onKeyDown={(event) => openFromKeyboard(event, 'model')}>
        <span className={styles.modelName}>{selectedModel}</span>
        {loading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <ChevronDown size={14} className={open === 'model' ? styles.expandedChevron : ''} aria-hidden="true" />}
      </button>
      <button ref={settingsRef} type="button" className={styles.trigger} data-open={open === 'settings' || undefined} disabled={disabled}
        aria-label={`生成参数：${summary.join('，')}`} aria-expanded={open === 'settings'} aria-haspopup="dialog"
        aria-controls={open === 'settings' ? menuId : undefined} onClick={() => toggle('settings')} onKeyDown={(event) => openFromKeyboard(event, 'settings')}>
        <span className={styles.summary}>{summary.map((value, index) => <span key={index}>{index > 0 ? <span className={styles.separator} aria-hidden="true">·</span> : null}{value}</span>)}</span>
        <ChevronDown size={14} className={open === 'settings' ? styles.expandedChevron : ''} aria-hidden="true" />
      </button>
      {popoverPresent ? createPortal(
        <div ref={popoverRef} id={menuId} data-generation-popover inert={!open || disabled} className={`nodrag nopan nowheel ${styles.popover} ${shownMenu === 'model' ? styles.modelPopover : ''}`}
          role={shownMenu === 'settings' ? 'dialog' : 'listbox'} aria-label={shownMenu === 'settings' ? '生成参数' : '生成模型'}
          style={position ?? { visibility: 'hidden', left: 0, top: 0, width: Math.min(shownMenu === 'settings' ? 560 : 280, window.innerWidth - 24) }}
          onKeyDown={moveOptionFocus}>
          {shownMenu === 'model' ? <>
            {model.description ? <p className={styles.groupLabel}>{model.description}</p> : null}
            {model.options.map((option) => <button key={option.value} type="button" role="option" aria-selected={option.value === model.value}
              tabIndex={option.value === model.value ? 0 : -1}
              className={styles.modelOption} onClick={() => { model.onChange(option.value); setOpen(null); modelRef.current?.focus(); }}>
              <span>{option.label}</span>{option.value === model.value ? <Check size={16} aria-hidden="true" /> : null}
            </button>)}
          </> : <GenerationOptions groups={groups} />}
        </div>, document.body,
      ) : null}
    </div>
  );
}
