'use client';

import { Film, ImagePlus, Orbit, ScanLine } from 'lucide-react';
import { useEffect, useRef } from 'react';
import styles from './GenerationLoading.module.css';

const icons = { image: ImagePlus, video: Film, depth: ScanLine, panorama: Orbit };

export function GenerationLoading({ kind, label, progress }: {
  kind: keyof typeof icons;
  label: string;
  progress?: number;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const Icon = icons[kind];

  useEffect(() => {
    const element = frame.current;
    if (!element) return;

    let inView = true;
    const updatePlayback = () => {
      element.dataset.paused = String(document.hidden || !inView);
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      updatePlayback();
    });
    observer.observe(element);
    updatePlayback();
    document.addEventListener('visibilitychange', updatePlayback);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', updatePlayback);
    };
  }, []);

  return (
    <div ref={frame} className={`${styles.frame} ${kind === 'depth' ? '' : 'pointer-events-none'} absolute inset-0 z-10 isolate overflow-hidden text-[#f0f3fa]`}>
      <div className={styles.spread} aria-hidden="true"><div className={styles.spectrum} /></div>
      <div className={`${styles.layout} absolute inset-0 grid place-items-center text-center`}>
        <div className={styles.preview} aria-hidden="true">
          <Icon className={styles.icon} strokeWidth={1.5} />
          <span>生成结果预览</span>
        </div>
        <div className={styles.loading}>
          <div className="flex flex-wrap items-baseline justify-center gap-x-2 text-xs leading-4">
            <span role="status">{label}<span className={styles.dots} aria-hidden="true" /></span>
            {progress !== undefined ? <span className="tabular-nums" aria-hidden="true">{progress}%</span> : null}
          </div>
          {progress === undefined ? (
            <div className={styles.track} aria-hidden="true"><div className={styles.sweep} /></div>
          ) : (
            <progress className={styles.progress} value={progress} max={100} aria-label="深度捕捉处理进度" />
          )}
        </div>
      </div>
    </div>
  );
}
