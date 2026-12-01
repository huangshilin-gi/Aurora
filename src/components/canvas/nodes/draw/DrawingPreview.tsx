import type { PointerEventHandler, ReactNode } from 'react';
import { drawingFontFamily, getDrawingTextSize, getDrawingViewport } from '@/features/layer-editing/drawing';
import type { DrawingCrop, DrawingMark } from '@/lib/workflow-types';

function renderMark(mark: DrawingMark, width: number, height: number) {
  const first = mark.points[0];
  const last = mark.points.at(-1);
  if (!first || !last) return null;
  if (mark.tool === 'text') {
    const fontSize = getDrawingTextSize(mark, { width, height });
    return <text key={mark.id} fill={mark.color} fontFamily={drawingFontFamily} fontSize={fontSize} dominantBaseline="text-before-edge">
      {(mark.text ?? '').split('\n').map((line, index) => <tspan key={index} x={first.x * width} y={first.y * height + index * fontSize * 1.25}>{line}</tspan>)}
    </text>;
  }
  const x = Math.min(first.x, last.x) * width;
  const y = Math.min(first.y, last.y) * height;
  const markWidth = Math.abs(last.x - first.x) * width;
  const markHeight = Math.abs(last.y - first.y) * height;
  const common = { stroke: mark.color, strokeWidth: mark.width * Math.min(width, height), fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (mark.tool === 'rectangle') return <rect key={mark.id} x={x} y={y} width={markWidth} height={markHeight} {...common} />;
  if (mark.tool === 'circle') return <ellipse key={mark.id} cx={x + markWidth / 2} cy={y + markHeight / 2} rx={markWidth / 2} ry={markHeight / 2} {...common} />;
  return <polyline key={mark.id} points={mark.points.map((point) => `${point.x * width},${point.y * height}`).join(' ')} {...common} />;
}

type Props = {
  url: string;
  sourceName: string;
  dimensions: { width: number; height: number };
  marks: DrawingMark[];
  crop?: DrawingCrop;
  cropping: boolean;
  selection?: DrawingCrop;
  children?: ReactNode;
  onPointerDown: PointerEventHandler<SVGSVGElement>;
  onPointerMove: PointerEventHandler<SVGSVGElement>;
  onPointerUp: PointerEventHandler<SVGSVGElement>;
  onPointerCancel: PointerEventHandler<SVGSVGElement>;
};

export function DrawingPreview({ url, sourceName, dimensions, marks, crop, cropping, selection, children, ...events }: Props) {
  const viewport = getDrawingViewport(dimensions, cropping ? undefined : crop);
  const selected = selection ? getDrawingViewport(dimensions, selection) : undefined;
  return <div className="relative w-full touch-none select-none bg-black/30" style={{ aspectRatio: `${viewport.width} / ${viewport.height}` }}>
    <svg {...events} className="absolute inset-0 h-full w-full touch-none cursor-crosshair" viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`} aria-label={`图层编辑区域：${sourceName}`} role="img">
      <image href={url} width={dimensions.width} height={dimensions.height} />
      {marks.map((mark) => renderMark(mark, dimensions.width, dimensions.height))}
      {cropping && selected ? <g pointerEvents="none">
        <path d={`M0 0H${dimensions.width}V${dimensions.height}H0Z M${selected.x} ${selected.y}H${selected.x + selected.width}V${selected.y + selected.height}H${selected.x}Z`} fill="rgba(0,0,0,.6)" fillRule="evenodd" />
        <rect x={selected.x} y={selected.y} width={selected.width} height={selected.height} fill="none" stroke="white" strokeWidth={1.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
      </g> : null}
    </svg>
    {children}
  </div>;
}
