import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import { getGifDimensions, getGifFrameCount, maxGifDurationSeconds, maxGifEstimatedBytes, type GifFrameRate, type GifResolution } from './settings';

type ProgressHandler = (progress: number) => void;

function waitForVideoEvent(video: HTMLVideoElement, eventName: 'seeked' | 'loadeddata', signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error('视频定位超时，请稍后重试。')), 12000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener(eventName, handleEvent);
      video.removeEventListener('error', handleError);
      signal.removeEventListener('abort', handleAbort);
    };
    const finish = (error?: Error) => {
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const handleEvent = () => finish();
    const handleError = () => finish(new Error('无法读取视频帧，请检查视频格式或重新上传素材。'));
    const handleAbort = () => finish(new DOMException('转换已取消。', 'AbortError'));
    video.addEventListener(eventName, handleEvent, { once: true });
    video.addEventListener('error', handleError, { once: true });
    signal.addEventListener('abort', handleAbort, { once: true });
  });
}

async function seekVideo(video: HTMLVideoElement, time: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('视频时长暂不可用，请稍后重试。');
  const targetTime = Math.max(0, Math.min(time, video.duration - 0.001));
  if (Math.abs(video.currentTime - targetTime) > 0.01 || video.seeking) {
    const seeked = waitForVideoEvent(video, 'seeked', signal);
    video.currentTime = targetTime;
    await seeked;
  }
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    await waitForVideoEvent(video, 'loadeddata', signal);
  }
  signal.throwIfAborted();
}

function addFrameSamples(target: number[], pixels: Uint8ClampedArray) {
  const pixelCount = pixels.length / 4;
  const stride = Math.max(1, Math.floor(pixelCount / 8192));
  for (let pixel = 0; pixel < pixelCount; pixel += stride) {
    const offset = pixel * 4;
    target.push(pixels[offset], pixels[offset + 1], pixels[offset + 2], pixels[offset + 3]);
  }
}

function getFramePixels(context: CanvasRenderingContext2D, width: number, height: number) {
  try {
    return context.getImageData(0, 0, width, height).data;
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'SecurityError') {
      throw new Error('当前视频源不允许读取画面，请将视频上传到项目素材库后再转换。');
    }
    throw cause;
  }
}

function yieldToBrowser() {
  return new Promise<void>((resolve) => window.setTimeout(resolve, 0));
}

export async function encodeVideoToGif(
  video: HTMLVideoElement,
  settings: { frameRate: GifFrameRate; resolution: GifResolution },
  signal: AbortSignal,
  onProgress: ProgressHandler,
) {
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取视频时长，请检查素材后重试。');
  if (duration > maxGifDurationSeconds) throw new Error(`单次 GIF 转换最长支持 ${maxGifDurationSeconds} 秒，请先使用较短的视频片段。`);

  const { width, height } = getGifDimensions(video.videoWidth, video.videoHeight, settings.resolution);
  if (!width || !height) throw new Error('视频画面尚未准备好，请稍后重试。');
  const frameCount = getGifFrameCount(duration, settings.frameRate);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法初始化 GIF 转换器，请刷新页面后重试。');

  const sampleFrameCount = Math.min(12, frameCount);
  const palettePixels: number[] = [];
  for (let sample = 0; sample < sampleFrameCount; sample += 1) {
    signal.throwIfAborted();
    const frameIndex = sampleFrameCount === 1 ? 0 : Math.round(sample * (frameCount - 1) / (sampleFrameCount - 1));
    await seekVideo(video, frameIndex / settings.frameRate, signal);
    context.drawImage(video, 0, 0, width, height);
    addFrameSamples(palettePixels, getFramePixels(context, width, height));
    onProgress(0.12 * ((sample + 1) / sampleFrameCount));
  }

  signal.throwIfAborted();
  const palette = quantize(new Uint8Array(palettePixels), 256, { format: 'rgb565' });
  const gif = GIFEncoder({ initialCapacity: 8192 });
  const frameDelay = 1000 / settings.frameRate;

  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    signal.throwIfAborted();
    await seekVideo(video, frameIndex / settings.frameRate, signal);
    context.drawImage(video, 0, 0, width, height);
    const indexedPixels = applyPalette(getFramePixels(context, width, height), palette, 'rgb565');
    gif.writeFrame(indexedPixels, width, height, {
      delay: frameDelay,
      ...(frameIndex === 0 ? { palette, repeat: 0 } : {}),
    });
    if (gif.bytesView().length > maxGifEstimatedBytes) {
      throw new Error('生成的 GIF 超过 200 MB，请降低分辨率或帧率后重试。');
    }
    onProgress(0.12 + 0.88 * ((frameIndex + 1) / frameCount));
    if (frameIndex % 2 === 1) await yieldToBrowser();
  }

  signal.throwIfAborted();
  gif.finish();
  const encoded = gif.bytes();
  const bytes = new Uint8Array(encoded.length);
  bytes.set(encoded);
  return new Blob([bytes.buffer], { type: 'image/gif' });
}
