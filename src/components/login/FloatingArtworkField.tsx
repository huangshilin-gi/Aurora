'use client';

import { useEffect, useRef } from 'react';
import { getArtworkLayout } from './artwork-layout';
import { loginArtworks, loginScene, type LoginGeometry } from './login-scene';

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const easeOut = (value: number) => 1 - Math.pow(1 - value, 3);
const easeInOut = (value: number) => value < .5 ? 4 * value * value * value : 1 - Math.pow(-2 * value + 2, 3) / 2;
const focusIn = 1.15, focusHold = 3.4, focusOut = 1.05;
type Phase = 'idle' | 'in' | 'hold' | 'out';

export function FloatingArtworkField({ geometry, paused }: { geometry: LoginGeometry | null; paused: boolean }) {
  const cardsRef = useRef<(HTMLDivElement | null)[]>([]);
  const captionRef = useRef<HTMLDivElement>(null);
  const captionTagRef = useRef<HTMLParagraphElement>(null);
  const captionTitleRef = useRef<HTMLParagraphElement>(null);
  const playbackRef = useRef<((pause: boolean) => void) | null>(null);

  useEffect(() => {
    if (!geometry?.fieldWidth || !loginArtworks.length) return;
    const { fieldWidth: width, height } = geometry;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const fieldRight = geometry.panelLeft - 26;
    const cards = loginArtworks.map((artwork, index) => {
      const w = artwork.width * loginScene.artworkScale, h = artwork.height * loginScene.artworkScale;
      const layout = getArtworkLayout(index, { width, height }, { width: w, height: h });
      return { el: cardsRef.current[index], w, h, ...layout.drift, from: layout.from, still: layout.still,
        enterAngle: (index % 2 ? 1 : -1) * (16 + index * 1.6),
        opacity: artwork.width >= 200 ? .95 : artwork.width >= 145 ? .87 : .79 };
    });
    let frame = 0, lastFrame = 0, slowFrames = 0;
    let degraded = false, userPaused = false;
    let time = 0, focusTime = 0, idleWait = 3.4;
    let phase: Phase = 'idle';
    let focused = -1, lastFocused = -1;
    let queue: number[] = [];
    const scaleFor = (card: typeof cards[number]) => Math.min(width * .56 / card.w, height * .54 / card.h, 2.35 / loginScene.artworkScale);
    const centerX = (card?: typeof cards[number]) => {
      const center = geometry.panelLeft / 2;
      return card ? Math.min(center, fieldRight - 16 - card.w * scaleFor(card) / 2) : center;
    };
    const writeCard = (card: typeof cards[number], x: number, y: number, scale: number, angle: number, opacity: number) => {
      if (!card.el) return;
      card.el.style.transform = `translate3d(${(x - card.w / 2).toFixed(1)}px,${(y - card.h / 2).toFixed(1)}px,0) rotate(${angle.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      card.el.style.opacity = opacity.toFixed(3);
    };
    const hideCaption = () => { if (captionRef.current) captionRef.current.style.opacity = '0'; };
    const showCaption = (index: number) => {
      const caption = captionRef.current;
      if (!caption) return;
      const card = cards[index];
      if (captionTagRef.current) captionTagRef.current.textContent = loginArtworks[index].tag;
      if (captionTitleRef.current) captionTitleRef.current.textContent = loginArtworks[index].caption;
      caption.style.left = `${centerX(card)}px`;
      caption.style.top = `${Math.round(Math.min(height * .52 + card.h * scaleFor(card) / 2 + 28, height - 112))}px`;
      caption.style.opacity = '1';
    };
    const staticWall = () => {
      cards.forEach((card) => {
        const { x: targetX, y, angle } = card.still;
        const x = Math.min(targetX, Math.max(card.w * .34, fieldRight - card.w / 2));
        card.el?.removeAttribute('data-featured');
        writeCard(card, x, y, 1, angle, card.opacity);
      });
      hideCaption();
    };
    const nextFocus = () => {
      if (!queue.length) {
        queue = cards.map((_, index) => index);
        for (let index = queue.length - 1; index > 0; index--) {
          const other = Math.floor(Math.random() * (index + 1));
          [queue[index], queue[other]] = [queue[other], queue[index]];
        }
        if (queue.at(-1) === lastFocused) [queue[0], queue[queue.length - 1]] = [queue[queue.length - 1], queue[0]];
      }
      lastFocused = queue.pop()!;
      return lastFocused;
    };
    const render = (dt: number) => {
      time += dt; focusTime += dt;
      if (phase === 'idle') {
        idleWait -= dt;
        if (idleWait <= 0 && time > 2.4) {
          focused = nextFocus(); phase = 'in'; focusTime = 0;
          cards[focused].el?.setAttribute('data-featured', 'true'); showCaption(focused);
        }
      } else if (phase === 'in' && focusTime >= focusIn) { phase = 'hold'; focusTime = 0; }
      else if (phase === 'hold' && focusTime >= focusHold) { phase = 'out'; focusTime = 0; hideCaption(); }
      else if (phase === 'out' && focusTime >= focusOut) {
        cards[focused].el?.removeAttribute('data-featured');
        phase = 'idle'; focused = -1; focusTime = 0; idleWait = 4 + Math.random() * 2.6;
      }
      const dim = phase === 'in' ? easeInOut(clamp01(focusTime / focusIn))
        : phase === 'hold' ? 1 : phase === 'out' ? 1 - easeInOut(clamp01(focusTime / focusOut)) : 0;
      const cx = centerX(focused >= 0 ? cards[focused] : undefined), cy = height * .52;
      cards.forEach((card, index) => {
        const isFocus = index === focused && phase !== 'idle', cardDim = isFocus ? 0 : dim;
        if (!(isFocus && (phase === 'in' || phase === 'hold'))) {
          card.x += card.vx * (1 - .62 * cardDim) * dt; card.y += card.vy * (1 - .62 * cardDim) * dt;
          const minX = card.w * .34, maxX = Math.max(minX, Math.min(width - card.w * .34, fieldRight - card.w / 2));
          const minY = card.h * .34, maxY = height - card.h * .34;
          if (card.x < minX) { card.x = minX; card.vx = Math.abs(card.vx); }
          if (card.x > maxX) { card.x = maxX; card.vx = -Math.abs(card.vx); }
          if (card.y < minY) { card.y = minY; card.vy = Math.abs(card.vy); }
          if (card.y > maxY) { card.y = maxY; card.vy = -Math.abs(card.vy); }
        }
        const entry = easeOut(clamp01((time - index * .16) / 1.15));
        let x = card.from.x + (card.x - card.from.x) * entry, y = card.from.y + (card.y - card.from.y) * entry;
        let scale = .82 + .18 * entry;
        let angle = card.enterAngle + (card.angle + 1.5 * Math.sin(time * .32 + index * 1.7) - card.enterAngle) * entry;
        let opacity = card.opacity * entry;
        if (cardDim > 0) {
          const dx = x - cx, dy = y - cy, distance = Math.hypot(dx, dy) || 1;
          x += dx / distance * 22 * cardDim; y += dy / distance * 22 * cardDim; opacity *= 1 - .60 * cardDim;
        }
        if (isFocus) {
          x += (cx - x) * dim; y += (cy - y) * dim; scale = 1 + (scaleFor(card) - 1) * dim;
          angle *= 1 - dim; opacity = card.opacity + (1 - card.opacity) * dim;
        }
        writeCard(card, x, y, scale, angle, opacity);
      });
    };
    const stop = () => { cancelAnimationFrame(frame); frame = 0; lastFrame = 0; };
    const loop = (now: number) => {
      const elapsed = lastFrame ? now - lastFrame : 16;
      if (elapsed >= 500) slowFrames = 0;
      else slowFrames = elapsed > 50 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
      if (slowFrames > 26) { degraded = true; stop(); staticWall(); return; }
      lastFrame = now; render(Math.min(.05, elapsed / 1000)); frame = requestAnimationFrame(loop);
    };
    const updatePlayback = () => {
      stop();
      if (motion.matches || degraded || navigator.hardwareConcurrency <= 2) { staticWall(); return; }
      if (!document.hidden && !userPaused) frame = requestAnimationFrame(loop);
    };
    playbackRef.current = (pause) => { userPaused = pause; updatePlayback(); };
    motion.addEventListener('change', updatePlayback);
    document.addEventListener('visibilitychange', updatePlayback);
    staticWall(); updatePlayback();
    return () => {
      stop(); playbackRef.current = null;
      motion.removeEventListener('change', updatePlayback);
      document.removeEventListener('visibilitychange', updatePlayback);
    };
  }, [geometry]);

  useEffect(() => { playbackRef.current?.(paused); }, [paused, geometry]);

  return (
    <section aria-hidden="true" className="pointer-events-none fixed inset-y-0 left-0 z-10 hidden overflow-hidden [mask-image:radial-gradient(86%_80%_at_54%_50%,#000_58%,transparent_100%)] min-[1000px]:block"
      style={{ width: geometry?.fieldWidth || '55vw' }}>
      {loginArtworks.map((artwork, index) => (
        <div key={artwork.src} ref={(element) => { cardsRef.current[index] = element; }} data-login-artwork
          className="absolute left-0 top-0 z-10 overflow-hidden rounded-[11px] border border-white/9 bg-[#0b0c16] shadow-[0_26px_64px_-30px_rgba(0,0,0,.92)] will-change-[transform,opacity] data-[featured=true]:z-20 data-[featured=true]:border-[#b2c0ff]/40 data-[featured=true]:shadow-[0_34px_90px_-30px_rgba(96,82,210,.60),0_0_0_1px_rgba(178,192,255,.16)]"
          style={{ width: artwork.width * loginScene.artworkScale, height: artwork.height * loginScene.artworkScale }}>
          <img src={artwork.src} alt="" width={400} height={500} draggable={false} className="block size-full object-cover brightness-94 saturate-84" />
        </div>
      ))}
      <div ref={captionRef} className="absolute left-1/2 top-[62%] z-30 w-[min(320px,78%)] -translate-x-1/2 text-center opacity-0 transition-opacity duration-550 [text-shadow:0_2px_16px_rgba(4,5,12,.95)] motion-reduce:transition-none">
        <p ref={captionTagRef} className="text-[11px] tracking-[1px] text-[#b9b0ff]" />
        <p ref={captionTitleRef} className="mt-1.5 text-sm leading-[1.5] text-[#f2f2f4]" />
      </div>
    </section>
  );
}
