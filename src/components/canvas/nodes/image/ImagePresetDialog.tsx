'use client';

import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { imagePresets, type ImagePresetId } from '@/features/image-generation/presets';
import styles from './ImagePresetDialog.module.css';

type Props = {
  selectedId?: ImagePresetId;
  disabled: boolean;
  onConfirm: (id: ImagePresetId | undefined) => void;
  onClose: () => void;
};

export function ImagePresetDialog({ selectedId, disabled, onConfirm, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(selectedId);
  const [closing, setClosing] = useState(false);
  const closeStarted = useRef(false);
  const titleId = useId();
  const groupName = useId();
  const canConfirm = !disabled && imagePresets.some((preset) => preset.id === draft);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    (dialog.querySelector<HTMLInputElement>('input:checked') ?? dialog.querySelector<HTMLInputElement>('input[type="radio"]'))?.focus({ preventScroll: true });
    return () => {
      if (dialog.open) dialog.close();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!closing) return;
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 160;
    const timeout = window.setTimeout(() => {
      dialogRef.current?.close();
      onClose();
    }, duration);
    return () => window.clearTimeout(timeout);
  }, [closing, onClose]);

  const close = () => {
    if (closeStarted.current) return;
    closeStarted.current = true;
    setClosing(true);
  };

  return createPortal(
    <dialog ref={dialogRef} className={`nodrag nopan nowheel ${styles.dialog}`} data-closing={closing}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); close(); }}
      onKeyDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
      }}>
      <div className={styles.content} inert={closing}>
        <header className={styles.header}>
          <h2 id={titleId}>预设</h2>
          <button type="button" className={styles.close} aria-label="关闭预设" onClick={close}><X size={22} strokeWidth={1.8} aria-hidden="true" /></button>
        </header>
        <div className={styles.scroll}>
          <fieldset className={styles.grid} aria-label="预设">
            {imagePresets.map((preset) => {
              const checked = draft === preset.id;
              return <label key={preset.id} className={styles.card} data-selected={checked}>
                <input type="radio" name={groupName} value={preset.id} checked={checked} onChange={() => setDraft(preset.id)}
                  className={styles.srOnly} aria-label={preset.label} disabled={disabled} />
                <span className={styles.preview} aria-hidden="true">
                  {'previewImage' in preset ? <img className={styles.previewImage} src={preset.previewImage} alt="" draggable={false} /> : null}
                </span>
                <span className={styles.name}>{preset.label}</span>
              </label>;
            })}
          </fieldset>
        </div>
        <footer className={styles.footer}>
          <button type="button" className={styles.cancel} onClick={close}>取消</button>
          <button type="button" className={styles.confirm} disabled={!canConfirm} onClick={() => {
            if (!canConfirm || closeStarted.current) return;
            onConfirm(draft);
            close();
          }}>确认</button>
        </footer>
      </div>
    </dialog>, document.body,
  );
}
