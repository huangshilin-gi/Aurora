'use client';

import { ArrowUpRight, Check, Circle, Crop, Eraser, LoaderCircle, Pencil, RectangleHorizontal, Type, Undo2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { NodeToolbar, Position, useReactFlow, useStore } from '@xyflow/react';
import { shallow } from 'zustand/shallow';
import { DrawingPreview } from './DrawingPreview';
import { DrawingCropControls } from './DrawingCropControls';
import { createUniqueReferenceName } from '@/features/image-generation/references';
import { compositeDrawingImage, createDrawingCrop, drawingFontFamily, getDrawingViewport } from '@/features/layer-editing/drawing';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import type { DrawingCrop, DrawingMark, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';

type DrawingTool = DrawingMark['tool'] | 'crop';
type TextDraft = { point: DrawingMark['points'][number]; value: string };
const normalizeFontSize = (value: string) => Math.max(8, Math.min(400, Number(value) || 32));
const colors = [
  { label: '红色', value: '#ff3b30' }, { label: '黄色', value: '#ffd60a' },
  { label: '蓝色', value: '#0a84ff' }, { label: '绿色', value: '#30d158' },
  { label: '白色', value: '#ffffff' }, { label: '黑色', value: '#000000' },
];

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (url.startsWith('http')) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片加载失败，请确认素材可读取后重试。'));
    image.src = url;
  });
}

export function DrawingToolbar({ id, data }: { id: string; data: WorkflowNode['data'] }) {
  const flow = useReactFlow<WorkflowNode>();
  const sourceNodes = useStore((state) => {
    const sourceIds = new Set(state.edges.filter((edge) => edge.target === id).map((edge) => edge.source));
    return (state.nodes as WorkflowNode[]).filter((node) => sourceIds.has(node.id)
      && (node.data.kind === 'material' || node.data.kind === 'image' || node.data.kind === 'panorama')
      && node.data.media?.kind === 'image');
  }, shallow);
  const sourceId = data.drawSourceNodeId && sourceNodes.some((node) => node.id === data.drawSourceNodeId)
    ? data.drawSourceNodeId : sourceNodes[0]?.id ?? '';
  const sourceNode = sourceNodes.find((node) => node.id === sourceId);
  const sourceMedia = sourceNode?.data.media?.kind === 'image' ? sourceNode.data.media : undefined;
  const sourceUrl = sourceMedia ? getWorkflowMediaUrl(sourceMedia) : '';
  const sourceLabel = sourceNode?.data.kind === 'material' && sourceNode.data.referenceName
    ? `@${sourceNode.data.referenceName}` : sourceNode?.data.title ?? '';
  const committedMarks = useMemo(() => data.drawMarks ?? [], [data.drawMarks]);
  const [activeMarks, setActiveMarks] = useState<DrawingMark[]>(committedMarks);
  const [activeCrop, setActiveCrop] = useState(data.drawCrop);
  const [draftCrop, setDraftCrop] = useState<DrawingCrop>();
  const [tool, setTool] = useState<DrawingTool>('brush');
  const [color, setColor] = useState(colors[0].value);
  const [strokeWidth, setStrokeWidth] = useState(0.008);
  const [textDraft, setTextDraft] = useState<TextDraft>();
  const [fontSize, setFontSize] = useState('32');
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);
  const [loadedImage, setLoadedImage] = useState({ url: '', width: 1, height: 1 });
  const imageDimensions = { width: loadedImage.width, height: loadedImage.height };
  const activePointerId = useRef<number | null>(null);
  const gestureStart = useRef<{ x: number; y: number } | null>(null);
  const marksBeforeGesture = useRef<DrawingMark[]>([]);
  const activeMarksRef = useRef(activeMarks);
  const startingSourceId = useRef(sourceId);
  const saveVersion = useRef(0);

  useEffect(() => setTextDraft(undefined), [sourceUrl]);

  useEffect(() => {
    saveVersion.current += 1;
    activePointerId.current = null;
    gestureStart.current = null;
    setDraftCrop(undefined);
    if (startingSourceId.current !== sourceId) {
      startingSourceId.current = sourceId;
      activeMarksRef.current = [];
      setActiveMarks([]);
      setActiveCrop(undefined);
      setTool('brush');
      setNotice('');
      setSaveFailed(false);
      flow.updateNodeData(id, { drawSourceNodeId: sourceId, drawMarks: [], drawCrop: undefined, media: undefined });
      return;
    }
    activeMarksRef.current = committedMarks;
    setActiveMarks(committedMarks);
    setActiveCrop(data.drawCrop);
  }, [committedMarks, data.drawCrop, flow, id, sourceId]);

  useEffect(() => {
    if (data.referenceName || !sourceNode) return;
    const existingNames = flow.getNodes().flatMap((node) => [node.id === id ? '' : node.data.referenceName ?? '',
      ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
      ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName)]);
    flow.updateNodeData(id, { referenceName: createUniqueReferenceName('编辑图', existingNames) });
  }, [data.referenceName, flow, id, sourceNode]);

  const canDraw = Boolean(sourceMedia && loadedImage.url === sourceUrl && !isSaving);
  const cropping = tool === 'crop';
  const viewport = getDrawingViewport(imageDimensions, cropping ? undefined : activeCrop);
  const cropViewport = draftCrop ? getDrawingViewport(imageDimensions, draftCrop) : undefined;
  const validCrop = Boolean(draftCrop && draftCrop.width * imageDimensions.width >= 1 && draftCrop.height * imageDimensions.height >= 1);

  const saveEdits = async (marks: DrawingMark[], crop: DrawingCrop | undefined) => {
    if (!sourceMedia || !sourceId) return;
    const version = ++saveVersion.current;
    setIsSaving(true);
    setNotice('');
    setSaveFailed(false);
    try {
      const image = await loadImage(sourceUrl);
      const url = compositeDrawingImage(image, marks, crop);
      if (version !== saveVersion.current || !flow.getNode(id)) return;
      const media: WorkflowMediaAsset = {
        name: `${sourceLabel.replace(/^@/, '').replace(/[\\/:*?"<>|]+/g, '-') || '编辑图'}-edited.png`,
        mimeType: 'image/png', url, kind: 'image',
      };
      flow.updateNodeData(id, { drawSourceNodeId: sourceId, drawMarks: marks, drawCrop: crop, media });
      setNotice('图片已保存，可连接其他节点并用 @ 引用。');
    } catch (error) {
      if (version === saveVersion.current) {
        setSaveFailed(true);
        setNotice(error instanceof Error ? error.message : '保存编辑图片失败，请重试。');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const getPoint = (event: ReactPointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
    return { x: (viewport.x + x * viewport.width) / imageDimensions.width, y: (viewport.y + y * viewport.height) / imageDimensions.height };
  };

  const updateMarks = (marks: DrawingMark[]) => {
    activeMarksRef.current = marks;
    setActiveMarks(marks);
  };

  const commitText = () => {
    if (!textDraft || !canDraw) return;
    const text = textDraft.value.trim();
    setTextDraft(undefined);
    if (!text) return;
    const mark: DrawingMark = {
      id: `${id}-mark-${crypto.randomUUID()}`,
      tool: 'text', color, width: strokeWidth, points: [textDraft.point], text,
      fontSize: normalizeFontSize(fontSize) / Math.min(imageDimensions.width, imageDimensions.height),
    };
    const next = [...activeMarksRef.current, mark];
    updateMarks(next);
    void saveEdits(next, activeCrop);
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!canDraw || event.button !== 0 || activePointerId.current !== null) return;
    event.preventDefault();
    const point = getPoint(event);
    if (tool === 'text') {
      if (textDraft?.value.trim()) {
        commitText();
      } else {
        setTextDraft({ point, value: '' });
        setNotice('');
      }
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointerId.current = event.pointerId;
    gestureStart.current = point;
    marksBeforeGesture.current = activeMarksRef.current;
    if (tool === 'crop') {
      setDraftCrop(createDrawingCrop(point, point));
      return;
    }
    const mark: DrawingMark = { id: `${id}-mark-${crypto.randomUUID()}`, tool, color, width: strokeWidth, points: [point] };
    updateMarks([...activeMarksRef.current, mark]);
  };

  const updateGesture = (point: { x: number; y: number }) => {
    if (cropping && gestureStart.current) {
      setDraftCrop(createDrawingCrop(gestureStart.current, point));
      return;
    }
    updateMarks(activeMarksRef.current.map((mark, index, current) => index === current.length - 1
      ? { ...mark, points: mark.tool === 'brush' ? [...mark.points, point] : [mark.points[0], point] } : mark));
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (activePointerId.current === event.pointerId) updateGesture(getPoint(event));
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (activePointerId.current !== event.pointerId) return;
    updateGesture(getPoint(event));
    activePointerId.current = null;
    gestureStart.current = null;
    if (!cropping) void saveEdits(activeMarksRef.current, activeCrop);
  };

  const handlePointerCancel = () => {
    if (activePointerId.current === null) return;
    activePointerId.current = null;
    gestureStart.current = null;
    if (cropping) setDraftCrop(activeCrop);
    else updateMarks(marksBeforeGesture.current);
  };

  const chooseTool = (next: DrawingTool) => {
    if (next !== 'text') commitText();
    setTool(next);
    setDraftCrop(next === 'crop' ? activeCrop : undefined);
    setNotice('');
  };

  const applyCrop = (crop: DrawingCrop | undefined) => {
    setActiveCrop(crop);
    setDraftCrop(undefined);
    setTool('brush');
    void saveEdits(activeMarksRef.current, crop);
  };

  return (
    <NodeToolbar position={Position.Bottom} offset={22} align="center" className="nodrag nopan !z-50 w-[min(690px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">
      <div data-node-config-panel className="nodrag nowheel max-h-[calc(100vh-220px)] overflow-y-auto rounded-[22px] border border-white/[.16] bg-panel/95 p-5 shadow-[0_18px_60px_rgba(0,0,0,.42)] backdrop-blur-xl">
        <div className="mb-3">
          <div className="text-xs font-bold text-ink">图层编辑</div>
          <div className="mt-1 text-[10px] leading-5 text-muted">在素材上绘制、添加文字或裁剪，编辑结果自动保存为可 @ 引用的图片。</div>
        </div>
        {sourceNodes.length > 0 ? (
          <label className="mb-3 block">
            <span className="mb-1.5 block text-[10px] font-medium text-muted">素材</span>
            <select className="nodrag nowheel h-10 w-full rounded-[10px] border border-white/[.14] bg-surface px-3 text-xs text-[#e7e9eb] outline-none focus:border-white/50 disabled:opacity-50" value={sourceId} onChange={(event) => flow.updateNodeData(id, { drawSourceNodeId: event.target.value })} aria-label="选择图层编辑素材" disabled={isSaving}>
              {sourceNodes.map((node) => <option key={node.id} value={node.id}>{node.data.kind === 'material' && node.data.referenceName ? `@${node.data.referenceName}` : node.data.title}</option>)}
            </select>
          </label>
        ) : <div className="mb-3 rounded-[10px] border border-dashed border-white/[.15] bg-black/20 px-3 py-3 text-[10px] text-muted">连接一个图片素材节点或已生成图片的生图节点。</div>}

        {sourceMedia ? <>
          <img className="hidden" src={sourceUrl} alt="" onLoad={(event) => setLoadedImage({ url: sourceUrl, width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setNotice('图片加载失败，请重新选择素材后重试。')} />
          <div className="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="图层编辑工具">
            {([
              ['brush', '画笔', Pencil], ['rectangle', '方框', RectangleHorizontal], ['circle', '圆圈', Circle], ['arrow', '箭头', ArrowUpRight],
              ['text', '文字', Type], ['crop', '裁剪', Crop],
            ] as const).map(([value, label, Icon]) => <button key={value} type="button" className={`nodrag flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-[10px] transition focus-visible:outline-2 focus-visible:outline-white/50 disabled:opacity-40 ${tool === value ? 'border-white/40 bg-white/[.14] text-white' : 'border-white/[.1] text-secondary hover:bg-white/[.08]'}`} onClick={() => chooseTool(value)} aria-pressed={tool === value} disabled={!canDraw}><Icon size={13} />{label}</button>)}
            <button type="button" className="nodrag ml-auto grid h-8 w-8 place-items-center rounded-[8px] border border-white/[.1] text-secondary transition hover:bg-white/[.08] disabled:opacity-40" onClick={() => { const next = activeMarksRef.current.slice(0, -1); updateMarks(next); void saveEdits(next, activeCrop); }} disabled={!canDraw || activeMarks.length === 0 || cropping || Boolean(textDraft)} aria-label="撤销上一处标注" title="撤销上一处标注"><Undo2 size={14} /></button>
            <button type="button" className="nodrag grid h-8 w-8 place-items-center rounded-[8px] border border-white/[.1] text-secondary transition hover:bg-white/[.08] disabled:opacity-40" onClick={() => { updateMarks([]); void saveEdits([], activeCrop); }} disabled={!canDraw || activeMarks.length === 0 || cropping || Boolean(textDraft)} aria-label="清除全部标注" title="清除全部标注"><Eraser size={14} /></button>
          </div>
          {!cropping ? <div className="mb-2 flex flex-wrap items-center gap-3 text-[10px] text-secondary">
            <label className="flex h-8 items-center gap-1.5">颜色<select className="nodrag nowheel rounded border border-white/[.1] bg-surface px-1 py-1 text-[10px] text-ink outline-none focus-visible:ring-1 focus-visible:ring-white/50" value={color} onChange={(event) => setColor(event.target.value)} aria-label="标注颜色" disabled={isSaving}>{colors.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            {tool === 'text' ? <label className="flex h-8 items-center gap-1.5">字号<input type="number" min={8} max={400} className="nodrag nowheel h-7 w-16 rounded border border-white/[.14] bg-black/25 px-2 text-xs text-ink outline-none focus:border-white/50" value={fontSize} onChange={(event) => setFontSize(event.target.value)} onBlur={() => setFontSize(String(normalizeFontSize(fontSize)))} aria-label="文字字号" disabled={isSaving} /></label>
              : <label className="flex h-8 items-center gap-1.5">粗细<input className="nodrag w-24 accent-white" type="range" min="0.003" max="0.025" step="0.001" value={strokeWidth} onChange={(event) => setStrokeWidth(Number(event.target.value))} aria-label="画笔粗细" disabled={isSaving} /></label>}
            {activeCrop ? <button type="button" className="nodrag ml-auto rounded px-1 py-1 text-secondary underline underline-offset-4 hover:text-white disabled:opacity-40" onClick={() => applyCrop(undefined)} disabled={!canDraw || Boolean(textDraft)}>恢复完整图片</button> : null}
          </div> : <><p className="mb-2 text-[10px] leading-5 text-secondary">拖出需要保留的区域，或填写像素范围，然后点击“应用裁剪”。</p><DrawingCropControls dimensions={imageDimensions} selection={draftCrop} onChange={setDraftCrop} disabled={!canDraw} /></>}
          <div className={`rounded-[10px] border border-white/[.12] ${textDraft ? 'overflow-visible' : 'overflow-hidden'}`}>
            <DrawingPreview url={sourceUrl} sourceName={sourceLabel} dimensions={imageDimensions} marks={activeMarks} crop={activeCrop} cropping={cropping} selection={draftCrop} onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerCancel={handlePointerCancel}>
              {textDraft ? (
                <div
                  className="nodrag nopan nowheel absolute z-10 flex h-[84px] w-[min(196px,100%)] select-text flex-col border bg-transparent p-1"
                  style={{
                    borderColor: color,
                    left: `clamp(0px, ${(textDraft.point.x * imageDimensions.width - viewport.x) / viewport.width * 100}%, 100% - min(196px, 100%))`,
                    top: `clamp(0px, ${(textDraft.point.y * imageDimensions.height - viewport.y) / viewport.height * 100}%, max(0px, 100% - 84px))`,
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      setTextDraft(undefined);
                    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                      event.preventDefault();
                      commitText();
                    }
                  }}
                >
                  <textarea autoFocus className="nodrag nowheel min-h-0 flex-1 resize-none bg-transparent px-1.5 py-1 text-[13px] leading-tight outline-none placeholder:text-muted"
                    style={{ color, fontFamily: drawingFontFamily }} value={textDraft.value}
                    onChange={(event) => setTextDraft({ ...textDraft, value: event.target.value })} placeholder="输入文字" maxLength={1000} aria-label="图层文字内容" />
                  <div className="mt-0.5 flex justify-end gap-1">
                    <button type="button" className="grid size-6 place-items-center rounded text-secondary hover:bg-white/10 focus-visible:outline-2" onClick={() => setTextDraft(undefined)} aria-label="取消文字" title="取消文字"><X size={14} /></button>
                    <button type="button" className="grid size-6 place-items-center rounded text-ink hover:bg-white/10 focus-visible:outline-2 disabled:opacity-40" disabled={!textDraft.value.trim()} onClick={commitText} aria-label="确认文字" title="确认文字"><Check size={14} /></button>
                  </div>
                </div>
              ) : null}
            </DrawingPreview>
          </div>
          {cropping ? <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="mr-auto text-[10px] tabular-nums text-secondary">{validCrop && cropViewport ? `${cropViewport.width} × ${cropViewport.height} px` : '尚未选择裁剪区域'}</span>
            <button type="button" className="nodrag h-8 rounded-[8px] border border-white/[.15] px-3 text-[11px] text-secondary hover:bg-white/[.08]" onClick={() => chooseTool('brush')}>取消</button>
            <button type="button" className="nodrag h-8 rounded-[8px] border border-white/30 bg-white/[.14] px-3 text-[11px] text-white hover:bg-white/20 disabled:opacity-40" onClick={() => applyCrop(draftCrop)} disabled={!canDraw || !validCrop}>应用裁剪</button>
          </div> : null}
        </> : null}
        {isSaving ? <p className="mb-0 mt-2 flex items-center gap-1.5 text-[10px] text-secondary" role="status"><LoaderCircle className="animate-spin" size={12} />正在保存编辑图片…</p> : null}
        {notice ? <p className="mb-0 mt-2 text-[10px] leading-5 text-secondary" role="status">{notice}</p> : null}
        {saveFailed ? <button type="button" className="nodrag mt-2 rounded-[8px] border border-white/20 px-3 py-1.5 text-[11px] text-ink hover:bg-white/[.08] disabled:opacity-40" disabled={!canDraw} onClick={() => void saveEdits(activeMarksRef.current, activeCrop)}>重试保存</button> : null}
      </div>
    </NodeToolbar>
  );
}
