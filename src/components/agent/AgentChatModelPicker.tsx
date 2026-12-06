'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { moveOptionFocus } from '@/components/canvas/nodes/shared/GenerationControls';
import type { AgentChatModelId, AgentChatModelOption } from '@/lib/agent-models';
import styles from './AgentPanel.module.css';

export function AgentChatModelPicker({ selected, models, disabled, onChange }: {
  selected: AgentChatModelOption;
  models: AgentChatModelOption[];
  disabled: boolean;
  onChange: (id: AgentChatModelId) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  useLayoutEffect(() => {
    if (disabled) {
      setOpen(false);
      return;
    }
    if (!open) return;
    list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });

    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    return () => document.removeEventListener('pointerdown', dismissOutside, true);
  }, [open, disabled]);

  const closeAndFocus = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  return <div ref={root} className={styles.chatModelPicker}
    onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDownCapture={(event) => {
      if (!open || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus();
    }}>
    <button ref={trigger} type="button" className={styles.chatModelTrigger} disabled={disabled}
      aria-label={`对话模型：${selected.label}`} title={selected.label}
      aria-haspopup="listbox" aria-expanded={open && !disabled} aria-controls={open && !disabled ? listId : undefined}
      onClick={() => setOpen((value) => !value)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        event.stopPropagation();
        if (open) list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
        else setOpen(true);
      }}>
      <span>{selected.label}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </button>
    {open && !disabled ? <div ref={list} id={listId} role="listbox" aria-label="对话模型"
      className={`canvas-hover-scrollbar nodrag nopan nowheel ${styles.chatModelMenu}`} onKeyDown={moveOptionFocus}>
      {models.map(({ id, label }) => <button key={id} type="button" role="option" aria-selected={id === selected.id}
        tabIndex={-1} className={styles.chatModelOption} onClick={() => {
          onChange(id);
          closeAndFocus();
        }}>
        <span>{label}</span>
        {id === selected.id ? <Check size={16} aria-hidden="true" /> : null}
      </button>)}
    </div> : null}
  </div>;
}
