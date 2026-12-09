import { seekVideoToFrame } from './seek-video-frame';

const posterMaxEdge = 720;
const posterQuality = 0.88;
const posterMetadataTimeoutMs = 20_000;
const maxVideoPosterBytes = 256 * 1024;

function getVideoFrameSource(url: string) {
  const tosVideoPrefix = 'https://t12.tos-cn-beijing.volces.com/llm-video/';
  return url.startsWith(tosVideoPrefix)
    ? `/api/motion-capture/source?url=${encodeURIComponent(url)}`
    : url;
}

function waitForMetadata(video: HTMLVideoElement, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let timeout: number | undefined;

    const cleanup = () => {
      if (timeout !== undefined) window.clearTimeout(timeout);
      video.removeEventListener('loadedmetadata', handleMetadata);
      video.removeEventListener('error', handleError);
      signal?.removeEventListener('abort', handleAbort);
    };

    const finish = (error?: Error) => {
      cleanup();
      if (error) reject(error);
      else resolve();
    };

    const handleMetadata = () => finish();
    const handleError = () => finish(new Error('无法读取视频封面。'));
    const handleAbort = () => finish(new DOMException('封面生成已取消。', 'AbortError'));

    if (video.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(video.duration)) {
      resolve();
      return;
    }

    video.addEventListener('loadedmetadata', handleMetadata, { once: true });
    video.addEventListener('error', handleError, { once: true });
    signal?.addEventListener('abort', handleAbort, { once: true });
    if (signal?.aborted) {
      handleAbort();
      return;
    }
    timeout = window.setTimeout(() => finish(new Error('读取视频封面超时。')), posterMetadataTimeoutMs);
  });
}

function canvasToJpeg(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法生成视频封面。'));
    }, 'image/jpeg', posterQuality);
  });
}

export type CapturedVideoPoster = { file: File; durationSeconds: number };

export async function createVideoPoster(source: File | string, fileName: string, signal?: AbortSignal): Promise<CapturedVideoPoster | undefined> {
  const video = document.createElement('video');
  let objectUrl: string | undefined;
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';

  try {
    objectUrl = source instanceof File ? URL.createObjectURL(source) : undefined;
    const videoUrl = objectUrl ?? getVideoFrameSource(source as string);
    const metadata = waitForMetadata(video, signal);
    video.src = videoUrl;
    video.load();
    await metadata;
    signal?.throwIfAborted();

    const durationSeconds = video.duration;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || !width || !height) return undefined;

    await seekVideoToFrame(video, Math.min(0.04, durationSeconds / 2), signal);
    const scale = Math.min(1, posterMaxEdge / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await canvasToJpeg(canvas);
    if (blob.size > maxVideoPosterBytes) return undefined;
    const baseName = fileName.replace(/\.[^.]+$/u, '').trim() || 'video';
    const file = new File([blob], `${baseName}-poster.jpg`, { type: 'image/jpeg' });
    return { file, durationSeconds };
  } catch (cause) {
    if (signal?.aborted) throw cause;
    return undefined;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
