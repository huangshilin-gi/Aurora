'use client';

import { Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState, type ReactEventHandler } from 'react';

type Props = {
  src: string;
  label: string;
  disabled?: boolean;
  onLoadedMetadata?: ReactEventHandler<HTMLVideoElement>;
};

function resetPreview(video: HTMLVideoElement) {
  video.pause();
  video.muted = true;
  if (video.readyState > HTMLMediaElement.HAVE_NOTHING) video.currentTime = 0;
}

export function NodeVideoPreview({ src, label, disabled = false, onLoadedMetadata }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (disabled && videoRef.current) resetPreview(videoRef.current);
  }, [disabled]);

  const play = () => {
    const video = videoRef.current;
    if (!video || disabled || !video.paused) return;
    video.muted = true;
    void video.play().catch(() => {});
  };

  const stop = () => {
    if (videoRef.current) resetPreview(videoRef.current);
  };

  const toggle = () => {
    if (playing) videoRef.current?.pause();
    else play();
  };

  return (
    <div className="relative"
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') play(); }}
      onPointerLeave={(event) => { if (event.pointerType === 'mouse') stop(); }}
      onPointerCancel={(event) => { if (event.pointerType === 'mouse') stop(); }}>
      <video ref={videoRef} src={src} aria-label={label} preload="metadata" playsInline muted
        inert={disabled} controls={!disabled && playing} draggable={false}
        className="nowheel block h-auto w-full cursor-grab object-contain active:cursor-grabbing"
        onLoadedMetadata={onLoadedMetadata}
        onPlaying={(event) => { if (!disabled && !event.currentTarget.paused) setPlaying(true); }}
        onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={() => setPlaying(false)} />
      {!disabled ? (
        <button type="button" aria-label={`${playing ? '暂停' : '播放'} ${label}`}
          className={`nodrag nopan absolute left-1/2 top-1/2 grid size-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/65 text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${playing ? 'pointer-events-none opacity-0 focus-visible:pointer-events-auto focus-visible:opacity-100' : 'hover:bg-black/80'}`}
          onClick={toggle}>
          {playing ? <Pause size={18} fill="currentColor" aria-hidden="true" /> : <Play size={18} className="translate-x-px" fill="currentColor" aria-hidden="true" />}
        </button>
      ) : null}
    </div>
  );
}
