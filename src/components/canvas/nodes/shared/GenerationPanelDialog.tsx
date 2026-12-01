'use client';

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { DialogTrigger } from '@/components/ElasticDialog';

const focusableSelector = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [href], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

export function GenerationPanelDialog({ trigger, title, onClose, children }: {
  trigger: DialogTrigger | null;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  const lastTriggerRef = useRef<{ element: HTMLElement; key: string | undefined } | null>(null);

  useLayoutEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useLayoutEffect(() => {
    if (trigger) {
      lastTriggerRef.current = {
        element: trigger.returnFocus,
        key: trigger.returnFocus.dataset.generationPanelTrigger,
      };
      requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLButtonElement>('[data-generation-panel-collapse]')?.focus({ preventScroll: true }));
      return;
    }

    const lastTrigger = lastTriggerRef.current;
    if (!lastTrigger) return;
    const triggerElement = lastTrigger.element.isConnected ? lastTrigger.element
      : Array.from(document.querySelectorAll<HTMLElement>('[data-generation-panel-trigger]'))
        .find((element) => element.dataset.generationPanelTrigger === lastTrigger.key);
    triggerElement?.focus({ preventScroll: true });
    lastTriggerRef.current = null;
  }, [trigger]);

  useEffect(() => {
    if (!trigger) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (document.querySelector('[data-prompt-reference-menu], [data-generation-popover]:not([inert]), dialog[open]')) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab' || document.querySelector('dialog[open]')) return;
      const portalPopovers = Array.from(document.querySelectorAll<HTMLElement>(
        '[data-generation-popover]:not([inert]), [data-prompt-reference-menu]',
      ));
      const containers = [dialogRef.current, ...portalPopovers].filter((container): container is HTMLElement => Boolean(container));
      const focusable = containers.flatMap((container) => Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)))
        .filter((element, index, elements) => elements.indexOf(element) === index
          && !element.closest('[inert]') && element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const isInside = focusable.includes(active as HTMLElement);
      if (event.shiftKey && (active === first || !isInside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !isInside)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [trigger]);

  if (!trigger) return null;

  return createPortal(
    <div className="nodrag nopan nowheel fixed inset-0 z-[90] grid place-items-center bg-black/70 p-4 backdrop-blur-[3px] max-[600px]:p-3"
      onPointerDown={(event) => { if (event.target === event.currentTarget) onCloseRef.current(); }}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        className="flex h-[min(64dvh,608px)] w-[920px] max-h-[calc(100dvh-48px)] max-w-[calc(100vw-48px)] min-h-0 flex-col overflow-hidden rounded-[24px] border border-white/[.1] bg-[#1b1b1b] text-ink shadow-[0_24px_80px_rgba(0,0,0,.55)] max-[600px]:rounded-[18px]"
        onKeyDown={(event) => event.stopPropagation()}>
        <div data-generation-expanded-content className="h-full min-h-0 flex-1 px-5 py-5 max-[600px]:px-3 max-[600px]:py-3">
          {children}
        </div>
      </section>
    </div>,
    document.body,
  );
}
