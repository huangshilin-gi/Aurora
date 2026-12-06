import { useEffect, useRef, type MouseEventHandler, type PointerEventHandler, type ReactNode } from 'react';
import { drawingFontFamily, getDrawingMarkBounds, getDrawingTextBounds, getDrawingTextSize, getDrawingViewport } from '@/features/layer-editing/drawing';
import type { DrawingCrop, DrawingMark } from '@/lib/workflow-types';

function renderMark(mark: DrawingMark, width: number, height: number, onDoubleClick?: MouseEventHandler<SVGGElement>) {
  const first = mark.points[0];
  const last = mark.points.at(-1);
  if (!first || !last) return null;
  const markProps = { 'data-drawing-mark-id': mark.id };
  if (mark.tool === 'text') {
    const fontSize = getDrawingTextSize(mark, { width, height });
    const lines = (mark.text ?? '').split('\n');
    const textBounds = getDrawingTextBounds(mark.text ?? '', fontSize);
    return <g key={mark.id} {...markProps} onDoubleClick={onDoubleClick}>
      <rect x={first.x * width} y={first.y * height} width={textBounds.width}
        height={textBounds.height} fill="transparent" />
      <text fill={mark.color} fontFamily={drawingFontFamily} fontSize={fontSize} dominantBaseline="text-before-edge">
        {lines.map((line, index) => <tspan key={index} x={first.x * width} y={first.y * height + index * fontSize * 1.25}>{line}</tspan>)}
      </text>
    </g>;
  }
  const x = Math.min(first.x, last.x) * width;
  const y = Math.min(first.y, last.y) * height;
  const markWidth = Math.abs(last.x - first.x) * width;
  const markHeight = Math.abs(last.y - first.y) * height;
  const common = { stroke: mark.color, strokeWidth: mark.width * Math.min(width, height), fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (mark.tool === 'rectangle') return <g key={mark.id} {...markProps}>
    <rect x={x} y={y} width={markWidth} height={markHeight} fill="transparent" />
    <rect x={x} y={y} width={markWidth} height={markHeight} {...common} />
  </g>;
  if (mark.tool === 'circle') return <g key={mark.id} {...markProps}>
    <ellipse cx={x + markWidth / 2} cy={y + markHeight / 2} rx={markWidth / 2} ry={markHeight / 2} fill="transparent" />
    <ellipse cx={x + markWidth / 2} cy={y + markHeight / 2} rx={markWidth / 2} ry={markHeight / 2} {...common} />
  </g>;
  if (mark.tool === 'arrow') {
    const x1 = first.x * width;
    const y1 = first.y * height;
    const x2 = last.x * width;
    const y2 = last.y * height;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const arrowLength = Math.max(mark.width * Math.min(width, height) * 4, 12);
    const left = { x: x2 - arrowLength * Math.cos(angle - Math.PI / 6), y: y2 - arrowLength * Math.sin(angle - Math.PI / 6) };
    const right = { x: x2 - arrowLength * Math.cos(angle + Math.PI / 6), y: y2 - arrowLength * Math.sin(angle + Math.PI / 6) };
    return <g key={mark.id} {...markProps} {...common}>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={Math.max(16, mark.width * Math.min(width, height) * 3)} />
      <line x1={x1} y1={y1} x2={x2} y2={y2} />
      <path d={`M${left.x} ${left.y}L${x2} ${y2}L${right.x} ${right.y}`} />
    </g>;
  }
  return <g key={mark.id} {...markProps}>
    <polyline points={mark.points.map((point) => `${point.x * width},${point.y * height}`).join(' ')} fill="none" stroke="transparent" strokeWidth={Math.max(16, mark.width * Math.min(width, height) * 3)} strokeLinecap="round" strokeLinejoin="round" />
    <polyline points={mark.points.map((point) => `${point.x * width},${point.y * height}`).join(' ')} {...common} />
  </g>;
}

type Props = {
  url: string;
  previewImage?: HTMLImageElement;
  sourceName: string;
  dimensions: { width: number; height: number };
  marks: DrawingMark[];
  crop?: DrawingCrop;
  cropping: boolean;
  selection?: DrawingCrop;
  selectedMarkId?: string;
  editingMarkId?: string;
  children?: ReactNode;
  svgChildren?: ReactNode;
  onDoubleClick?: MouseEventHandler<SVGGElement>;
  onPointerDown: PointerEventHandler<SVGSVGElement>;
  onPointerMove: PointerEventHandler<SVGSVGElement>;
  onPointerUp: PointerEventHandler<SVGSVGElement>;
  onPointerCancel: PointerEventHandler<SVGSVGElement>;
};

export function DrawingPreview({ url, previewImage, sourceName, dimensions, marks, crop, cropping, selection, selectedMarkId, editingMarkId, children, svgChildren, onDoubleClick, ...events }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewport = getDrawingViewport(dimensions, cropping ? undefined : crop);
  const selected = selection ? getDrawingViewport(dimensions, selection) : undefined;
  const selectedMark = selectedMarkId ? marks.find((mark) => mark.id === selectedMarkId) : undefined;
  const selectedBounds = selectedMark ? getDrawingMarkBounds(selectedMark, dimensions) : undefined;
  useEffect(() => {
    if (!previewImage) return;
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    context.drawImage(previewImage, 0, 0, dimensions.width, dimensions.height);
  }, [dimensions.height, dimensions.width, previewImage]);
  return <div className="relative w-full touch-none select-none bg-black/30" style={{ aspectRatio: `${viewport.width} / ${viewport.height}` }}>
    {previewImage ? <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" /> : null}
    <svg {...events} className="absolute inset-0 h-full w-full touch-none cursor-crosshair" viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`} aria-label={`图层编辑区域：${sourceName}`} role="img">
      {!previewImage ? <image href={url} width={dimensions.width} height={dimensions.height} /> : null}
      {marks.filter((mark) => mark.id !== editingMarkId).map((mark) => renderMark(mark, dimensions.width, dimensions.height, mark.tool === 'text' ? onDoubleClick : undefined))}
      {selectedMark && selectedBounds ? <rect x={selectedBounds.x} y={selectedBounds.y} width={Math.max(4, selectedBounds.width)} height={Math.max(4, selectedBounds.height)} fill="none" stroke="white" strokeWidth={1} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" pointerEvents="none" /> : null}
      {selectedMark?.tool === 'text' && selectedBounds ? [[selectedBounds.x, selectedBounds.y], [selectedBounds.x + selectedBounds.width, selectedBounds.y],
        [selectedBounds.x + selectedBounds.width, selectedBounds.y + selectedBounds.height], [selectedBounds.x, selectedBounds.y + selectedBounds.height]].map(([x, y], index) => (
        <circle key={index} data-text-resize={index} data-text-mark-id={selectedMark.id} cx={x} cy={y} r={2} fill="white" stroke={selectedMark.color}
          strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      )) : null}
      {cropping && selected ? <g pointerEvents="none">
        <path d={`M0 0H${dimensions.width}V${dimensions.height}H0Z M${selected.x} ${selected.y}H${selected.x + selected.width}V${selected.y + selected.height}H${selected.x}Z`} fill="rgba(0,0,0,.6)" fillRule="evenodd" />
        <rect x={selected.x} y={selected.y} width={selected.width} height={selected.height} fill="none" stroke="white" strokeWidth={1.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
      </g> : null}
      {svgChildren}
    </svg>
    {children}
  </div>;
}
