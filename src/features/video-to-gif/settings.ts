export type GifFrameRate = 10 | 12 | 15 | 20;
export type GifResolution = '480p' | '720p' | 'original';

export const gifFrameRates: GifFrameRate[] = [10, 12, 15, 20];
export const gifResolutions: GifResolution[] = ['original', '720p', '480p'];
export const maxGifDurationSeconds = 30;
export const maxGifEstimatedBytes = 200_000_000;

export function getGifDimensions(width: number, height: number, resolution: GifResolution) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 };
  }

  const maxEdge = resolution === '480p' ? 854 : resolution === '720p' ? 1280 : Number.POSITIVE_INFINITY;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function getGifFrameCount(duration: number, frameRate: GifFrameRate) {
  return Math.max(1, Math.ceil(duration * frameRate));
}

export function estimateGifSize(width: number, height: number, duration: number, frameRate: GifFrameRate) {
  const totalPixels = width * height * getGifFrameCount(duration, frameRate);
  return {
    minimumBytes: Math.round(totalPixels * 0.24),
    maximumBytes: Math.round(totalPixels * 0.72),
  };
}
