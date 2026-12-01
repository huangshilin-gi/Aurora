import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export function animateDialog(panel: HTMLElement, open: boolean, current: Animation | null) {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const style = current ? getComputedStyle(panel) : null;
  const opacity = style?.opacity ?? (open ? 0 : 1);
  const transform = style?.transform ?? (open ? 'scale(.16)' : 'none');
  current?.cancel();

  return panel.animate([
    { opacity, transform: reducedMotion ? 'none' : transform },
    { opacity: open ? 1 : 0, transform: reducedMotion || open ? 'none' : 'scale(.16)' },
  ], {
    duration: reducedMotion ? 100 : open ? 460 : 220,
    easing: open && !reducedMotion ? 'cubic-bezier(.22, 1.25, .36, 1)' : 'ease',
    fill: 'both',
  });
}

export function useElasticPopover(
  open: boolean,
  positioned: boolean,
  panelRef: RefObject<HTMLElement | null>,
  triggerRef: RefObject<HTMLElement | null>,
) {
  const [present, setPresent] = useState(false);
  const animation = useRef<Animation | null>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || (open && !positioned) || wasOpen.current === open) return;

    const trigger = triggerRef.current?.getBoundingClientRect();
    if (trigger && !animation.current) {
      const bounds = panel.getBoundingClientRect();
      panel.style.transformOrigin = `${trigger.left + trigger.width / 2 - bounds.left}px ${trigger.top + trigger.height / 2 - bounds.top}px`;
    }
    if (open) {
      panel.style.removeProperty('visibility');
      setPresent(true);
    }
    wasOpen.current = open;
    const next = animateDialog(panel, open, animation.current);
    animation.current = next;
    void next.finished.then(() => {
      if (animation.current !== next) return;
      animation.current = null;
      if (!open) {
        panel.style.visibility = 'hidden';
        setPresent(false);
      }
      next.cancel();
    }, () => {});
  }, [open, panelRef, positioned, triggerRef]);

  useLayoutEffect(() => () => {
    animation.current?.cancel();
    animation.current = null;
    wasOpen.current = false;
  }, []);

  return open || present;
}
