'use client';

import { VideoTimeline } from 'video-timeline-scrubber/react';
import { Camera, CirclePause, LoaderCircle, Play, Trash2, X } from 'lucide-react';
import { useContext, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ElasticDialog, type DialogTrigger } from '@/components/ElasticDialog';
import { createVideoFrameMaterials, type CapturedVideoFrame } from '@/features/video-frame-capture/workflow';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import type { WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { useReactFlow } from '@xyflow/react';
import { WorkflowNodeActionContext } from '../shared/WorkflowNodeActions';

type InitialFrame = 'first' | 'last' | null;
type CapturedFrame = CapturedVideoFrame & { id: string; previewUrl: string };

function formatTime(time: number) {
  const totalSeconds = Math.max(0, Math.floor(Number.isFinite(time) ? time : 0));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

function waitForVideoEvent(video: HTMLVideoElement, eventName: 'seeked' | 'loadeddata') {
  return new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error('视频定位超时，请稍后重试。')), 12000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener(eventName, handleEvent);
      video.removeEventListener('error', handleError);
    };
    const finish = (error?: Error) => {
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const handleEvent = () => finish();
    const handleError = () => finish(new Error('无法读取视频帧，请检查视频格式或重新上传素材。'));
    video.addEventListener(eventName, handleEvent, { once: true });
    video.addEventListener('error', handleError, { once: true });
  });
}

async function seekVideo(video: HTMLVideoElement, time: number) {
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('视频时长暂不可用，请稍后重试。');
  const targetTime = Math.max(0, Math.min(time, video.duration - 0.001));
  if (Math.abs(video.currentTime - targetTime) > 0.01 || video.seeking) {
    const seeked = waitForVideoEvent(video, 'seeked');
    video.currentTime = targetTime;
    await seeked;
  }
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    const loaded = waitForVideoEvent(video, 'loadeddata');
    await loaded;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('无法导出当前帧，请重新定位后重试。'));
      }, 'image/png');
    } catch {
      reject(new Error('当前视频源不允许导出帧图，请重新上传视频素材后再试。'));
    }
  });
}

export function VideoFrameCaptureDialog({
  id,
  media,
  trigger,
  initialFrame,
  onDismiss,
  onCreated,
}: {
  id: string;
  media: WorkflowMediaAsset;
  trigger: DialogTrigger | null;
  initialFrame: InitialFrame;
  onDismiss: () => void;
  onCreated: (nodeIds: string[]) => void;
}) {
  const flow = useReactFlow<WorkflowNode>();
  const nodeActions = useContext(WorkflowNodeActionContext);
  const videoRef = useRef<HTMLVideoElement>(null);
  const initialCaptureRef = useRef<InitialFrame>(initialFrame);
  const captureLockRef = useRef(false);
  const requestRef = useRef<AbortController | null>(null);
  const framesRef = useRef<CapturedFrame[]>([]);
  const [duration, setDuration] = useState(media.durationSeconds ?? 0);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoReady, setVideoReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [frames, setFrames] = useState<CapturedFrame[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [timelineError, setTimelineError] = useState('');

  const captureFrame = async (video: HTMLVideoElement, requestedTime: number) => {
    if (captureLockRef.current || frames.length >= 40) return;
    captureLockRef.current = true;
    setCapturing(true);
    setError('');
    try {
      await seekVideo(video, requestedTime);
      const time = video.currentTime;
      if (frames.some((frame) => Math.abs(frame.time - time) < 0.04)) {
        setError('这个时间点已经截取过了，可以换一个位置继续截帧。');
        return;
      }
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height) throw new Error('视频画面尚未准备好，请稍后重试。');
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('无法初始化帧图导出，请刷新页面后重试。');
      context.drawImage(video, 0, 0, width, height);
      const blob = await canvasToBlob(canvas);
      const previewUrl = URL.createObjectURL(blob);
      setFrames((current) => [...current, { id: crypto.randomUUID(), time, blob, width, height, previewUrl }]);
      setCurrentTime(time);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '截取视频帧失败，请重试。');
    } finally {
      captureLockRef.current = false;
      setCapturing(false);
    }
  };

  framesRef.current = frames;
  useEffect(() => () => {
    requestRef.current?.abort();
    framesRef.current.forEach((frame) => URL.revokeObjectURL(frame.previewUrl));
  }, []);

  const onLoadedMetadata = (video: HTMLVideoElement) => {
    const nextDuration = video.duration;
    if (!Number.isFinite(nextDuration) || nextDuration <= 0) {
      setError('无法读取视频时长，请检查视频素材后重试。');
      return;
    }
    setDuration(nextDuration);
    setVideoReady(true);
    const initial = initialCaptureRef.current;
    if (!initial) return;
    initialCaptureRef.current = null;
    const time = initial === 'first' ? 0 : Math.max(0, nextDuration - 0.04);
    void captureFrame(video, time);
  };

  const removeFrame = (frameId: string) => {
    setFrames((current) => {
      const removed = current.find((frame) => frame.id === frameId);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return current.filter((frame) => frame.id !== frameId);
    });
  };

  const confirm = async () => {
    if (!frames.length || saving || capturing || !trigger) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setSaving(true);
    setError('');
    try {
      const nodes = await createVideoFrameMaterials(id, media, frames, flow, controller.signal, {
        beforeCreate: nodeActions.beforeCreate,
        onCreated,
      });
      if (nodes.length) onDismiss();
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '保存帧图失败，请重试。');
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
      setSaving(false);
    }
  };

  const videoUrl = getWorkflowMediaUrl(media);
  const videoSource = videoUrl.startsWith('https://t12.tos-cn-beijing.volces.com/llm-video/')
    ? `/api/motion-capture/source?url=${encodeURIComponent(videoUrl)}`
    : videoUrl;
  const canCapture = videoReady && !capturing && frames.length < 40;
  const timelineStyle = {
    '--video-timeline-playhead': '#78a9ff',
    '--video-timeline-strip-height': '64px',
    '--video-timeline-ruler-height': '22px',
    '--video-timeline-radius': '8px',
    '--video-timeline-bg': '#111',
    '--video-timeline-ruler-bg': '#181818',
    '--video-timeline-track-bg': '#252525',
    '--video-timeline-text': '#c0c0c0',
    '--video-timeline-tick': '#555',
    '--video-timeline-focus': '#78a9ff',
  } as CSSProperties;

  return <ElasticDialog trigger={trigger} onDismiss={onDismiss} dismissDisabled={saving}
    initialFocus="[data-video-frame-focus]" backdrop="panorama"
    className="h-[min(92dvh,920px)] w-[min(96vw,1320px)] max-w-none overflow-hidden rounded-[18px] border border-[#303033] bg-[#101010] p-0 text-white shadow-[0_24px_100px_rgba(0,0,0,.72)]"
    aria-label="截取视频帧">
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-14 items-center gap-3 border-b border-[#272728] px-4">
        <span className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-white/[.07] text-[#d7e5ff]">
          <Camera size={17} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-ink" title={media.name}>截取帧 · {media.name}</span>
        <button type="button" disabled={saving} className="grid size-9 shrink-0 place-items-center rounded-[10px] text-secondary hover:bg-white/[.08] hover:text-ink focus-visible:outline-2 focus-visible:outline-white disabled:opacity-40"
          onClick={onDismiss} aria-label="关闭截取帧"><X size={17} aria-hidden="true" /></button>
      </header>
      <main className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/60 p-4">
        <video ref={videoRef} src={videoSource} crossOrigin="anonymous" playsInline preload="metadata"
          className="max-h-full max-w-full rounded-[10px] bg-black object-contain" aria-label={media.name}
          onLoadedMetadata={(event) => onLoadedMetadata(event.currentTarget)}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onError={() => setError('无法播放此视频，请检查素材链接或重新上传视频。')} />
        {!videoReady && !error ? <span role="status" className="absolute rounded-lg bg-black/70 px-3 py-2 text-xs text-secondary">正在加载视频…</span> : null}
      </main>
      <footer className="shrink-0 border-t border-[#272728] bg-[#181819] px-4 pb-4 pt-3">
        <VideoTimeline video={videoRef} theme="dark" engine="auto" height={70} label="视频帧时间轴"
          follow={false} style={{ ...timelineStyle, display: 'block', width: '100%', marginBottom: '12px' }}
          onReady={({ duration: nextDuration }) => { if (Number.isFinite(nextDuration)) setDuration(nextDuration); }}
          onSeek={setCurrentTime} onScrub={setCurrentTime}
          onThumbnailError={() => setTimelineError('缩略帧加载失败，仍可使用时间轴定位。')}
          onMediaError={() => setError('时间轴无法读取此视频格式，请重新上传视频素材。')} />
        <div className="flex min-h-12 flex-wrap items-center gap-2 sm:flex-nowrap">
          <button type="button" data-video-frame-focus aria-label={playing ? '暂停视频' : '播放视频'} title={playing ? '暂停' : '播放'}
            className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-white/[.08] text-white transition-colors hover:bg-white/[.14] focus-visible:outline-2 focus-visible:outline-white"
            onClick={() => {
              const video = videoRef.current;
              if (!video) return;
              if (video.paused) void video.play().catch(() => setError('无法播放此视频，请检查视频编码。'));
              else video.pause();
            }}>
            {playing ? <CirclePause size={18} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
          </button>
          <span className="w-[112px] shrink-0 text-sm tabular-nums text-ink">{formatTime(currentTime)} / {formatTime(duration)}</span>
          <div className="flex min-w-[150px] flex-1 items-center gap-1.5 overflow-x-auto py-1">
            {frames.map((frame, index) => <div key={frame.id} className="group relative h-[48px] w-[64px] shrink-0 overflow-hidden rounded-[9px] border border-white/[.12] bg-black/50">
              <button type="button" className="absolute inset-0 h-full w-full focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-white"
                title={`第 ${index + 1} 帧 · ${formatTime(frame.time)}`}
                onClick={() => {
                  const video = videoRef.current;
                  if (video && Number.isFinite(frame.time)) video.currentTime = frame.time;
                }}>
                <img src={frame.previewUrl} alt="" className="h-full w-full object-cover" />
                <span className="absolute inset-x-0 bottom-0 bg-black/65 px-1 text-left text-[10px] leading-4 text-white">#{index + 1} · {formatTime(frame.time)}</span>
              </button>
              <button type="button" aria-label={`移除第 ${index + 1} 帧`} title="移除"
                className="absolute right-0.5 top-0.5 grid size-5 place-items-center rounded-md bg-black/75 text-white opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-white"
                onClick={() => removeFrame(frame.id)}><X size={12} aria-hidden="true" /></button>
            </div>)}
            <button type="button" aria-label="截取当前帧" title="截取当前帧" disabled={!canCapture}
              className="grid size-11 shrink-0 place-items-center rounded-[10px] border border-white/[.14] bg-white/[.07] text-white transition-colors hover:bg-white/[.14] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-40"
              onClick={() => {
                const video = videoRef.current;
                if (video) void captureFrame(video, video.currentTime);
              }}>
              {capturing ? <LoaderCircle size={17} className="animate-spin" aria-hidden="true" /> : <Camera size={18} aria-hidden="true" />}
            </button>
          </div>
          <button type="button" disabled={!frames.length || saving || capturing}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-[10px] bg-white px-6 text-sm font-medium text-black transition-colors hover:bg-[#dedede] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-40"
            onClick={() => void confirm()}>
            {saving ? <><LoaderCircle size={15} className="animate-spin" aria-hidden="true" />上传帧图</> : '确认'}
          </button>
        </div>
        {timelineError ? <p className="mt-2 text-center text-[11px] text-secondary" role="status">{timelineError}</p> : null}
        {frames.length >= 40 ? <p className="mt-2 text-center text-[11px] text-secondary" role="status">最多一次截取 40 帧。</p> : null}
        {error ? <p className="mt-2 text-center text-[11px] text-red-200" role="alert">{error}</p> : null}
      </footer>
    </div>
  </ElasticDialog>;
}
