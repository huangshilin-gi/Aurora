'use client';

import { MarkerType, NodeToolbar, Position, useReactFlow, useViewport } from '@xyflow/react';
import {
  Camera, ChevronDown, Download, Expand, Film, Grid3X3, LoaderCircle, Package, Pencil, ScanEye, ScanLine, Smile, UserRound, X,
} from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ComponentType, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ElasticDialog, captureDialogTrigger, type DialogTrigger } from '@/components/ElasticDialog';
import { createNodeData, defaultImageNodeConfig } from '@/components/canvas/node-palette';
import { Iconfont } from '@/components/Iconfont';
import { cropImageNodeToMaterials } from '@/features/storyboard/workflow';
import { getFixedImagePresetAspectRatio, imagePresets, withImagePresetTag, type ImagePresetId } from '@/features/image-generation/presets';
import { checkMotionCaptureSupport } from '@/features/motion-capture/client';
import { runMotionNode } from '@/features/motion-capture/workflow';
import { defaultMotionCaptureConfig, motionCapturePresets, type MotionCaptureQuality } from '@/features/motion-capture/types';
import { getImagePreviewUrl, getWorkflowMediaUrl } from '@/lib/media-url';
import { prepareImageDownload, saveImageDownload } from '@/features/image-generation/download';
import { getEditableImageSource } from '@/features/layer-editing/image-crop-workflow';
import { VideoFrameCaptureDialog } from '@/components/canvas/nodes/video/VideoFrameCaptureDialog';
import type { WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';

const presetIcons: Record<ImagePresetId, ComponentType<{ size?: number; 'aria-hidden'?: boolean }>> = {
  'scene-top-view': ScanEye,
  'continuous-storyboard': Film,
  'multi-angle-grid': Grid3X3,
  'character-three-view': UserRound,
  'face-three-view': Smile,
  'product-three-view': Package,
};

const imageTools = [
  { icon: 'icon-AIxiaochubi', label: '消除笔', tool: 'erase' },
  { icon: 'icon-tupiancaijian', label: '裁剪', tool: 'crop' },
  { icon: 'pencil', label: '标注', tool: 'annotation' },
] as const;
const motionQualityOptions: Array<{ value: MotionCaptureQuality; label: string }> = [
  { value: 'low', label: '低 · 节省' },
  { value: 'medium', label: '中 · 均衡' },
  { value: 'high', label: '高 · 细节' },
];

export type ImageNodeTool = NonNullable<(typeof imageTools)[number]['tool']>;
type NodeActionMenu = 'presets' | 'crop' | 'tools' | 'video-frames' | 'video-tools';

type WorkflowNodeActionContextValue = {
  beforeCreate: () => void;
  onCreated: (nodeIds: string[], openConfig?: boolean) => void;
};

export const WorkflowNodeActionContext = createContext<WorkflowNodeActionContextValue>({
  beforeCreate: () => {},
  onCreated: () => {},
});

function getNodeMedia(data: WorkflowNode['data']): WorkflowMediaAsset | undefined {
  if (data.kind === 'image') return data.media ?? data.generatedImages?.[0];
  return data.media;
}

function getNodeImages(data: WorkflowNode['data'], media: WorkflowMediaAsset | undefined) {
  if (data.kind === 'image' && data.generatedImages?.length) return data.generatedImages;
  return media?.kind === 'image' ? [media] : [];
}

function saveDownload(blob: Blob, fileName: string) {
  saveImageDownload({ blob, fileName });
}

export function WorkflowNodeActions({ id, data, onReplace, onSelectImageTool, onOpenVideoToGif }: {
  id: string;
  data: WorkflowNode['data'];
  onReplace?: () => void;
  onSelectImageTool: (tool: ImageNodeTool) => void;
  onOpenVideoToGif: (url: string) => void;
}) {
  const flow = useReactFlow<WorkflowNode>();
  const { zoom } = useViewport();
  const nodeActions = useContext(WorkflowNodeActionContext);
  const [openMenu, setOpenMenu] = useState<NodeActionMenu | null>(null);
  const [motionCaptureOpen, setMotionCaptureOpen] = useState(false);
  const [motionCaptureQuality, setMotionCaptureQuality] = useState<MotionCaptureQuality>('medium');
  const [motionSupportStatus, setMotionSupportStatus] = useState<'idle' | 'checking' | 'ready' | 'error'>('idle');
  const [motionSupportError, setMotionSupportError] = useState('');
  const [rows, setRows] = useState(3);
  const [columns, setColumns] = useState(3);
  const [previewTrigger, setPreviewTrigger] = useState<DialogTrigger | null>(null);
  const [frameCapture, setFrameCapture] = useState<{ trigger: DialogTrigger; initialFrame: 'first' | 'last' | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const motionPanelRef = useRef<HTMLDivElement>(null);
  const media = getNodeMedia(data);
  const images = getNodeImages(data, media);
  const isMaterial = data.kind === 'material';
  const isImage = data.kind === 'image';
  const isVideo = data.kind === 'video';
  const isVideoMaterial = isMaterial && media?.kind === 'video';
  const canCaptureVideoFrames = Boolean(media?.kind === 'video' && (isVideo || isVideoMaterial) && media.url);
  const canConvertVideoToGif = Boolean(media?.kind === 'video' && (isVideo || isVideoMaterial) && media.url);
  const canCreateMotionCapture = media?.kind === 'video' && (isVideo || isVideoMaterial);
  const isImageMedia = media?.kind === 'image';
  const canPreview = Boolean(media?.url);
  const isGenerationBusy = isImage && data.imageGenerationStatus === 'generating'
    || isVideo && data.videoGenerationStatus === 'generating';
  const isMediaUploading = media?.uploadStatus === 'uploading';

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (!motionCaptureOpen) return;
    const controller = new AbortController();
    const checkSupport = async () => {
      if (media?.durationSeconds && media.durationSeconds > 60) {
        setMotionSupportStatus('error');
        setMotionSupportError('深度捕捉仅支持不超过 60 秒的视频。');
        return;
      }
      try {
        await checkMotionCaptureSupport(controller.signal);
        if (!controller.signal.aborted) setMotionSupportStatus('ready');
      } catch (cause) {
        if (controller.signal.aborted) return;
        setMotionSupportStatus('error');
        setMotionSupportError(cause instanceof Error ? cause.message : '无法检查深度捕捉环境，请重试。');
      }
    };
    void checkSupport();
    return () => controller.abort();
  }, [media?.durationSeconds, motionCaptureOpen]);

  useEffect(() => {
    if (!openMenu) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolbarRef.current?.contains(event.target)) setOpenMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!motionCaptureOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolbarRef.current?.contains(event.target)
        && !motionPanelRef.current?.contains(event.target)) setMotionCaptureOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMotionCaptureOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [motionCaptureOpen]);

  const toggleMotionCapturePanel = () => {
    setOpenMenu(null);
    if (motionCaptureOpen) {
      setMotionCaptureOpen(false);
      return;
    }
    setMotionSupportStatus('checking');
    setMotionSupportError('');
    setMotionCaptureOpen(true);
  };

  const createAndRunMotionCapture = () => {
    if (motionSupportStatus !== 'ready' || !media?.url || busy || isGenerationBusy || isMediaUploading) return;
    const source = flow.getNode(id);
    if (!source || (source.data.kind !== 'material' && source.data.kind !== 'video') || source.data.media?.kind !== 'video') return;
    if (source.data.media.durationSeconds && source.data.media.durationSeconds > 60) {
      setMotionSupportStatus('error');
      setMotionSupportError('深度捕捉仅支持不超过 60 秒的视频。');
      return;
    }

    const nodeId = `motion-${crypto.randomUUID()}`;
    const motionNode: WorkflowNode = {
      id: nodeId,
      type: 'motion',
      position: { x: source.position.x + (source.measured?.width ?? source.width ?? 360) + 120, y: source.position.y },
      data: {
        ...createNodeData('motion'),
        motionCaptureConfig: { ...defaultMotionCaptureConfig, quality: motionCaptureQuality },
        motionCaptureSourceNodeId: source.id,
      },
    };
    nodeActions.beforeCreate();
    flow.addNodes(motionNode);
    flow.addEdges({
      id: `edge-${crypto.randomUUID()}`,
      type: 'workflow',
      source: source.id,
      target: nodeId,
      markerEnd: { type: MarkerType.ArrowClosed, color: 'rgba(255, 255, 255, 0.58)', width: 16, height: 16 },
    });
    nodeActions.onCreated([nodeId], false);
    setMotionCaptureOpen(false);
    requestAnimationFrame(() => {
      void flow.fitView({ nodes: [source, motionNode], padding: 0.24, duration: 320 });
      void runMotionNode(nodeId, flow, { signal: new AbortController().signal }).catch(() => {});
    });
  };

  const download = async () => {
    if (!media?.url || busy) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    try {
      if (images.length) {
        const result = await prepareImageDownload(images, data.title || media.name, controller.signal);
        controller.signal.throwIfAborted();
        saveDownload(result.blob, result.fileName);
      } else {
        const response = await fetch(getWorkflowMediaUrl(media), { signal: controller.signal });
        if (!response.ok) throw new Error('读取素材失败，请重试。');
        saveDownload(await response.blob(), media.name || '素材');
      }
      setOpenMenu(null);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '下载失败，请重试。');
    } finally {
      if (operation.current === controller) operation.current = null;
      setBusy(false);
    }
  };

  const openFrameCapture = (event: ReactMouseEvent<HTMLDivElement>, initialFrame: 'first' | 'last' | null = null) => {
    event.stopPropagation();
    if (!canCaptureVideoFrames || !event.currentTarget) return;
    setOpenMenu(null);
    setFrameCapture({ trigger: captureDialogTrigger(event.currentTarget), initialFrame });
  };

  const openVideoToGif = () => {
    if (!media?.url || !canConvertVideoToGif || busy || isGenerationBusy || isMediaUploading) return;
    setOpenMenu(null);
    setMotionCaptureOpen(false);
    onOpenVideoToGif(media.url);
  };

  const createPresetNode = (presetId: ImagePresetId) => {
    const source = flow.getNode(id);
    if (!source) return;
    const prompt = withImagePresetTag('', presetId);
    const imageConfig = {
      ...defaultImageNodeConfig,
      prompt,
      aspectRatio: getFixedImagePresetAspectRatio(presetId) ?? defaultImageNodeConfig.aspectRatio,
    };
    const node: WorkflowNode = {
      id: `image-${crypto.randomUUID()}`,
      type: 'image',
      position: { x: source.position.x + 480, y: source.position.y },
      data: { ...createNodeData('image'), imagePresetId: presetId, imageConfig, body: prompt, configOpen: true },
      selected: true,
    };
    nodeActions.beforeCreate();
    flow.setNodes((nodes) => [...nodes.map((item) => item.selected
      ? { ...item, selected: false, data: { ...item.data, configOpen: false } }
      : item), node]);
    flow.addEdges([{
      id: `edge-${crypto.randomUUID()}`,
      type: 'workflow',
      source: source.id,
      target: node.id,
      markerEnd: { type: MarkerType.ArrowClosed, color: 'rgba(255, 255, 255, 0.58)', width: 16, height: 16 },
    }]);
    nodeActions.onCreated([node.id]);
    requestAnimationFrame(() => { void flow.fitView({ nodes: [source, node], padding: 0.28, duration: 320 }); });
    setOpenMenu(null);
  };

  const crop = async () => {
    if (busy) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    try {
      const added = await cropImageNodeToMaterials(id, rows, columns, flow, controller.signal, {
        beforeCreate: nodeActions.beforeCreate,
      });
      setError(`${added.length} 张图片已裁剪并创建素材节点。`);
      setOpenMenu(null);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '宫格裁剪失败，请重试。');
    } finally {
      if (operation.current === controller) operation.current = null;
      setBusy(false);
    }
  };

  const actionClasses = 'nodrag nopan inline-flex h-9 shrink-0 cursor-pointer select-none items-center gap-2 rounded-[8px] px-2.5 text-xs font-normal text-ink transition-colors duration-150 hover:bg-black focus-visible:bg-black focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white/70 aria-disabled:cursor-wait aria-disabled:opacity-45 motion-reduce:transition-none';
  const dropdownPanel = 'rounded-[12px] border border-[#272728] bg-panel p-1 shadow-[0_16px_40px_rgba(0,0,0,.55)]';
  const dropdownItem = 'flex h-9 w-full cursor-pointer select-none items-center gap-2.5 rounded-[7px] px-2.5 text-left text-xs font-normal transition-colors duration-150 hover:bg-black focus-visible:bg-black focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-white/70 motion-reduce:transition-none';

  const activateByKey = (event: ReactKeyboardEvent<HTMLDivElement>, action: () => void, disabled = false) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (!disabled) action();
  };

  const activateByClick = (event: ReactMouseEvent<HTMLDivElement>, action: () => void, disabled = false) => {
    event.stopPropagation();
    if (!disabled) action();
  };

  const menuTriggerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, menu: NodeActionMenu) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    setOpenMenu(menu);
  };

  const menuGroupProps = (menu: NodeActionMenu) => ({
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'touch' && event.target instanceof Element
        && event.target.closest('[aria-haspopup]') === event.currentTarget.firstElementChild) {
        setOpenMenu((current) => current === menu ? null : menu);
      }
    },
    onPointerEnter: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType !== 'touch') setOpenMenu(menu);
    },
    onPointerLeave: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType !== 'touch') setOpenMenu((current) => current === menu ? null : current);
    },
    onFocusCapture: () => setOpenMenu(menu),
    onBlurCapture: (event: ReactFocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        setOpenMenu((current) => current === menu ? null : current);
      }
    },
  });

  const menuPanelClasses = (menu: NodeActionMenu) => `absolute left-1/2 top-full z-[80] -translate-x-1/2 pt-1.5 transition-[opacity,transform,visibility] duration-200 ease-out motion-reduce:transition-none ${
    openMenu === menu ? 'visible translate-y-0 scale-100 opacity-100' : 'invisible -translate-y-1 scale-[.98] opacity-0'
  }`;
  const toolbarScale = Math.max(1, zoom);

  return <>
    <NodeToolbar position={Position.Top} offset={14} align="center" className="nodrag nopan !z-50 max-w-[calc(100vw-24px)]">
      <div ref={toolbarRef} data-node-config-panel className="nodrag nopan flex h-[40px] max-w-full items-center gap-px rounded-[11px] border border-[#272728] bg-panel/95 p-px shadow-[0_12px_34px_rgba(0,0,0,.4)] backdrop-blur-xl"
        style={{ transform: `scale(${toolbarScale})`, transformOrigin: 'bottom center' }}
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        {isMaterial ? <>
          <div role="button" tabIndex={0} className={`${actionClasses} order-6`} onClick={(event) => activateByClick(event, () => { void download(); }, !media?.url || busy)}
            onKeyDown={(event) => activateByKey(event, () => { void download(); }, !media?.url || busy)} aria-disabled={!media?.url || busy} aria-label="下载素材">
            <span className="grid size-4 shrink-0 place-items-center">{busy ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}</span><span>下载</span>
          </div>
          <div role="button" tabIndex={0} data-canvas-preview-button={id} className={`${actionClasses} order-5`}
            onClick={(event) => activateByClick(event, () => setPreviewTrigger(captureDialogTrigger(event.currentTarget)), !canPreview)}
            onKeyDown={(event) => activateByKey(event, () => setPreviewTrigger(captureDialogTrigger(event.currentTarget)), !canPreview)}
            aria-disabled={!canPreview} aria-label="预览素材">
            <span className="grid size-4 shrink-0 place-items-center"><Expand size={15} aria-hidden="true" /></span><span>预览</span>
          </div>
          <div role="button" tabIndex={0} className={`${actionClasses} order-4`} onClick={(event) => activateByClick(event, () => onReplace?.(), busy || isMediaUploading)}
            onKeyDown={(event) => activateByKey(event, () => onReplace?.(), busy || isMediaUploading)} aria-disabled={busy || isMediaUploading} aria-label="替换素材">
            <span className="grid size-4 shrink-0 place-items-center"><Iconfont name="icon-tihuan" size={15} /></span><span>替换素材</span>
          </div>
        </> : null}
        {isImage || isVideo ? <>
          <div role="button" tabIndex={0} className={`${actionClasses} order-6`} onClick={(event) => activateByClick(event, () => { void download(); }, !media?.url || busy)}
            onKeyDown={(event) => activateByKey(event, () => { void download(); }, !media?.url || busy)} aria-disabled={!media?.url || busy} aria-label="下载生成结果">
            <span className="grid size-4 shrink-0 place-items-center">{busy ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}</span><span>下载</span>
          </div>
          <div role="button" tabIndex={0} data-canvas-preview-button={id} className={`${actionClasses} order-5`}
            onClick={(event) => activateByClick(event, () => setPreviewTrigger(captureDialogTrigger(event.currentTarget)), !canPreview)}
            onKeyDown={(event) => activateByKey(event, () => setPreviewTrigger(captureDialogTrigger(event.currentTarget)), !canPreview)}
            aria-disabled={!canPreview} aria-label="预览生成结果">
            <span className="grid size-4 shrink-0 place-items-center"><Expand size={15} aria-hidden="true" /></span><span>预览</span>
          </div>
        </> : null}
        {canCreateMotionCapture ? <div role="button" tabIndex={0} className={`${actionClasses} order-1 ${motionCaptureOpen ? 'bg-black' : ''}`}
          aria-label="深度动作捕捉" aria-expanded={motionCaptureOpen} aria-controls={`motion-capture-quick-panel-${id}`}
          onClick={(event) => activateByClick(event, toggleMotionCapturePanel, busy || isGenerationBusy || isMediaUploading)}
          onKeyDown={(event) => activateByKey(event, toggleMotionCapturePanel, busy || isGenerationBusy || isMediaUploading)}>
          <span className="grid size-4 shrink-0 place-items-center"><ScanLine size={15} aria-hidden="true" /></span>
          <span>深度捕捉</span>
        </div> : null}
        {canCaptureVideoFrames ? <div className="relative order-1 h-9" {...menuGroupProps('video-frames')}>
          <div role="button" tabIndex={0} className={`${actionClasses} ${openMenu === 'video-frames' ? 'bg-black' : ''}`}
            aria-haspopup="menu" aria-expanded={openMenu === 'video-frames'}
            onKeyDown={(event) => menuTriggerKeyDown(event, 'video-frames')} onClick={(event) => event.stopPropagation()}>
            <span className="grid size-4 shrink-0 place-items-center"><Camera size={15} aria-hidden="true" /></span>
            <span>截取帧</span>
            <ChevronDown size={14} aria-hidden="true" className={`shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${openMenu === 'video-frames' ? 'rotate-180' : ''}`} />
          </div>
          <div className={menuPanelClasses('video-frames')} aria-hidden={openMenu !== 'video-frames'}>
            <div className={`${dropdownPanel} w-36`} role="menu" aria-label="截取视频帧">
              {([
                { label: '首帧', value: 'first' },
                { label: '尾帧', value: 'last' },
                { label: '自定义', value: null },
              ] as const).map(({ label, value }) => <div key={label} role="menuitem" tabIndex={openMenu === 'video-frames' ? 0 : -1}
                className={`${dropdownItem} text-ink`} onClick={(event) => openFrameCapture(event, value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  event.stopPropagation();
                  setOpenMenu(null);
                  setFrameCapture({ trigger: captureDialogTrigger(event.currentTarget), initialFrame: value });
                }}>
                <span className="grid size-4 shrink-0 place-items-center"><Camera size={15} aria-hidden="true" /></span>
                <span>{label}</span>
              </div>)}
            </div>
          </div>
        </div> : null}
        {canConvertVideoToGif ? <div className="relative order-4 h-9" {...menuGroupProps('video-tools')}>
          <div role="button" tabIndex={0} className={`${actionClasses} ${openMenu === 'video-tools' ? 'bg-black' : ''}`}
            aria-haspopup="menu" aria-expanded={openMenu === 'video-tools'} aria-disabled={busy || isGenerationBusy || isMediaUploading}
            onKeyDown={(event) => !busy && !isGenerationBusy && !isMediaUploading && menuTriggerKeyDown(event, 'video-tools')}
            onClick={(event) => event.stopPropagation()}>
            <span className="grid size-4 shrink-0 place-items-center"><Iconfont name="icon-gengduogongju" size={15} /></span>
            <span>更多工具</span>
            <ChevronDown size={14} aria-hidden="true" className={`shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${openMenu === 'video-tools' ? 'rotate-180' : ''}`} />
          </div>
          <div className={menuPanelClasses('video-tools')} aria-hidden={openMenu !== 'video-tools'}>
            <div className={`${dropdownPanel} w-36`} role="menu" aria-label="视频更多工具">
              <div role="menuitem" tabIndex={openMenu === 'video-tools' ? 0 : -1}
                aria-disabled={busy || isGenerationBusy || isMediaUploading}
                className={`${dropdownItem} text-white aria-disabled:cursor-wait aria-disabled:opacity-45`}
                onClick={(event) => activateByClick(event, openVideoToGif, busy || isGenerationBusy || isMediaUploading)}
                onKeyDown={(event) => activateByKey(event, openVideoToGif, busy || isGenerationBusy || isMediaUploading)}>
                <span className="grid size-4 shrink-0 place-items-center"><Film size={16} aria-hidden="true" /></span>
                <span>视频转 GIF</span>
              </div>
            </div>
          </div>
        </div> : null}
        {(isImage || isMaterial && isImageMedia) ? <div className="relative order-1 h-9" {...menuGroupProps('presets')}>
          <div role="button" tabIndex={0} className={`${actionClasses} ${openMenu === 'presets' ? 'bg-black' : ''}`} aria-haspopup="menu" aria-expanded={openMenu === 'presets'}
            onKeyDown={(event) => menuTriggerKeyDown(event, 'presets')} onClick={(event) => event.stopPropagation()}>
            <span className="grid size-4 shrink-0 place-items-center"><Iconfont name="icon-yushewenti4" size={15} /></span><span>预设</span>
            <ChevronDown size={14} aria-hidden="true" className={`shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${openMenu === 'presets' ? 'rotate-180' : ''}`} />
          </div>
          <div className={menuPanelClasses('presets')} aria-hidden={openMenu !== 'presets'}>
            <div className={`${dropdownPanel} min-w-56`} role="menu" aria-label="图像预设">
            {imagePresets.map((preset) => {
              const Icon = presetIcons[preset.id];
              return <div key={preset.id} role="menuitem" tabIndex={openMenu === 'presets' ? 0 : -1} className={`${dropdownItem} text-ink`}
                onClick={(event) => activateByClick(event, () => createPresetNode(preset.id))}
                onKeyDown={(event) => activateByKey(event, () => createPresetNode(preset.id))}>
                <span className="grid size-4 shrink-0 place-items-center"><Icon size={16} aria-hidden={true} /></span><span>{preset.label}</span>
              </div>;
            })}
            </div>
          </div>
        </div> : null}
        {(isImage || isMaterial && isImageMedia) ? <div className="relative order-2 h-9" {...menuGroupProps('crop')}>
          <div role="button" tabIndex={0} className={`${actionClasses} ${openMenu === 'crop' ? 'bg-black' : ''}`} aria-haspopup="menu" aria-expanded={openMenu === 'crop'} aria-disabled={busy}
            onKeyDown={(event) => !busy && menuTriggerKeyDown(event, 'crop')} onClick={(event) => event.stopPropagation()}>
            <span className="grid size-4 shrink-0 place-items-center"><Grid3X3 size={15} aria-hidden="true" /></span><span>宫格裁剪</span>
            <ChevronDown size={14} aria-hidden="true" className={`shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${openMenu === 'crop' ? 'rotate-180' : ''}`} />
          </div>
          <div className={menuPanelClasses('crop')} aria-hidden={openMenu !== 'crop'}>
            <div className={`${dropdownPanel} w-64`} role="group" aria-label="宫格裁剪设置">
              <div className="grid grid-cols-2 gap-2 p-1">
              <label className="block text-[11px] font-normal text-secondary">行数
                <select value={rows} onChange={(event) => setRows(Number(event.target.value))} className="mt-1 h-9 w-full appearance-none rounded-[8px] border-0 bg-black/40 px-2 text-xs font-normal text-ink outline-none focus-visible:ring-1 focus-visible:ring-white/50" aria-label="裁剪行数">
                  {Array.from({ length: 6 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value} 行</option>)}
                </select>
              </label>
              <label className="block text-[11px] font-normal text-secondary">列数
                <select value={columns} onChange={(event) => setColumns(Number(event.target.value))} className="mt-1 h-9 w-full appearance-none rounded-[8px] border-0 bg-black/40 px-2 text-xs font-normal text-ink outline-none focus-visible:ring-1 focus-visible:ring-white/50" aria-label="裁剪列数">
                  {Array.from({ length: 6 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value} 列</option>)}
                </select>
              </label>
              </div>
              <div role="button" tabIndex={busy || isGenerationBusy || isMediaUploading || !isImageMedia && isMaterial || !media?.url ? -1 : 0}
                aria-disabled={busy || isGenerationBusy || isMediaUploading || !isImageMedia && isMaterial || !media?.url}
                className={`${dropdownItem} mt-1 justify-center text-ink aria-disabled:cursor-wait aria-disabled:opacity-45`}
                onClick={(event) => activateByClick(event, () => { void crop(); }, busy || isGenerationBusy || isMediaUploading || !isImageMedia && isMaterial || !media?.url)}
                onKeyDown={(event) => activateByKey(event, () => { void crop(); }, busy || isGenerationBusy || isMediaUploading || !isImageMedia && isMaterial || !media?.url)}>
                <span className="grid size-4 shrink-0 place-items-center">{busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Grid3X3 size={14} aria-hidden="true" />}</span>
                <span>裁剪为 {rows * columns} 张</span>
              </div>
            </div>
          </div>
        </div> : null}
        {isImageMedia && (isImage || isMaterial) ? <div className="relative order-3 h-9" {...menuGroupProps('tools')}>
          <div role="button" tabIndex={0} className={`${actionClasses} ${openMenu === 'tools' ? 'bg-black' : ''}`}
            aria-haspopup="menu" aria-expanded={openMenu === 'tools'}
            onKeyDown={(event) => menuTriggerKeyDown(event, 'tools')} onClick={(event) => event.stopPropagation()}>
            <span className="grid size-4 shrink-0 place-items-center"><Iconfont name="icon-gengduogongju" size={15} /></span>
            <span>更多工具</span>
            <ChevronDown size={14} aria-hidden="true" className={`shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${openMenu === 'tools' ? 'rotate-180' : ''}`} />
          </div>
          <div className={menuPanelClasses('tools')} aria-hidden={openMenu !== 'tools'}>
            <div className={`${dropdownPanel} w-36`} role="menu" aria-label="更多工具">
              {imageTools.map(({ icon, label, tool }) => {
                const disabled = !tool || !getEditableImageSource(data) || busy;
                const openTool = () => {
                  if (!tool) return;
                  setOpenMenu(null);
                  onSelectImageTool(tool);
                };
                return <div key={icon} role="menuitem" tabIndex={openMenu === 'tools' ? 0 : -1} aria-disabled={disabled}
                  className={`${dropdownItem} text-white aria-disabled:cursor-default`}
                  onClick={(event) => activateByClick(event, openTool, disabled)}
                  onKeyDown={(event) => activateByKey(event, openTool, disabled)}>
                  <span className="grid size-4 shrink-0 place-items-center">{icon === 'pencil' ? <Pencil size={16} aria-hidden="true" /> : <Iconfont name={icon} size={16} />}</span><span>{label}</span>
                </div>;
              })}
            </div>
          </div>
        </div> : null}
        {error ? <span className="sr-only" role="status">{error}</span> : null}
      </div>
      {error ? <p role="status" className="nodrag mt-1 rounded-md border border-white/[.12] bg-panel px-2.5 py-1.5 text-[10px] text-secondary">{error}</p> : null}
    </NodeToolbar>
    {frameCapture && media?.kind === 'video' ? <VideoFrameCaptureDialog id={id} media={media} trigger={frameCapture.trigger}
      initialFrame={frameCapture.initialFrame} onDismiss={() => setFrameCapture(null)}
      onCreated={(nodeIds) => nodeActions.onCreated(nodeIds, false)} /> : null}
    <NodeToolbar isVisible={motionCaptureOpen} position={Position.Bottom} offset={14} align="center" className="nodrag nopan !z-50 max-w-[calc(100vw-24px)]">
      <div ref={motionPanelRef} id={`motion-capture-quick-panel-${id}`} data-node-config-panel role="group" aria-label="深度动作捕捉"
        className="nodrag nopan flex max-w-[calc(100vw-24px)] flex-wrap items-center justify-center gap-1 rounded-[11px] border border-[#272728] bg-panel/95 p-1.5 shadow-[0_12px_34px_rgba(0,0,0,.4)] backdrop-blur-xl"
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        <span className="px-2 text-[11px] text-secondary">处理精度</span>
        <div role="group" aria-label="选择处理精度" className="flex items-center gap-0.5 rounded-[8px] bg-black/25 p-0.5">
          {motionQualityOptions.map(({ value, label }) => <button key={value} type="button" aria-pressed={motionCaptureQuality === value}
            title={motionCapturePresets[value].description} onClick={() => setMotionCaptureQuality(value)}
            className={`min-h-8 rounded-[6px] px-2.5 text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-white ${motionCaptureQuality === value ? 'bg-white/[.14] text-white' : 'text-secondary hover:bg-white/[.08] hover:text-ink'}`}>
            {label}
          </button>)}
        </div>
        {motionSupportStatus === 'checking' ? <span role="status" className="px-2 text-[10px] text-secondary">正在检查本机 GPU…</span> : null}
        {motionSupportStatus === 'ready' ? <span role="status" className="px-2 text-[10px] text-secondary">本机 GPU 已就绪</span> : null}
        {motionSupportError ? <span role="alert" className="max-w-[240px] px-2 text-[10px] leading-4 text-red-200">{motionSupportError}</span> : null}
        <button type="button" className="grid size-8 shrink-0 place-items-center rounded-[7px] text-secondary transition-colors hover:bg-white/[.08] hover:text-ink focus-visible:outline-2 focus-visible:outline-white"
          onClick={() => setMotionCaptureOpen(false)} aria-label="关闭深度捕捉设置" title="关闭"><X size={15} aria-hidden="true" /></button>
        <button type="button" disabled={motionSupportStatus !== 'ready' || !media?.url || busy || isGenerationBusy || isMediaUploading}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] bg-white px-3 text-[11px] font-semibold text-black transition-colors hover:bg-[#dedede] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40"
          onClick={createAndRunMotionCapture}>
          {motionSupportStatus === 'checking' ? <LoaderCircle size={13} className="animate-spin" aria-hidden="true" /> : <ScanLine size={14} aria-hidden="true" />}
          生成深度视频
        </button>
      </div>
    </NodeToolbar>
    {media ? <ElasticDialog trigger={previewTrigger} onDismiss={() => setPreviewTrigger(null)}
      className="h-[min(92dvh,1000px)] w-[min(94vw,1440px)] max-w-none overflow-hidden rounded-[18px] border border-[#272728] bg-[#101010] p-0 text-white shadow-[0_24px_100px_rgba(0,0,0,.7)]"
      aria-label={`素材预览：${media.name}`} backdrop="image">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex min-h-14 items-center gap-3 border-b border-[#272728] px-4">
          <span className="min-w-0 flex-1 truncate text-xs text-[#e7e9eb]" title={media.name}>{media.name}</span>
          <button type="button" data-dialog-focus className="grid size-9 place-items-center rounded-[10px] border border-[#272728] bg-black text-white hover:bg-white/[.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            onClick={() => setPreviewTrigger(null)} aria-label="关闭预览"><X size={17} aria-hidden="true" /></button>
        </header>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-black/50 p-4">
          {media.kind === 'image' ? <img className="max-h-full max-w-full object-contain" src={getImagePreviewUrl(media)} alt={media.name} />
            : media.kind === 'video' ? <video className="max-h-full max-w-full" src={getWorkflowMediaUrl(media)} controls playsInline preload="metadata" aria-label={media.name} />
              : media.kind === 'audio' ? <audio className="w-full max-w-2xl" src={getWorkflowMediaUrl(media)} controls preload="metadata" aria-label={media.name} />
                : <div className="max-w-md text-center text-sm leading-6 text-secondary">暂不支持预览此文件格式。可以下载后查看。</div>}
        </div>
      </div>
    </ElasticDialog> : null}
  </>;
}
