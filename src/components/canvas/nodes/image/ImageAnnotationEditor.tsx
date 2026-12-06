'use client';

import { NodeToolbar, Position, useReactFlow } from '@xyflow/react';
import { ArrowUpRight, Circle, Eraser, LoaderCircle, Pencil, RectangleHorizontal, Redo2, Type, Undo2, X } from 'lucide-react';
import { useContext, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { DrawingPreview } from '@/components/canvas/nodes/draw/DrawingPreview';
import { drawingFontFamily, getDrawingMarkBounds, getDrawingTextBounds, getDrawingTextSize } from '@/features/layer-editing/drawing';
import { createImageAnnotationMaterial } from '@/features/layer-editing/image-crop-workflow';
import { useImageEditPreview } from '@/features/layer-editing/use-image-edit-preview';
import type { DrawingMark, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { WorkflowNodeActionContext } from '../shared/WorkflowNodeActions';

type AnnotationTool = DrawingMark['tool'] | 'eraser';
type Point = DrawingMark['points'][number];
type TextDraft = { point: Point; value: string; color: string; fontSize: number; markId?: string };
type Gesture = { pointerId: number; start: Point; before: DrawingMark[]; markId: string; mode: 'draw' | 'move' | 'resize-text'; changed: boolean; anchor?: Point; handleIndex?: number; startDistance?: number; startFontSize?: number };

const tools: Array<{ id: AnnotationTool; label: string; Icon: typeof RectangleHorizontal }> = [
  { id: 'rectangle', label: '方框', Icon: RectangleHorizontal },
  { id: 'circle', label: '圆圈', Icon: Circle },
  { id: 'arrow', label: '箭头', Icon: ArrowUpRight },
  { id: 'brush', label: '画笔', Icon: Pencil },
  { id: 'text', label: '文字', Icon: Type },
  { id: 'eraser', label: '橡皮', Icon: Eraser },
];

const colors = [
  { label: '红色', value: '#ff375f' },
  { label: '黄色', value: '#ffd60a' },
  { label: '绿色', value: '#30d158' },
  { label: '蓝色', value: '#0a84ff' },
  { label: '黑色', value: '#000000' },
  { label: '白色', value: '#ffffff' },
];

const buttonClass = 'grid size-9 shrink-0 place-items-center rounded-[8px] text-secondary transition-colors hover:bg-white/[.1] hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/70 disabled:cursor-default disabled:opacity-40';
const selectedButtonClass = 'bg-white/[.14] text-white';
const clamp = (value: number) => Math.max(0, Math.min(1, value));

export function ImageAnnotationEditor({ id, media, onClose }: { id: string; media: WorkflowMediaAsset; onClose: () => void }) {
  const flow = useReactFlow<WorkflowNode>();
  const actions = useContext(WorkflowNodeActionContext);
  const imageRef = useRef<HTMLImageElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const lastTextClick = useRef<{ markId: string; time: number } | undefined>(undefined);
  const marksRef = useRef<DrawingMark[]>([]);
  const undoStack = useRef<DrawingMark[][]>([]);
  const redoStack = useRef<DrawingMark[][]>([]);
  const inFlight = useRef<AbortController | null>(null);
  const [originalViewport] = useState(() => flow.getViewport());
  const { previewUrl, dimensions, originalDimensions, onPreviewLoad, loadOriginal } = useImageEditPreview(media);
  const [marks, setMarks] = useState<DrawingMark[]>([]);
  const [selectedMarkId, setSelectedMarkId] = useState<string | undefined>();
  const [activeTool, setActiveTool] = useState<AnnotationTool>('rectangle');
  const [brushColor, setBrushColor] = useState(colors[0].value);
  const [textColor, setTextColor] = useState(colors[0].value);
  const [strokeWidth, setStrokeWidth] = useState(0.008);
  const [fontSize, setFontSize] = useState('100');
  const [textDraft, setTextDraft] = useState<TextDraft>();
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyboardActions = useRef({ cancel: () => {}, removeSelected: () => {}, undo: () => {}, redo: () => {} });
  const textDraftRef = useRef(textDraft);
  const commitTextRef = useRef<() => void>(() => {});
  const currentColor = activeTool === 'text' ? textColor : brushColor;

  useEffect(() => () => inFlight.current?.abort(), []);
  useEffect(() => {
    if (textDraft) requestAnimationFrame(() => textRef.current?.focus({ preventScroll: true }));
  }, [textDraft]);
  useEffect(() => {
    previewRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!dimensions) return;
    const fitAnnotation = () => {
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
    const frame = requestAnimationFrame(fitAnnotation);
    window.addEventListener('resize', fitAnnotation);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', fitAnnotation);
    };
  }, [dimensions, flow]);

  const updateMarks = (next: DrawingMark[]) => {
    marksRef.current = next;
    setMarks(next);
    if (selectedMarkId && !next.some((mark) => mark.id === selectedMarkId)) setSelectedMarkId(undefined);
  };

  const recordChange = (before: DrawingMark[]) => {
    if (before === marksRef.current) return;
    undoStack.current.push(before);
    if (undoStack.current.length > 100) undoStack.current.shift();
    redoStack.current = [];
    setHistoryState({ canUndo: true, canRedo: false });
  };

  const removeMark = (markId: string) => {
    const before = marksRef.current;
    const next = before.filter((mark) => mark.id !== markId);
    if (next.length === before.length) return;
    updateMarks(next);
    setSelectedMarkId(undefined);
    recordChange(before);
  };

  const undo = () => {
    const previous = undoStack.current.pop();
    if (!previous) return;
    redoStack.current.push(marksRef.current);
    updateMarks(previous);
    setSelectedMarkId(undefined);
    setHistoryState({ canUndo: undoStack.current.length > 0, canRedo: true });
  };

  const redo = () => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push(marksRef.current);
    updateMarks(next);
    setSelectedMarkId(undefined);
    setHistoryState({ canUndo: true, canRedo: redoStack.current.length > 0 });
  };

  const getPoint = (event: PointerEvent<SVGSVGElement>): Point => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) };
  };

  const clampTextPoint = (point: Point, text: string, size: number): Point => {
    if (!dimensions) return point;
    const bounds = getDrawingTextBounds(text, size);
    return { x: Math.min(point.x, Math.max(0, 1 - bounds.width / dimensions.width)),
      y: Math.min(point.y, Math.max(0, 1 - bounds.height / dimensions.height)) };
  };

  const getTextAnchor = (mark: DrawingMark, handleIndex: number): Point | undefined => {
    if (!dimensions) return undefined;
    const bounds = getDrawingMarkBounds(mark, dimensions);
    if (!bounds) return undefined;
    const anchors = [
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
      { x: bounds.x, y: bounds.y + bounds.height },
      { x: bounds.x, y: bounds.y },
      { x: bounds.x + bounds.width, y: bounds.y },
    ];
    const anchor = anchors[handleIndex];
    return anchor ? { x: anchor.x / dimensions.width, y: anchor.y / dimensions.height } : undefined;
  };

  const updateGesture = (event: PointerEvent<SVGSVGElement>, finish = false) => {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const point = getPoint(event);
    const delta = { x: point.x - active.start.x, y: point.y - active.start.y };
    if (active.mode === 'draw') {
      updateMarks(marksRef.current.map((mark) => mark.id !== active.markId ? mark : {
        ...mark,
        points: mark.tool === 'brush' ? [...(marksRef.current.find((item) => item.id === active.markId)?.points ?? []), point] : [active.start, point],
      }));
      active.changed = true;
    } else if (active.mode === 'resize-text' && active.anchor && active.startDistance && active.startFontSize && dimensions && originalDimensions) {
      const distance = Math.hypot((point.x - active.anchor.x) * dimensions.width, (point.y - active.anchor.y) * dimensions.height);
      const mark = active.before.find((item) => item.id === active.markId);
      if (!mark) return;
      const handleIndex = active.handleIndex ?? 2;
      const unitBounds = getDrawingTextBounds(mark.text ?? '', 1);
      const maxWidth = (handleIndex === 0 || handleIndex === 3 ? active.anchor.x : 1 - active.anchor.x) * dimensions.width;
      const maxHeight = (handleIndex === 0 || handleIndex === 1 ? active.anchor.y : 1 - active.anchor.y) * dimensions.height;
      const previewToOriginal = Math.min(originalDimensions.width, originalDimensions.height) / Math.min(dimensions.width, dimensions.height);
      const maxFontSize = Math.min(400 * previewToOriginal, maxWidth / unitBounds.width, maxHeight / unitBounds.height);
      const minimumFontSize = Math.min(8 * previewToOriginal, maxFontSize);
      const fontSize = Math.max(minimumFontSize, Math.min(maxFontSize, active.startFontSize * distance / active.startDistance));
      if (Math.abs(fontSize - active.startFontSize) > 0.5) active.changed = true;
      setFontSize(String(Math.round(fontSize * previewToOriginal)));
      const textBounds = getDrawingTextBounds(mark.text ?? '', fontSize);
      const origin = {
        x: handleIndex === 0 || handleIndex === 3 ? active.anchor.x - textBounds.width / dimensions.width : active.anchor.x,
        y: handleIndex === 0 || handleIndex === 1 ? active.anchor.y - textBounds.height / dimensions.height : active.anchor.y,
      };
      updateMarks(marksRef.current.map((item) => item.id === active.markId
        ? { ...item, fontSize: fontSize / Math.min(dimensions.width, dimensions.height), points: [origin] } : item));
    } else if (Math.abs(delta.x) + Math.abs(delta.y) > 0.0005) {
      active.changed = true;
      const originalMark = active.before.find((mark) => mark.id === active.markId);
      if (originalMark) updateMarks(marksRef.current.map((mark) => mark.id !== active.markId ? mark : {
        ...mark,
        points: originalMark.tool === 'text'
          ? [clampTextPoint({ x: clamp(originalMark.points[0].x + delta.x), y: clamp(originalMark.points[0].y + delta.y) },
            originalMark.text ?? '', getDrawingTextSize(originalMark, dimensions!))]
          : originalMark.points.map((start) => ({ x: clamp(start.x + delta.x), y: clamp(start.y + delta.y) })),
      }));
    }
    if (finish) {
      gesture.current = null;
      if (active.mode === 'draw' || active.changed) recordChange(active.before);
    }
  };

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (!dimensions || busy || event.button !== 0 || gesture.current) return;
    previewRef.current?.focus({ preventScroll: true });
    const target = event.target instanceof Element ? event.target : null;
    const textHandle = target?.closest<SVGCircleElement>('[data-text-resize]');
    if (textHandle) {
      const mark = marksRef.current.find((item) => item.id === textHandle.dataset.textMarkId && item.tool === 'text');
      const anchor = mark ? getTextAnchor(mark, Number(textHandle.dataset.textResize)) : undefined;
      if (!mark || !anchor || !dimensions || !originalDimensions) return;
      const start = getPoint(event);
      const handleIndex = Number(textHandle.dataset.textResize);
      const bounds = getDrawingMarkBounds(mark, dimensions);
      if (!bounds) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedMarkId(mark.id);
      gesture.current = { pointerId: event.pointerId, start, before: marksRef.current, markId: mark.id, mode: 'resize-text', changed: false,
        anchor, handleIndex, startDistance: Math.max(0.001, Math.hypot(bounds.width, bounds.height)), startFontSize: getDrawingTextSize(mark, dimensions) };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    const hitMarkId = target?.closest<SVGElement>('[data-drawing-mark-id]')?.dataset.drawingMarkId;
    const hitMark = marksRef.current.find((mark) => mark.id === hitMarkId);
    if (hitMarkId && hitMark?.tool === 'text' && activeTool !== 'eraser') {
      const previousClick = lastTextClick.current;
      lastTextClick.current = { markId: hitMarkId, time: event.timeStamp };
      if (previousClick?.markId === hitMarkId && event.timeStamp - previousClick.time < 400) {
        event.preventDefault();
        event.stopPropagation();
        lastTextClick.current = undefined;
        beginTextEdit(hitMark);
        return;
      }
    } else {
      lastTextClick.current = undefined;
    }
    if (activeTool === 'eraser') {
      event.preventDefault();
      event.stopPropagation();
      if (hitMarkId) removeMark(hitMarkId);
      return;
    }
    if (hitMarkId && (activeTool !== 'text' || hitMark?.tool === 'text')) {
      event.preventDefault();
      event.stopPropagation();
      setSelectedMarkId(hitMarkId);
      const before = marksRef.current;
      gesture.current = { pointerId: event.pointerId, start: getPoint(event), before, markId: hitMarkId, mode: 'move', changed: false };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }

    const point = getPoint(event);
    if (activeTool === 'text') {
      if (!originalDimensions) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedMarkId(undefined);
      const parsedFontSize = Number(fontSize);
      const sourceFontSize = Math.max(8, Math.min(400, Number.isFinite(parsedFontSize) && parsedFontSize > 0 ? parsedFontSize : 100));
      const nextFontSize = sourceFontSize * Math.min(dimensions.width, dimensions.height)
        / Math.min(originalDimensions.width, originalDimensions.height);
      const editorBounds = getDrawingTextBounds(' ', nextFontSize);
      setTextDraft({ point: { x: Math.min(point.x, Math.max(0, 1 - Math.max(nextFontSize * 1.5, editorBounds.width + 4) / dimensions.width)),
        y: Math.min(point.y, Math.max(0, 1 - Math.max(nextFontSize * 1.35, editorBounds.height + 2) / dimensions.height)) },
        value: '', color: textColor, fontSize: nextFontSize });
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setSelectedMarkId(undefined);
    const before = marksRef.current;
    const markId = `annotation-${crypto.randomUUID()}`;
    const mark: DrawingMark = { id: markId, tool: activeTool, color: brushColor, width: strokeWidth, points: [point] };
    updateMarks([...before, mark]);
    setSelectedMarkId(markId);
    gesture.current = { pointerId: event.pointerId, start: point, before, markId, mode: 'draw', changed: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const cancelGesture = (event: PointerEvent<SVGSVGElement>) => {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    gesture.current = null;
    updateMarks(active.before);
  };

  const commitText = () => {
    const draft = textDraft;
    const text = draft?.value.trim();
    if (!draft) return;
    if (!text || !dimensions || !originalDimensions) {
      setTextDraft(undefined);
      if (draft.markId) setSelectedMarkId(draft.markId);
      return;
    }
    const before = marksRef.current;
    const mark = draft.markId ? {
      ...before.find((item) => item.id === draft.markId)!, color: draft.color, text, points: [draft.point],
      fontSize: draft.fontSize / Math.min(dimensions.width, dimensions.height),
    } : { id: `annotation-${crypto.randomUUID()}`, tool: 'text' as const, color: draft.color, width: strokeWidth,
      points: [draft.point], text, fontSize: draft.fontSize / Math.min(dimensions.width, dimensions.height) };
    updateMarks(draft.markId ? before.map((item) => item.id === mark.id ? mark : item) : [...before, mark]);
    setSelectedMarkId(mark.id);
    setTextDraft(undefined);
    recordChange(before);
  };

  const beginTextEdit = (mark: DrawingMark) => {
    if (!dimensions || !originalDimensions || mark.tool !== 'text') return;
    setActiveTool('text');
    setSelectedMarkId(mark.id);
    const size = getDrawingTextSize(mark, dimensions);
    const point = clampTextPoint(mark.points[0], mark.text ?? '', size);
    setTextColor(mark.color);
    setFontSize(String(Math.round(size * Math.min(originalDimensions.width, originalDimensions.height)
      / Math.min(dimensions.width, dimensions.height))));
    setTextDraft({ point, value: mark.text ?? '', markId: mark.id, color: mark.color, fontSize: size });
  };

  const handleDoubleClick = (event: MouseEvent<SVGGElement>) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const markId = event.target.closest<SVGElement>('[data-drawing-mark-id]')?.dataset.drawingMarkId;
    const mark = marksRef.current.find((item) => item.id === markId);
    if (!mark || mark.tool !== 'text') return;
    event.preventDefault();
    event.stopPropagation();
    beginTextEdit(mark);
  };

  const cancel = () => {
    inFlight.current?.abort();
    onClose();
    void flow.setViewport(originalViewport, { duration: 220 });
  };

  const confirm = async () => {
    if (!imageRef.current || !dimensions || !marksRef.current.length || inFlight.current || gesture.current || textDraft) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setError('');
    setBusy(true);
    try {
      const image = await loadOriginal();
      const result = await createImageAnnotationMaterial({ id, source: media, image, marks: marksRef.current, flow,
        signal: controller.signal, beforeCreate: actions.beforeCreate });
      const parent = flow.getNode(id);
      onClose();
      requestAnimationFrame(() => {
        if (!flow.getNode(result.id)) return;
        actions.onCreated([result.id]);
        void flow.fitView({ nodes: parent ? [parent, result] : [result], padding: 0.24, duration: 320 });
      });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '保存标注结果失败，请重试。');
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const selectedColor = activeTool === 'text' ? textColor : brushColor;
  const setSelectedColor = activeTool === 'text' ? setTextColor : setBrushColor;
  const selectTool = (tool: AnnotationTool) => {
    if (tool === 'text' && !originalDimensions) {
      void loadOriginal().then(() => setActiveTool(tool)).catch((cause: unknown) => {
        if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError('读取原图失败，请重试后添加文字。');
      });
      return;
    }
    if (tool === 'eraser' && selectedMarkId) removeMark(selectedMarkId);
    setActiveTool(tool);
  };
  const draftTextBounds = textDraft ? getDrawingTextBounds(textDraft.value || ' ', textDraft.fontSize) : undefined;
  const textEditor = textDraft && draftTextBounds ? <foreignObject x={textDraft.point.x * (dimensions?.width ?? 0)}
    y={textDraft.point.y * (dimensions?.height ?? 0)} width={Math.max(textDraft.fontSize * 1.5, draftTextBounds.width + 4)}
    height={Math.max(textDraft.fontSize * 1.35, draftTextBounds.height + 2)} className="overflow-visible">
    <div className="nodrag nopan nowheel h-full w-full box-border border border-dashed bg-transparent"
      style={{ borderColor: textDraft.color, color: textDraft.color, fontFamily: drawingFontFamily, fontSize: `${textDraft.fontSize}px`, lineHeight: 1.25 }}>
      <textarea ref={textRef} className="nodrag nopan nowheel block h-full w-full resize-none overflow-hidden border-0 bg-transparent p-0 outline-none"
        style={{ color: textDraft.color, fontFamily: drawingFontFamily, fontSize: `${textDraft.fontSize}px`, lineHeight: 1.25 }}
        value={textDraft.value} wrap="off" maxLength={1000} spellCheck={false} aria-label="标注文字"
        onPointerDown={(event) => event.stopPropagation()}
        onChange={(event) => setTextDraft({ ...textDraft, value: event.target.value,
          point: clampTextPoint(textDraft.point, event.target.value, textDraft.fontSize) })} />
    </div>
  </foreignObject> : undefined;
  keyboardActions.current = {
    cancel,
    removeSelected: () => { if (selectedMarkId) removeMark(selectedMarkId); },
    undo,
    redo,
  };
  textDraftRef.current = textDraft;
  commitTextRef.current = commitText;

  useEffect(() => {
    const handleCanvasShortcuts = (event: globalThis.KeyboardEvent) => {
      const path = event.composedPath();
      const preview = previewRef.current;
      const panel = panelRef.current;
      if ((!preview || !path.includes(preview)) && (!panel || !path.includes(panel))) return;
      if (event.target === textRef.current) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation();
          const draft = textDraftRef.current;
          setTextDraft(undefined);
          if (draft?.markId) setSelectedMarkId(draft.markId);
        } else if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          event.stopImmediatePropagation();
          commitTextRef.current();
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        keyboardActions.current.cancel();
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault();
        event.stopImmediatePropagation();
        keyboardActions.current.removeSelected();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.shiftKey) keyboardActions.current.redo();
        else keyboardActions.current.undo();
      }
    };
    const commitOnOutsidePointerDown = (event: globalThis.PointerEvent) => {
      const draft = textDraftRef.current;
      if (!draft) return;
      const path = event.composedPath();
      if (textRef.current && path.includes(textRef.current)) return;
      commitTextRef.current();
      if (previewRef.current && path.includes(previewRef.current)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', handleCanvasShortcuts, true);
    window.addEventListener('pointerdown', commitOnOutsidePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleCanvasShortcuts, true);
      window.removeEventListener('pointerdown', commitOnOutsidePointerDown, true);
    };
  }, []);

  return <>
    <div ref={previewRef} data-image-tool-preview tabIndex={0} role="group" aria-label="图片标注区域"
      className="nodrag nopan nowheel relative overflow-visible outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-white/60"
      onClick={(event) => event.stopPropagation()}>
      <img ref={imageRef} src={previewUrl} alt="" draggable={false}
        className="pointer-events-none absolute h-px w-px opacity-0"
        onLoad={({ currentTarget }) => onPreviewLoad(currentTarget)}
        onError={() => setError('无法加载预览图，请重新打开标注工具。')} />
      {dimensions ? <DrawingPreview url={previewUrl} previewImage={imageRef.current ?? undefined} sourceName={media.name} dimensions={dimensions} marks={marks} crop={undefined}
        cropping={false} selectedMarkId={textDraft?.markId ? undefined : selectedMarkId} editingMarkId={textDraft?.markId}
        svgChildren={textEditor} onDoubleClick={handleDoubleClick} onPointerDown={handlePointerDown}
        onPointerMove={(event) => updateGesture(event)} onPointerUp={(event) => updateGesture(event, true)}
        onPointerCancel={cancelGesture} /> : null}
    </div>
    <NodeToolbar nodeId={id} isVisible position={Position.Bottom} offset={14} align="center" className="nodrag nopan nowheel !z-50 max-w-[calc(100vw-32px)]">
      <div ref={panelRef} className="max-w-[calc(100vw-32px)] rounded-[11px] border border-canvas-border bg-panel p-1.5 shadow-[0_12px_34px_rgb(0_0_0/.4)]"
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        <div className="flex flex-wrap items-center justify-center gap-1">
          <div className="flex items-center gap-1 border-r border-white/[.12] pr-1.5" role="group" aria-label={activeTool === 'text' ? '文字颜色' : '画笔颜色'}>
            <span className="sr-only">{activeTool === 'text' ? '文字颜色' : '画笔颜色'}</span>
            {colors.map((color) => <button key={color.value} type="button" aria-label={`${activeTool === 'text' ? '文字颜色' : '画笔颜色'}：${color.label}`}
              aria-pressed={selectedColor === color.value} disabled={busy} onClick={() => setSelectedColor(color.value)}
              className={`grid size-7 shrink-0 place-items-center rounded-full border border-white/20 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-40 ${selectedColor === color.value ? 'ring-2 ring-white ring-offset-1 ring-offset-panel' : ''}`}>
              <span className="size-[18px] rounded-full" style={{ backgroundColor: color.value }} />
            </button>)}
          </div>
          {tools.map(({ id: tool, label, Icon }) => <button key={tool} type="button" aria-label={label} aria-pressed={activeTool === tool}
            title={label} disabled={busy} onClick={() => selectTool(tool)} className={`${buttonClass} ${activeTool === tool ? selectedButtonClass : ''}`}>
            <Icon size={17} aria-hidden="true" />
          </button>)}
          {activeTool === 'text' ? <label className="flex h-9 items-center gap-1 px-1 text-[11px] text-secondary">字号
            <input type="number" min={8} max={400} value={fontSize} disabled={busy} aria-label="文字字号"
              onChange={(event) => setFontSize(event.target.value)} className="nodrag nowheel h-7 w-14 rounded border border-white/[.12] bg-black/25 px-1.5 text-xs text-ink outline-none focus:border-white/50" />
          </label> : null}
          <span className="mx-0.5 h-6 w-px bg-white/[.12]" aria-hidden="true" />
          <button type="button" className={buttonClass} aria-label="撤销" title="撤销" disabled={!historyState.canUndo || busy}
            onClick={undo}><Undo2 size={16} aria-hidden="true" /></button>
          <button type="button" className={buttonClass} aria-label="重做" title="重做" disabled={!historyState.canRedo || busy}
            onClick={redo}><Redo2 size={16} aria-hidden="true" /></button>
          <button type="button" className={buttonClass} aria-label="取消标注" title="取消" disabled={busy} onClick={cancel}><X size={16} aria-hidden="true" /></button>
          <button type="button" disabled={!marks.length || busy || Boolean(textDraft)} onClick={() => void confirm()}
            className="inline-flex h-9 min-w-[76px] items-center justify-center gap-1.5 rounded-[8px] bg-white px-3 text-sm font-medium text-black hover:bg-[#dedede] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-40">
            {busy ? <><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />保存</> : '确认'}
          </button>
        </div>
        {activeTool !== 'text' && activeTool !== 'eraser' ? <label className="mt-1 flex h-7 items-center gap-2 px-2 text-[10px] text-secondary">线条粗细
          <input type="range" min="0.003" max="0.025" step="0.001" value={strokeWidth} disabled={busy} aria-label="线条粗细"
            onChange={(event) => setStrokeWidth(Number(event.target.value))} className="w-24 accent-white" />
        </label> : null}
        {error ? <p className="px-2 pt-1 text-center text-xs text-danger" role="alert">{error}</p> : null}
      </div>
    </NodeToolbar>
  </>;
}
