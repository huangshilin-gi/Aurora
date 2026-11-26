'use client';

import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { useReactFlow, type XYPosition } from '@xyflow/react';
import type { WorkflowNode } from '@/lib/workflow-types';
import { canvasGrid } from './canvas-grid';

type RippleOrigin = { position: XYPosition } | { nodeId: string };
type Ripple = { origin: RippleOrigin; queuedAt: number; startedAt: number | null };

export type CanvasRippleHandle = {
  emit: (origin: RippleOrigin) => void;
};

const travelDuration = 1100;
const fadeDuration = 460;
const duration = travelDuration + fadeDuration;
const colorSteps = Array.from({ length: 48 }, (_, index) => {
  const progress = index / 47;
  const start = progress < 0.4 ? [170, 246, 227] : [33, 188, 177];
  const end = progress < 0.4 ? [33, 188, 177] : [24, 91, 147];
  const mix = progress < 0.4 ? progress / 0.4 : (progress - 0.4) / 0.6;
  return `rgb(${start.map((value, channel) => Math.round(value + (end[channel] - value) * mix)).join(', ')})`;
});

type ActiveRipple = { x: number; y: number; elapsed: number; radius: number };

export function CanvasRippleLayer({ ref }: { ref: Ref<CanvasRippleHandle> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const emitRef = useRef<CanvasRippleHandle['emit'] | null>(null);
  const flow = useReactFlow<WorkflowNode>();

  useImperativeHandle(ref, () => ({ emit: (origin) => emitRef.current?.(origin) }), []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let frame = 0;
    let ripples: Ripple[] = [];

    const resize = () => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    };

    const draw = (now: number) => {
      frame = 0;
      context.clearRect(0, 0, width, height);
      const reducedMotion = motionPreference.matches;
      const lifetime = reducedMotion ? 180 : duration;
      const viewport = flow.getViewport();
      const maxRadius = Math.min(width, height) * 0.5;
      const active: ActiveRipple[] = [];

      ripples = ripples.filter((ripple) => {
        let position: XYPosition;
        let stationaryRadius = canvasGrid.gap * 3;
        if ('nodeId' in ripple.origin) {
          const node = flow.getInternalNode(ripple.origin.nodeId);
          if (!node) return false;
          if (!node.measured.width || !node.measured.height) return now - ripple.queuedAt < 1000;
          position = {
            x: node.internals.positionAbsolute.x + node.measured.width / 2,
            y: node.internals.positionAbsolute.y + node.measured.height / 2,
          };
          stationaryRadius = Math.hypot(node.measured.width, node.measured.height) * viewport.zoom / 2 + canvasGrid.gap;
        } else {
          position = ripple.origin.position;
        }

        ripple.startedAt ??= now;
        const elapsed = now - ripple.startedAt;
        if (elapsed >= lifetime) return false;
        const x = position.x * viewport.zoom + viewport.x;
        const y = position.y * viewport.zoom + viewport.y;
        active.push({ x, y, elapsed, radius: reducedMotion ? Math.min(stationaryRadius, maxRadius) : maxRadius });
        return true;
      });

      // Match React Flow's SVG pattern: its half-gap offset and dot radius both scale.
      const gap = canvasGrid.gap * viewport.zoom;
      const dotRadius = canvasGrid.size * viewport.zoom / 2;
      const firstX = ((viewport.x - gap / 2 + dotRadius) % gap + gap) % gap;
      const firstY = ((viewport.y - gap / 2 + dotRadius) % gap + gap) % gap;
      for (let y = firstY; y < height + dotRadius; y += gap) {
        for (let x = firstX; x < width + dotRadius; x += gap) {
          let strength = 0;
          let colorProgress = 0;
          for (const ripple of active) {
            const distance = Math.max(Math.abs(x - ripple.x), Math.abs(y - ripple.y));
            const progress = reducedMotion ? ripple.elapsed / lifetime : Math.min(ripple.elapsed / travelDuration, 1);
            const easedProgress = reducedMotion ? 1 : progress * progress * (3 - 2 * progress);
            const radius = ripple.radius * easedProgress;
            const edgeSoftness = Math.min(64 * viewport.zoom, ripple.radius * 0.18);
            const edge = Math.max(0, Math.min(1, (radius + edgeSoftness - distance) / Math.max(1, edgeSoftness * 2)));
            const easedEdge = edge * edge * (3 - 2 * edge);
            const entry = reducedMotion ? 1 : Math.min(ripple.elapsed / 160, 1);
            const fadeProgress = reducedMotion ? progress : Math.min(1, Math.max(0, (ripple.elapsed - travelDuration) / fadeDuration));
            const exit = 1 - fadeProgress * fadeProgress * (3 - 2 * fadeProgress);
            const intensity = easedEdge * entry * exit * 0.72;
            if (intensity <= 0) continue;
            if (intensity > strength) {
              strength = intensity;
              colorProgress = easedProgress;
            }
          }
          if (strength < 0.01) continue;
          context.globalAlpha = strength;
          context.fillStyle = colorSteps[Math.min(colorSteps.length - 1, Math.floor(colorProgress * colorSteps.length))];
          context.beginPath();
          context.arc(x, y, dotRadius * (1 + strength * 0.65), 0, Math.PI * 2);
          context.fill();
        }
      }
      context.globalAlpha = 1;
      if (ripples.length) frame = window.requestAnimationFrame(draw);
    };

    const clear = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      ripples = [];
      context.clearRect(0, 0, width, height);
    };
    const handleVisibilityChange = () => { if (document.hidden) clear(); };

    emitRef.current = (origin) => {
      if (document.hidden) return;
      ripples = [{ origin, queuedAt: performance.now(), startedAt: null }];
      if (!frame) frame = window.requestAnimationFrame(draw);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    motionPreference.addEventListener('change', clear);
    return () => {
      emitRef.current = null;
      clear();
      observer.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      motionPreference.removeEventListener('change', clear);
    };
  }, [flow]);

  return <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1] h-full w-full" />;
}
