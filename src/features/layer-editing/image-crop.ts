import { createDrawingCrop } from './drawing';
import type { DrawingCrop } from '@/lib/workflow-types';

type Point = { x: number; y: number };
export type CropHandle = { x: -1 | 0 | 1; y: -1 | 0 | 1 };
export const fullImageCrop: DrawingCrop = { x: 0, y: 0, width: 1, height: 1 };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

// The ratio here is in normalized image coordinates.
export function getCenteredImageCrop(ratio: number): DrawingCrop {
  const width = Math.min(1, ratio);
  const height = Math.min(1, 1 / ratio);
  return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
}

export function moveImageCrop(crop: DrawingCrop, delta: Point): DrawingCrop {
  return { ...crop, x: clamp(crop.x + delta.x, 0, 1 - crop.width), y: clamp(crop.y + delta.y, 0, 1 - crop.height) };
}

function cropFromAnchor(anchor: Point, handle: CropHandle, targetWidth: number, ratio: number): DrawingCrop {
  const maxWidth = handle.x === 0 ? 2 * Math.min(anchor.x, 1 - anchor.x) : handle.x > 0 ? 1 - anchor.x : anchor.x;
  const maxHeight = handle.y === 0 ? 2 * Math.min(anchor.y, 1 - anchor.y) : handle.y > 0 ? 1 - anchor.y : anchor.y;
  const width = Math.max(0, Math.min(targetWidth, maxWidth, maxHeight * ratio));
  const height = width / ratio;
  return { x: anchor.x - width * (1 - handle.x) / 2, y: anchor.y - height * (1 - handle.y) / 2, width, height };
}

export function drawImageCrop(start: Point, end: Point, ratio?: number): DrawingCrop {
  if (!ratio) return createDrawingCrop(start, end);
  const x = end.x - start.x;
  const y = end.y - start.y;
  return cropFromAnchor(start, { x: x < 0 ? -1 : 1, y: y < 0 ? -1 : 1 }, Math.max(Math.abs(x), Math.abs(y) * ratio), ratio);
}

export function resizeImageCrop(crop: DrawingCrop, handle: CropHandle, delta: Point, ratio?: number): DrawingCrop {
  const anchor = { x: crop.x + crop.width * (1 - handle.x) / 2, y: crop.y + crop.height * (1 - handle.y) / 2 };
  const width = Math.max(0, crop.width + handle.x * delta.x);
  const height = Math.max(0, crop.height + handle.y * delta.y);
  if (ratio) {
    const targetWidth = handle.x === 0 ? height * ratio : handle.y === 0 ? width : (width + height * ratio) / 2;
    return cropFromAnchor(anchor, handle, targetWidth, ratio);
  }
  return createDrawingCrop(
    { x: handle.x === 0 ? crop.x : anchor.x, y: handle.y === 0 ? crop.y : anchor.y },
    { x: handle.x === 0 ? crop.x + crop.width : anchor.x + handle.x * width,
      y: handle.y === 0 ? crop.y + crop.height : anchor.y + handle.y * height },
  );
}
