'use client';

import { X } from 'lucide-react';
import { useId, useLayoutEffect, useState } from 'react';
import { ElasticDialog, type DialogTrigger } from '@/components/ElasticDialog';
import { imagePresets, type ImagePresetId } from '@/features/image-generation/presets';
import { getImagePreviewUrl } from '@/lib/media-url';
import styles from './ImagePresetDialog.module.css';

type Props = {
  trigger: DialogTrigger | null;
  selectedId?: ImagePresetId;
  disabled: boolean;
  onConfirm: (id: ImagePresetId | undefined) => void;
  onClose: () => void;
};

export function ImagePresetDialog({ trigger, selectedId, disabled, onConfirm, onClose }: Props) {
  const [draft, setDraft] = useState(selectedId);
  const titleId = useId();
  const groupName = useId();
  const canConfirm = !disabled && imagePresets.some((preset) => preset.id === draft);

  useLayoutEffect(() => { if (trigger) setDraft(selectedId); }, [trigger, selectedId]);

  return (
    <ElasticDialog trigger={trigger} onDismiss={onClose} className={`nodrag nopan nowheel ${styles.dialog}`}
      aria-labelledby={titleId} backdrop="preset" initialFocus="[data-preset-focus]">
      <div className={styles.content}>
        <header className={styles.header}>
          <h2 id={titleId}>预设</h2>
          <button type="button" className={styles.close} aria-label="关闭预设" onClick={onClose}><X size={22} strokeWidth={1.8} aria-hidden="true" /></button>
        </header>
        <div className={styles.scroll}>
          <fieldset className={styles.grid} aria-label="预设">
            {imagePresets.map((preset, index) => {
              const checked = draft === preset.id;
              return <label key={preset.id} className={styles.card} data-selected={checked}>
                <input type="radio" name={groupName} value={preset.id} checked={checked} onChange={() => setDraft(preset.id)}
                  className={styles.srOnly} aria-label={preset.label} disabled={disabled}
                  data-preset-focus={preset.id === selectedId || (!selectedId && index === 0) ? '' : undefined} />
                <span className={styles.preview} aria-hidden="true">
                  {'previewImage' in preset ? <img className={styles.previewImage} src={getImagePreviewUrl(preset.previewImage)} alt="" draggable={false} /> : null}
                </span>
                <span className={styles.name}>{preset.label}</span>
              </label>;
            })}
          </fieldset>
        </div>
        <footer className={styles.footer}>
          <button type="button" className={styles.cancel} onClick={onClose}>取消</button>
          <button type="button" className={styles.confirm} disabled={!canConfirm} onClick={() => {
            if (!canConfirm) return;
            onConfirm(draft);
            onClose();
          }}>确认</button>
        </footer>
      </div>
    </ElasticDialog>
  );
}
