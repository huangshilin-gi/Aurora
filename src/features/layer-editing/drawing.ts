import type { DrawingCrop, DrawingMark } from '@/lib/workflow-types';

export const drawingFontFamily = 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
type Point = { x: number; y: number };
type Dimensions = { width: number; height: number };
const clamp = (value: number) => Math.max(0, Math.min(1, value));

export function createDrawingCrop(start: Point, end: Point): DrawingCrop {
  const x = Math.min(clamp(start.x), clamp(end.x));
  const y = Math.min(clamp(start.y), clamp(end.y));
  return { x, y, width: Math.abs(clamp(end.x) - clamp(start.x)), height: Math.abs(clamp(end.y) - clamp(start.y)) };
}

/** Use the same pixel bounds for the editor viewport and the exported PNG. */
export function getDrawingViewport(dimensions: Dimensions, crop?: DrawingCrop) {
  if (!crop) return { x: 0, y: 0, ...dimensions };
  const x = Math.min(dimensions.width - 1, Math.round(clamp(crop.x) * dimensions.width));
  const y = Math.min(dimensions.height - 1, Math.round(clamp(crop.y) * dimensions.height));
  const right = Math.max(x + 1, Math.round(clamp(crop.x + crop.width) * dimensions.width));
  const bottom = Math.max(y + 1, Math.round(clamp(crop.y + crop.height) * dimensions.height));
  return { x, y, width: right - x, height: bottom - y };
}

export function getDrawingTextSize(mark: DrawingMark, dimensions: Dimensions): number {
  return (mark.fontSize ?? 0.05) * Math.min(dimensions.width, dimensions.height);
}

export function compositeDrawingImage(image: HTMLImageElement, marks: DrawingMark[], crop?: DrawingCrop): string {
  const dimensions = { width: image.naturalWidth, height: image.naturalHeight };
  const viewport = getDrawingViewport(dimensions, crop);
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法初始化画布，请刷新页面后重试。');
  context.translate(-viewport.x, -viewport.y);
  context.drawImage(image, 0, 0);
  context.lineCap = 'round';
  context.lineJoin = 'round';

  for (const mark of marks) {
    const first = mark.points[0];
    const last = mark.points.at(-1);
    if (!first || !last) continue;
    const x1 = first.x * dimensions.width;
    const y1 = first.y * dimensions.height;
    const x2 = last.x * dimensions.width;
    const y2 = last.y * dimensions.height;
    context.strokeStyle = mark.color;
    context.lineWidth = mark.width * Math.min(dimensions.width, dimensions.height);
    if (mark.tool === 'text') {
      const fontSize = getDrawingTextSize(mark, dimensions);
      context.font = `${fontSize}px ${drawingFontFamily}`;
      context.fillStyle = mark.color;
      context.textBaseline = 'top';
      (mark.text ?? '').split('\n').forEach((line, index) => context.fillText(line, x1, y1 + index * fontSize * 1.25));
    } else if (mark.tool === 'brush') {
      context.beginPath();
      mark.points.forEach((point, index) => {
        const x = point.x * dimensions.width;
        const y = point.y * dimensions.height;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      if (mark.points.length === 1) context.lineTo(x1 + 0.1, y1 + 0.1);
      context.stroke();
    } else if (mark.tool === 'rectangle') {
      context.strokeRect(x1, y1, x2 - x1, y2 - y1);
    } else {
      context.beginPath();
      context.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
      context.stroke();
    }
  }
  return canvas.toDataURL('image/png');
}
