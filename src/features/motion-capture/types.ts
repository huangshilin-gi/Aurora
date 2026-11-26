export type MotionCaptureQuality = 'low' | 'medium' | 'high';
export type MotionCaptureConfig = { contrast: number; invert: boolean; quality?: MotionCaptureQuality };
export const defaultMotionCaptureConfig = { contrast: 1, invert: false, quality: 'medium' } as const;
export const motionCapturePresets = {
  low: { label: '低', width: 392, height: 224, frames: 8, overlap: 2, fps: 10, outputSize: 640, description: '较省显存，适合轮廓与简单动作 · 最高 10fps' },
  medium: { label: '中', width: 588, height: 336, frames: 16, overlap: 4, fps: 15, outputSize: 960, description: '细节与负担平衡，推荐日常使用 · 最高 15fps' },
  high: { label: '高', width: 910, height: 518, frames: 32, overlap: 8, fps: 30, outputSize: 1280, description: '保留更多动作细节，占用更多显存 · 最高 30fps' },
} as const;
export const maxMotionVideoBytes = 200 * 1024 * 1024;

export function resolveMotionCaptureConfig(config?: { contrast?: number; invert?: boolean; quality?: string }): MotionCaptureConfig & { quality: MotionCaptureQuality } {
  // Previous canvases may only contain mask threshold/background settings.
  return {
    contrast: typeof config?.contrast === 'number' && Number.isFinite(config.contrast) && config.contrast >= 0.5 && config.contrast <= 2
      ? config.contrast : defaultMotionCaptureConfig.contrast,
    invert: typeof config?.invert === 'boolean' ? config.invert : defaultMotionCaptureConfig.invert,
    quality: config?.quality === 'low' || config?.quality === 'high' ? config.quality : 'medium',
  };
}
