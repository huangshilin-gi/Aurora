import { ChevronDown, Image, LayoutTemplate, SwatchBook } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import type { ImagePresetId } from '@/features/image-generation/presets';
import { ImagePresetDialog } from './ImagePresetDialog';
import styles from './ImageToolbox.module.css';

const tools = [
  { name: '配色', icon: SwatchBook },
  { name: '风格', icon: Image },
];

type Props = {
  id: string;
  open: boolean;
  selectedPresetId?: ImagePresetId;
  disabled: boolean;
  onClose: () => void;
  onSelectPreset: (id: ImagePresetId | undefined) => void;
};

export function ImageToolbox({ id, open, selectedPresetId, disabled, onClose, onSelectPreset }: Props) {
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const presetButtonRef = useRef<HTMLButtonElement>(null);
  const closePresetDialog = useCallback(() => {
    setPresetDialogOpen(false);
    presetButtonRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      <div id={id} className={styles.disclosure} data-open={open} aria-hidden={!open} inert={!open}>
        <div className={styles.clip}>
          <section className={styles.bar} aria-label="图像工具箱">
            <ul className={styles.tools}>
              <li className={styles.toolItem}>
                <button ref={presetButtonRef} type="button" className={`${styles.tool} ${styles.presetTrigger}`} aria-haspopup="dialog"
                  aria-label="预设" disabled={disabled}
                  onClick={() => setPresetDialogOpen(true)}>
                  <LayoutTemplate size={24} strokeWidth={1.6} aria-hidden="true" />
                  <span>预设</span>
                </button>
              </li>
              {tools.map(({ name, icon: Icon }) => (
                <li key={name} className={styles.tool}>
                  <Icon size={24} strokeWidth={1.6} aria-hidden="true" />
                  <span>{name}</span>
                </li>
              ))}
            </ul>
            <span className={styles.separator} aria-hidden="true" />
            <button type="button" className={styles.close} onClick={onClose} aria-label="收起工具箱" title="收起工具箱">
              <ChevronDown size={19} strokeWidth={1.7} aria-hidden="true" />
            </button>
          </section>
        </div>
      </div>
      {presetDialogOpen ? <ImagePresetDialog selectedId={selectedPresetId} disabled={disabled} onConfirm={onSelectPreset} onClose={closePresetDialog} /> : null}
    </>
  );
}
