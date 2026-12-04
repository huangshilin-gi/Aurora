'use client';

import { useState } from 'react';

export function StoryboardGridPreview({ src, alt, rows, columns, maxHeight = 220 }: {
  src: string;
  alt: string;
  rows: number;
  columns: number;
  maxHeight?: number;
}) {
  const [loadedImage, setLoadedImage] = useState<{ src: string; width: number; height: number } | null>(null);
  const dimensions = loadedImage?.src === src ? loadedImage : undefined;
  const ratio = dimensions ? dimensions.width / dimensions.height : 16 / 9;
  const maxWidth = Math.round(maxHeight * ratio);

  return (
    <div className="relative mx-auto max-w-full overflow-hidden rounded-[10px] bg-black/25" style={{ width: `min(100%, ${maxWidth}px)`, aspectRatio: dimensions ? `${dimensions.width} / ${dimensions.height}` : '16 / 9' }}>
      <img src={src} alt={alt} draggable={false} className="absolute inset-0 h-full w-full object-contain"
        onLoad={(event) => {
          const image = event.currentTarget;
          setLoadedImage({ src, width: image.naturalWidth, height: image.naturalHeight });
        }} />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        {Array.from({ length: Math.max(0, columns - 1) }, (_, index) => (
          <span key={`column-${index}`} className="absolute inset-y-0 border-l border-dashed border-white/90 drop-shadow-[0_0_2px_rgba(0,0,0,.9)]"
            style={{ left: `${((index + 1) / columns) * 100}%` }} />
        ))}
        {Array.from({ length: Math.max(0, rows - 1) }, (_, index) => (
          <span key={`row-${index}`} className="absolute inset-x-0 border-t border-dashed border-white/90 drop-shadow-[0_0_2px_rgba(0,0,0,.9)]"
            style={{ top: `${((index + 1) / rows) * 100}%` }} />
        ))}
      </div>
      <span className="absolute right-2 top-2 rounded-md bg-black/75 px-2 py-1 text-[10px] font-medium tabular-nums text-white">
        {rows} × {columns} · {rows * columns} 格
      </span>
    </div>
  );
}
