'use client';

import { NodeToolbar, Position, useReactFlow } from '@xyflow/react';
import { LoaderCircle } from 'lucide-react';
import { useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { getDrawingViewport } from '@/features/layer-editing/drawing';
import { drawImageCrop, fullImageCrop, getCenteredImageCrop, moveImageCrop, resizeImageCrop, type CropHandle } from '@/features/layer-editing/image-crop';
import { createImageCropMaterial } from '@/features/layer-editing/image-crop-workflow';
import { useImageEditPreview } from '@/features/layer-editing/use-image-edit-preview';
import type { DrawingCrop, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { WorkflowNodeActionContext } from '../shared/WorkflowNodeActions';

const ratios = [[21, 9], [16, 9], [4, 3], [1, 1], [3, 4], [9, 16]] as const;
const handles = [
  { x: -1, y: -1, cursor: 'nwse-resize' }, { x: 0, y: -1, cursor: 'ns-resize' }, { x: 1, y: -1, cursor: 'nesw-resize' },
  { x: -1, y: 0, cursor: 'ew-resize' }, { x: 1, y: 0, cursor: 'ew-resize' },
  { x: -1, y: 1, cursor: 'nesw-resize' }, { x: 0, y: 1, cursor: 'ns-resize' }, { x: 1, y: 1, cursor: 'nwse-resize' },
] as const;

type Point = { x: number; y: number };
type CropGesture = { pointerId: number; start: Point; before: DrawingCrop; action: 'draw' | 'move' | CropHandle };
const buttonClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs text-ink hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-45';

export function ImageCropEditor({ id, media, onClose }: { id: string; media: WorkflowMediaAsset; onClose: () => void }) {
  const flow = useReactFlow<WorkflowNode>();
  const actions = useContext(WorkflowNodeActionContext);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<CropGesture | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const [originalViewport] = useState(() => flow.getViewport());
  const { previewUrl, dimensions, originalDimensions, onPreviewLoad, loadOriginal } = useImageEditPreview(media);
  const [selection, setSelection] = useState(fullImageCrop);
  const [aspectRatio, setAspectRatio] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ratio = aspectRatio && dimensions ? aspectRatio * dimensions.height / dimensions.width : undefined;
  const valid = Boolean(dimensions && selection.width * dimensions.width >= 1 && selection.height * dimensions.height >= 1);
  const pixels = valid && originalDimensions ? getDrawingViewport(originalDimensions, selection) : undefined;

  const handlePreviewLoad = (image: HTMLImageElement) => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) {
      setError('无法初始化画布，请刷新页面后重试。');
      return;
    }
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    context.drawImage(image, 0, 0);
    onPreviewLoad(image);
  };

  useEffect(() => () => inFlight.current?.abort(), []);
  useEffect(() => {
    previewRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!dimensions) return;
    const fitCrop = () => {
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
    const frame = requestAnimationFrame(fitCrop);
    window.addEventListener('resize', fitCrop);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', fitCrop);
    };
  }, [dimensions, flow]);

  const chooseRatio = (aspect: number | undefined) => {
    if (!dimensions || busy || gesture.current) return;
    setAspectRatio(aspect);
    if (aspect) setSelection(getCenteredImageCrop(aspect * dimensions.height / dimensions.width));
  };

  const pointFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
  };

  const startCropGesture = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !dimensions || busy || gesture.current) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const target = event.target instanceof Element ? event.target : null;
    const index = target?.closest<HTMLElement>('[data-crop-handle]')?.dataset.cropHandle;
    const canMove = selection.width < 1 || selection.height < 1;
    const action = index !== undefined ? handles[Number(index)] : canMove && target?.closest('[data-crop-selection]') ? 'move' : 'draw';
    gesture.current = { pointerId: event.pointerId, start: pointFromPointer(event), before: selection, action };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const updateCropGesture = (event: PointerEvent<HTMLDivElement>, finish = false) => {
    const active = gesture.current;
    if (!dimensions || active?.pointerId !== event.pointerId) return;
    const { start, before, action } = active;
    const point = pointFromPointer(event);
    const delta = { x: point.x - start.x, y: point.y - start.y };
    const next = action === 'draw' ? drawImageCrop(start, point, ratio)
      : action === 'move' ? moveImageCrop(before, delta) : resizeImageCrop(before, action, delta, ratio);
    if (finish) gesture.current = null;
    if (next.width * dimensions.width >= 1 && next.height * dimensions.height >= 1) setSelection(next);
  };

  const cancelCropGesture = (event: PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.pointerId !== event.pointerId) return;
    setSelection(gesture.current.before);
    gesture.current = null;
  };

  const cancel = () => {
    inFlight.current?.abort();
    onClose();
    void flow.setViewport(originalViewport, { duration: 220 });
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction || !dimensions || busy || event.target !== previewRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const [x, y] = direction;
    const delta = { x: x * 10 / dimensions.width, y: y * 10 / dimensions.height };
    const next = event.shiftKey ? resizeImageCrop(selection, { x: x ? 1 : 0, y: y ? 1 : 0 }, delta, ratio) : moveImageCrop(selection, delta);
    if (next.width * dimensions.width >= 1 && next.height * dimensions.height >= 1) setSelection(next);
  };

  const confirm = async () => {
    if (!dimensions || !valid || inFlight.current || gesture.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setError('');
    setBusy(true);
    try {
      const image = await loadOriginal();
      const result = await createImageCropMaterial({ id, source: media, image, crop: selection, flow,
        signal: controller.signal, beforeCreate: actions.beforeCreate });
      const parent = flow.getNode(id);
      onClose();
      requestAnimationFrame(() => {
        if (!flow.getNode(result.id)) return;
        actions.onCreated([result.id]);
        void flow.fitView({ nodes: parent ? [parent, result] : [result], padding: 0.24, duration: 320 });
      });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '保存裁剪结果失败，请重试。');
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return <>
    <div ref={previewRef} data-image-tool-preview tabIndex={0} role="group" aria-label="图片裁剪区域"
      className="nodrag nopan nowheel relative cursor-crosshair touch-none select-none overflow-hidden outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-white/60"
      onPointerDown={startCropGesture} onPointerMove={(event) => updateCropGesture(event)} onPointerUp={(event) => updateCropGesture(event, true)}
      onPointerCancel={cancelCropGesture} onLostPointerCapture={cancelCropGesture} onKeyDown={handleKeyDown} onClick={(event) => event.stopPropagation()}>
      <canvas ref={canvasRef} className="pointer-events-none block h-auto w-full" aria-hidden="true" />
      <img src={previewUrl} alt="" draggable={false}
        className="hidden" onLoad={({ currentTarget }) => handlePreviewLoad(currentTarget)}
        onError={() => setError('无法加载预览图，请重新打开裁剪工具。')} />
      {dimensions ? <div data-crop-selection className={`absolute border border-[rgb(255_255_255)] shadow-[0_0_0_9999px_rgb(0_0_0/.58)] ${selection.width < 1 || selection.height < 1 ? 'cursor-move' : 'cursor-crosshair'}`}
        style={{ left: `${selection.x * 100}%`, top: `${selection.y * 100}%`, width: `${selection.width * 100}%`, height: `${selection.height * 100}%` }}>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
          {Array.from({ length: 9 }, (_, i) => <span key={i} className={`${i % 3 < 2 ? 'border-r' : ''} ${i < 6 ? 'border-b' : ''} border-[rgb(255_255_255/.35)]`} />)}
        </div>
        {handles.map(({ x, y, cursor }, index) => <span key={cursor + index} aria-hidden="true" data-crop-handle={index}
          className="absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center"
          style={{ cursor, left: x === -1 ? 2 : x === 1 ? 'calc(100% - 2px)' : '50%', top: y === -1 ? 2 : y === 1 ? 'calc(100% - 2px)' : '50%' }}>
          <span className={`pointer-events-none rounded-[1px] bg-white ${x === 0 ? 'h-[3px] w-3' : y === 0 ? 'h-3 w-[3px]' : 'size-[6px]'}`} />
        </span>)}
      </div> : null}
    </div>
    <NodeToolbar nodeId={id} isVisible position={Position.Bottom} offset={14} align="center" className="nodrag nopan nowheel !z-50 max-w-[calc(100vw-32px)]">
      <div ref={panelRef} role="group" aria-label="裁剪面板"
        className="w-max max-w-[calc(100vw-32px)] rounded-[11px] border border-canvas-border bg-panel p-1.5 shadow-[0_12px_34px_rgb(0_0_0/.4)]"
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onKeyDown={handleKeyDown}>
        <div className="flex flex-wrap items-center justify-center gap-1">
          <div className="flex flex-wrap justify-center gap-0.5" role="group" aria-label="裁剪比例">
            <button type="button" className={`${buttonClass} aria-pressed:bg-white/10`} aria-pressed={!aspectRatio}
              onClick={() => chooseRatio(undefined)} disabled={!dimensions || busy}>自由</button>
            {ratios.map(([w, h]) => <button key={`${w}:${h}`} type="button" className={`${buttonClass} aria-pressed:bg-white/10`}
              aria-pressed={aspectRatio === w / h} onClick={() => chooseRatio(w / h)} disabled={!dimensions || busy}>
              <span aria-hidden="true" className="rounded-[2px] border border-current" style={{ width: Math.min(14, 14 * w / h), height: Math.min(14, 14 * h / w) }} />
              {w}:{h}
            </button>)}
          </div>
          <div className="flex items-center gap-1">
            <button type="button" className={buttonClass} onClick={cancel}>取消</button>
            <button type="button" className={`${buttonClass} min-w-[66px] bg-white !text-black hover:bg-[#dedede]`} disabled={!valid || busy}
              onClick={() => void confirm()}>{busy ? <><LoaderCircle size={13} className="animate-spin" aria-hidden="true" />保存中</> : '确认'}</button>
          </div>
        </div>
        {error ? <p className="px-2 pt-1 text-center text-xs text-danger" role="alert">{error}</p> : null}
        {pixels ? <span className="sr-only" role="status">{pixels.width} × {pixels.height} 像素</span> : null}
      </div>
    </NodeToolbar>
  </>;
}
