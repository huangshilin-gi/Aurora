'use client';

import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import { createPortal } from 'react-dom';
import { animateDialog } from './elastic-dialog-motion';
import styles from './ElasticDialog.module.css';

export type DialogTrigger = { x: number; y: number; returnFocus: HTMLElement };

export function captureDialogTrigger(button: HTMLElement, returnFocus = button): DialogTrigger {
  const bounds = button.getBoundingClientRect();
  return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2, returnFocus };
}

type Props = Omit<ComponentPropsWithoutRef<'dialog'>, 'open' | 'onClose' | 'onCancel' | 'onClick' | 'onKeyDown' | 'onPointerDown'> & {
  trigger: DialogTrigger | null;
  onDismiss: () => void;
  onAfterClose?: () => void;
  dismissDisabled?: boolean;
  initialFocus?: string;
  backdrop?: 'preset' | 'recharge' | 'image' | 'panorama';
};

export function ElasticDialog({
  trigger, onDismiss, onAfterClose, dismissDisabled, initialFocus, backdrop, className, children, ...props
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const animation = useRef<Animation | null>(null);
  const lastTrigger = useRef<DialogTrigger | null>(null);
  const afterClose = useRef(onAfterClose);
  const [present, setPresent] = useState(false);
  const visible = trigger !== null || present;

  useLayoutEffect(() => { afterClose.current = onAfterClose; }, [onAfterClose]);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || (!trigger && !dialog.open)) return;
    if (trigger) {
      lastTrigger.current = trigger;
      dialog.style.setProperty('--dialog-x', `${trigger.x}px`);
      dialog.style.setProperty('--dialog-y', `${trigger.y}px`);
      if (!dialog.open) {
        dialog.showModal();
        dialog.querySelector<HTMLElement>(initialFocus ?? '[data-dialog-focus]')?.focus({ preventScroll: true });
        setPresent(true);
      }
    }

    const next = animateDialog(dialog, Boolean(trigger), animation.current);
    animation.current = next;
    void next.finished.then(() => {
      if (animation.current !== next) return;
      animation.current = null;
      if (!trigger) {
        dialog.close();
        const returnFocus = lastTrigger.current?.returnFocus;
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        lastTrigger.current = null;
        setPresent(false);
        afterClose.current?.();
      }
      next.cancel();
    }, () => {});
  }, [initialFocus, trigger]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      animation.current?.cancel();
      animation.current = null;
      dialog?.close();
    };
  }, [visible]);

  if (!visible) return null;

  const dismiss = () => {
    if (trigger && !dismissDisabled) onDismiss();
  };

  return createPortal(
    <dialog {...props} ref={dialogRef} className={`${styles.dialog} ${className ?? ''}`}
      data-backdrop={backdrop}
      data-closing={trigger ? undefined : ''}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); dismiss(); }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (!trigger) event.preventDefault();
      }}
      onClickCapture={(event) => {
        if (trigger) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
      }}>
      {children}
    </dialog>,
    document.body,
  );
}
