'use client';

import { NodeToolbar, Position, useReactFlow } from '@xyflow/react';
import { Brush, Eraser, Lasso, LoaderCircle, Redo2, SquareDashed, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useImageEditPreview } from '@/features/layer-editing/use-image-edit-preview';
import type { WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';

type Point = { x: number; y: number };
type MaskTool = 'brush' | 'eraser' | 'rectangle' | 'lasso';
type MaskStroke = { tool: MaskTool; points: Point[]; size: number };
type Gesture = { pointerId: number; tool: MaskTool; start: Point; points: Point[]; before: MaskStroke[]; size: number };
type Dimensions = { width: number; height: number };

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const buttonClass = 'grid size-9 shrink-0 place-items-center rounded-[9px] text-secondary transition-colors hover:bg-white/[.1] hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/70 disabled:cursor-default disabled:opacity-40';
const selectedButtonClass = 'bg-white/[.14] text-white';
const maskTools: Array<{ id: MaskTool; label: string; Icon: typeof Brush }> = [
  { id: 'brush', label: '画笔', Icon: Brush },
  { id: 'eraser', label: '橡皮擦', Icon: Eraser },
  { id: 'rectangle', label: '框选', Icon: SquareDashed },
  { id: 'lasso', label: '套索框选', Icon: Lasso },
];

function drawMaskStroke(context: CanvasRenderingContext2D, stroke: MaskStroke, dimensions: Dimensions) {
  if (!stroke.points.length) return;

  const [first, ...remaining] = stroke.points;
  const last = remaining.at(-1) ?? first;
  const x = (point: Point) => point.x * dimensions.width;
  const y = (point: Point) => point.y * dimensions.height;
  const lineWidth = Math.max(1, Math.min(dimensions.width, dimensions.height) * stroke.size);
  context.lineWidth = lineWidth;
  context.lineCap = 'round';
  context.lineJoin = 'round';

  if (stroke.tool === 'rectangle') {
    const left = Math.min(x(first), x(last));
    const top = Math.min(y(first), y(last));
    context.fillRect(left, top, Math.max(1, Math.abs(x(last) - x(first))), Math.max(1, Math.abs(y(last) - y(first))));
    return;
  }

  if (stroke.tool === 'lasso') {
    if (stroke.points.length < 3) return;
    context.beginPath();
    context.moveTo(x(first), y(first));
    for (const point of remaining) context.lineTo(x(point), y(point));
    context.closePath();
    context.fill();
    return;
  }

  context.beginPath();
  context.moveTo(x(first), y(first));
  if (remaining.length === 0) {
    context.arc(x(first), y(first), lineWidth / 2, 0, Math.PI * 2);
    context.fill();
    return;
  }
  for (const point of remaining) context.lineTo(x(point), y(point));
  context.stroke();
}

function drawStrokes(context: CanvasRenderingContext2D, dimensions: Dimensions, strokes: MaskStroke[]) {
  context.clearRect(0, 0, dimensions.width, dimensions.height);
  context.fillStyle = '#fff';
  context.strokeStyle = '#fff';
  for (const stroke of strokes) {
    context.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
    drawMaskStroke(context, stroke, dimensions);
  }
  context.globalCompositeOperation = 'source-over';
}

function hasMaskPixels(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context || !canvas.width || !canvas.height) return false;
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let index = 3; index < data.length; index += 4) if (data[index] > 0) return true;
  return false;
}

function getCheckerPattern(context: CanvasRenderingContext2D) {
  const tile = document.createElement('canvas');
  tile.width = 24;
  tile.height = 24;
  const tileContext = tile.getContext('2d');
  if (!tileContext) return null;
  tileContext.fillStyle = '#cfe1ff';
  tileContext.fillRect(0, 0, 12, 12);
  tileContext.fillRect(12, 12, 12, 12);
  tileContext.fillStyle = '#729fe0';
  tileContext.fillRect(12, 0, 12, 12);
  tileContext.fillRect(0, 12, 12, 12);
  return context.createPattern(tile, 'repeat');
}

function renderMaskOverlay(
  overlay: HTMLCanvasElement,
  committedMask: HTMLCanvasElement,
  activeMask: HTMLCanvasElement,
  dimensions: Dimensions,
  patternRef: { current: CanvasPattern | null },
  previewStroke?: MaskStroke,
) {
  const overlayContext = overlay.getContext('2d');
  const activeMaskContext = activeMask.getContext('2d');
  if (!overlayContext || !activeMaskContext) return;
  if (overlay.width !== dimensions.width || overlay.height !== dimensions.height) {
    overlay.width = dimensions.width;
    overlay.height = dimensions.height;
    committedMask.width = dimensions.width;
    committedMask.height = dimensions.height;
    activeMask.width = dimensions.width;
    activeMask.height = dimensions.height;
  }

  activeMaskContext.clearRect(0, 0, dimensions.width, dimensions.height);
  activeMaskContext.drawImage(committedMask, 0, 0);
  if (previewStroke) {
    activeMaskContext.fillStyle = '#fff';
    activeMaskContext.strokeStyle = '#fff';
    activeMaskContext.globalCompositeOperation = previewStroke.tool === 'eraser' ? 'destination-out' : 'source-over';
    drawMaskStroke(activeMaskContext, previewStroke, dimensions);
    activeMaskContext.globalCompositeOperation = 'source-over';
  }

  const pattern = patternRef.current ?? getCheckerPattern(overlayContext);
  patternRef.current = pattern;
  overlayContext.clearRect(0, 0, dimensions.width, dimensions.height);
  if (!pattern) return;
  overlayContext.globalAlpha = 0.52;
  overlayContext.fillStyle = pattern;
  overlayContext.fillRect(0, 0, dimensions.width, dimensions.height);
  overlayContext.globalAlpha = 1;
  overlayContext.globalCompositeOperation = 'destination-in';
  overlayContext.drawImage(activeMask, 0, 0);
  overlayContext.globalCompositeOperation = 'source-over';
}

export function ImageEraseEditor({ id, media, onClose }: { id: string; media: WorkflowMediaAsset; onClose: () => void }) {
  const flow = useReactFlow<WorkflowNode>();
  const previewRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const committedMaskRef = useRef<HTMLCanvasElement | null>(null);
  const activeMaskRef = useRef<HTMLCanvasElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const renderFrameRef = useRef<number | null>(null);
  const checkerPatternRef = useRef<CanvasPattern | null>(null);
  const pendingPreviewRef = useRef<MaskStroke | null>(null);
  const strokesRef = useRef<MaskStroke[]>([]);
  const undoStackRef = useRef<MaskStroke[][]>([]);
  const redoStackRef = useRef<MaskStroke[][]>([]);
  const requestRef = useRef<AbortController | null>(null);
  const handleKeysRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const [originalViewport] = useState(() => flow.getViewport());
  const { previewUrl, dimensions, onPreviewLoad } = useImageEditPreview(media, { preloadOriginal: false });
  const [activeTool, setActiveTool] = useState<MaskTool>('brush');
  const [brushSize, setBrushSize] = useState(8);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const [hasSelection, setHasSelection] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const createCanvas = (width: number, height: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  };

  const ensureMaskCanvases = (size: Dimensions) => {
    const committedMask = committedMaskRef.current ?? createCanvas(size.width, size.height);
    const activeMask = activeMaskRef.current ?? createCanvas(size.width, size.height);
    if (committedMask.width !== size.width || committedMask.height !== size.height) {
      committedMask.width = size.width;
      committedMask.height = size.height;
    }
    if (activeMask.width !== size.width || activeMask.height !== size.height) {
      activeMask.width = size.width;
      activeMask.height = size.height;
    }
    committedMaskRef.current = committedMask;
    activeMaskRef.current = activeMask;
    return committedMask;
  };

  const drawCommittedMask = (nextStrokes: MaskStroke[]) => {
    if (!dimensions) return;
    strokesRef.current = nextStrokes;
    const committedMask = ensureMaskCanvases(dimensions);
    const context = committedMask.getContext('2d');
    if (!context) return;
    drawStrokes(context, dimensions, nextStrokes);
    setHasSelection(hasMaskPixels(committedMask));
    queueRender();
  };

  const queueRender = (previewStroke?: MaskStroke) => {
    if (!dimensions || !overlayRef.current) return;
    pendingPreviewRef.current = previewStroke ?? null;
    if (renderFrameRef.current !== null) return;
    renderFrameRef.current = requestAnimationFrame(() => {
      renderFrameRef.current = null;
      const overlay = overlayRef.current;
      const committedMask = committedMaskRef.current;
      const activeMask = activeMaskRef.current;
      if (!overlay || !committedMask || !activeMask) return;
      renderMaskOverlay(overlay, committedMask, activeMask, dimensions, checkerPatternRef, pendingPreviewRef.current ?? undefined);
    });
  };

  const undo = () => {
    if (gestureRef.current || busy) return;
    const previous = undoStackRef.current.pop();
    if (!previous) return;
    redoStackRef.current.push(strokesRef.current);
    drawCommittedMask(previous);
    setHistoryState({ canUndo: undoStackRef.current.length > 0, canRedo: true });
  };

  const redo = () => {
    if (gestureRef.current || busy) return;
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(strokesRef.current);
    drawCommittedMask(next);
    setHistoryState({ canUndo: true, canRedo: redoStackRef.current.length > 0 });
  };

  const cancel = () => {
    requestRef.current?.abort();
    onClose();
    void flow.setViewport(originalViewport, { duration: 220 });
  };

  useEffect(() => () => {
    requestRef.current?.abort();
    if (renderFrameRef.current !== null) cancelAnimationFrame(renderFrameRef.current);
  }, []);

  useEffect(() => {
    previewRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!dimensions || !overlayRef.current) return;
    const committedMask = ensureMaskCanvases(dimensions);
    const context = committedMask.getContext('2d');
    if (!context) return;
    drawStrokes(context, dimensions, strokesRef.current);
    queueRender();

    const fitEditor = () => {
      const preview = previewRef.current;
      const root = preview?.closest('.react-flow');
      const panel = panelRef.current;
      if (!preview || !root || !panel) return;
      const overlay = (side: string) => root.closest('main')?.querySelector(`[data-canvas-overlay="${side}"]`)?.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const left = Math.max(rootRect.left + 24, (overlay('left')?.right ?? rootRect.left) + 16);
      const right = Math.min(rootRect.right - 24, (overlay('right')?.left ?? rootRect.right) - 16);
      const top = Math.max(rootRect.top + 52, (overlay('top')?.bottom ?? rootRect.top) + 32);
      const bottom = Math.min(rootRect.bottom - 58, (overlay('bottom')?.top ?? rootRect.bottom) - 20);
      if (right <= left || bottom <= top) return;
      panel.style.maxWidth = `${right - left}px`;
      const availableHeight = Math.max(32, bottom - top - panel.getBoundingClientRect().height - 16);
      const rect = preview.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const viewport = flow.getViewport();
      const zoom = Math.min(2, viewport.zoom * Math.min((right - left) / rect.width, availableHeight / rect.height));
      const center = flow.screenToFlowPosition({ x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 }, { snapToGrid: false });
      void flow.setViewport({ zoom, x: (left + right) / 2 - rootRect.left - center.x * zoom,
        y: top + availableHeight / 2 - rootRect.top - center.y * zoom }, { duration: 280 });
    };
    const frame = requestAnimationFrame(fitEditor);
    window.addEventListener('resize', fitEditor);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', fitEditor);
    };
  }, [dimensions, flow]);

  const getPoint = (event: ReactPointerEvent<HTMLDivElement>): Point => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dimensions || busy || event.button !== 0 || gestureRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    previewRef.current?.focus({ preventScroll: true });
    const point = getPoint(event);
    gestureRef.current = { pointerId: event.pointerId, tool: activeTool, start: point, points: [point],
      before: strokesRef.current, size: brushSize / 100 };
    event.currentTarget.setPointerCapture(event.pointerId);
    queueRender(gestureRef.current);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    event.preventDefault();
    const point = getPoint(event);
    const previous = gesture.points.at(-1);
    if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) > 0.001) gesture.points.push(point);
    queueRender(gesture);
  };

  const finishGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const end = getPoint(event);
    const last = gesture.points.at(-1);
    if (!last || Math.hypot(end.x - last.x, end.y - last.y) > 0.0005) gesture.points.push(end);
    gestureRef.current = null;
    const stroke: MaskStroke = { tool: gesture.tool, points: gesture.points, size: gesture.size };
    const distance = Math.hypot(end.x - gesture.start.x, end.y - gesture.start.y);
    if ((stroke.tool === 'rectangle' && distance < 0.002) || (stroke.tool === 'lasso' && stroke.points.length < 3)) {
      queueRender();
      return;
    }
    undoStackRef.current.push(gesture.before);
    if (undoStackRef.current.length > 100) undoStackRef.current.shift();
    redoStackRef.current = [];
    drawCommittedMask([...gesture.before, stroke]);
    setHistoryState({ canUndo: true, canRedo: false });
  };

  const cancelGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    queueRender();
  };

  const generate = async () => {
    if (!dimensions || !hasSelection || gestureRef.current || busy || requestRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/image/erase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: { name: media.name, mimeType: media.mimeType, url: media.storageUrl || media.url },
          mask: { coordinateSpace: 'normalized', width: dimensions.width, height: dimensions.height, strokes: strokesRef.current },
        }),
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error || '消除生成失败，请重试。');
      throw new Error(payload?.error || '消除生成接口尚未返回结果。');
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '消除生成失败，请重试。');
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
      setBusy(false);
    }
  };

  handleKeysRef.current = (event) => {
    const path = event.composedPath();
    const insideEditor = (previewRef.current && path.includes(previewRef.current)) || (panelRef.current && path.includes(panelRef.current));
    if (!insideEditor && event.key !== 'Escape') return;
    const target = event.target;
    const editable = target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement);
    if (editable && event.key !== 'Escape') return;
    const modifier = event.metaKey || event.ctrlKey;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    } else if (modifier && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.shiftKey) redo();
      else undo();
    } else if (modifier && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      event.stopImmediatePropagation();
      redo();
    }
  };

  useEffect(() => {
    const handleKeys = (event: KeyboardEvent) => handleKeysRef.current(event);
    window.addEventListener('keydown', handleKeys, true);
    return () => window.removeEventListener('keydown', handleKeys, true);
  }, []);

  const previewStyle = dimensions ? { aspectRatio: `${dimensions.width} / ${dimensions.height}` } : undefined;

  return <>
    <div ref={previewRef} data-image-tool-preview tabIndex={0} role="group" aria-label="消除笔选区画布"
      className="nodrag nopan nowheel relative w-full touch-none select-none overflow-hidden bg-black/30 outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-white/60"
      style={previewStyle} onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={finishGesture}
      onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture} onClick={(event) => event.stopPropagation()}>
      <img src={previewUrl} alt="" draggable={false} className="pointer-events-none absolute inset-0 size-full object-contain"
        onLoad={({ currentTarget }) => onPreviewLoad(currentTarget)} onError={() => setError('无法加载预览图，请重新打开消除笔。')} />
      {dimensions ? <canvas ref={overlayRef} width={dimensions.width} height={dimensions.height}
        className="pointer-events-none absolute inset-0 size-full" aria-hidden="true" /> : null}
    </div>
    <NodeToolbar nodeId={id} isVisible position={Position.Bottom} offset={14} align="center" className="nodrag nopan nowheel !z-50 max-w-[calc(100vw-32px)]">
      <div ref={panelRef} data-node-config-panel role="group" aria-label="消除笔工具栏"
        className="flex w-max max-w-[calc(100vw-32px)] flex-wrap items-center justify-center gap-1.5 rounded-[14px] border border-[#303033] bg-[#1d1d1f]/95 p-1.5 shadow-[0_12px_34px_rgba(0,0,0,.46)] backdrop-blur-xl"
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        <div role="group" aria-label="选择消除工具" className="flex shrink-0 items-center gap-0.5 rounded-[10px] bg-white/[.035] p-0.5">
          {maskTools.map(({ id: tool, label, Icon }) => <button key={tool} type="button" aria-label={label} aria-pressed={activeTool === tool}
            title={label} disabled={busy} onClick={() => setActiveTool(tool)}
            className={`${buttonClass} ${activeTool === tool ? selectedButtonClass : ''}`}>
            <Icon size={18} strokeWidth={2} aria-hidden="true" />
          </button>)}
        </div>
        <label className="flex min-w-[150px] flex-1 items-center gap-2 border-r border-white/[.1] px-2.5 text-[11px] text-secondary sm:min-w-[170px]">
          <span className="shrink-0">大小</span>
          <input type="range" min="2" max="30" step="1" value={brushSize} disabled={busy} aria-label="画笔大小"
            onChange={(event) => setBrushSize(Number(event.target.value))} className="min-w-12 flex-1 accent-white" />
          <output className="w-8 shrink-0 text-right tabular-nums text-ink">{brushSize}%</output>
        </label>
        <div role="group" aria-label="历史操作" className="flex shrink-0 items-center gap-0.5">
          <button type="button" className={buttonClass} aria-label="后退" title="后退（⌘Z）" disabled={!historyState.canUndo || busy}
            onClick={undo}><Undo2 size={17} aria-hidden="true" /></button>
          <button type="button" className={buttonClass} aria-label="前进" title="前进（⌘⇧Z）" disabled={!historyState.canRedo || busy}
            onClick={redo}><Redo2 size={17} aria-hidden="true" /></button>
        </div>
        <button type="button" className="grid size-9 shrink-0 place-items-center rounded-[9px] text-secondary transition-colors hover:bg-white/[.1] hover:text-white focus-visible:outline-2 focus-visible:outline-white/70 disabled:opacity-40"
          aria-label="关闭消除笔" title="关闭" disabled={busy} onClick={cancel}><X size={17} aria-hidden="true" /></button>
        <button type="button" disabled={!hasSelection || busy || !dimensions} onClick={() => void generate()}
          className="inline-flex h-9 min-w-[92px] shrink-0 items-center justify-center gap-1.5 rounded-[10px] bg-white/[.14] px-3 text-[13px] font-medium text-white transition-colors hover:bg-white/[.21] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-40">
          {busy ? <><LoaderCircle size={15} className="animate-spin" aria-hidden="true" />生成中</> : '生成'}
        </button>
      </div>
      {error ? <p className="mx-auto mt-2 max-w-[calc(100vw-32px)] rounded-lg border border-white/[.12] bg-panel px-3 py-2 text-center text-xs text-secondary" role="alert">{error}</p> : null}
    </NodeToolbar>
  </>;
}
