'use client';

import { NodeResizeControl, NodeToolbar, Position, ResizeControlVariant, useReactFlow, type NodeProps } from '@xyflow/react';
import { ArrowUp, FileImage, FileText, ImageIcon, LoaderCircle, Maximize2, Minimize2, Music2, Orbit, Plus, Sparkles, Video, X } from 'lucide-react';
import { useCallback, useContext, useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { ConfigSelect } from '@/components/canvas/nodes/shared/ConfigSelect';
import { NodeVideoPreview } from '@/components/canvas/nodes/shared/NodeVideoPreview';
import { GeneratedImageActions } from '@/components/canvas/nodes/image/GeneratedImageActions';
import { GeneratedImageGallery } from '@/components/canvas/nodes/image/GeneratedImageGallery';
import { ImageGenerationToolbar } from '@/components/canvas/nodes/image/ImageGenerationToolbar';
import { StoryboardFrameActions } from '@/components/canvas/nodes/storyboard/StoryboardFrameActions';
import { DrawingToolbar } from '@/components/canvas/nodes/draw/DrawingToolbar';
import { OpenMaterialPickerContext } from '@/components/canvas/nodes/material/material-import';
import { MotionCaptureNode } from '@/components/canvas/nodes/motion/MotionCaptureNode';
import { MarkdownMessage } from '@/components/agent/MarkdownMessage';
import { PanoramaGenerationToolbar } from '@/components/canvas/nodes/panorama/PanoramaGenerationToolbar';
import { PanoramaViewer } from '@/components/canvas/nodes/panorama/PanoramaViewer';
import { StoryboardToolbar } from '@/components/canvas/nodes/storyboard/StoryboardToolbar';
import { VideoGenerationToolbar } from '@/components/canvas/nodes/video/VideoGenerationToolbar';
import { VideoToGifPanel } from '@/components/canvas/nodes/video/VideoToGifPanel';
import { WorkflowNodeSurface } from '@/components/canvas/WorkflowNodeSurface';
import { WorkflowNodeName } from '@/components/canvas/WorkflowNodeName';
import { WorkflowNodeIcon } from '@/components/canvas/WorkflowNodeIcon';
import { UploadStatusOverlay } from '@/components/canvas/nodes/shared/UploadStatusOverlay';
import { Iconfont } from '@/components/Iconfont';
import { WorkflowNodeActions, type ImageNodeTool } from '@/components/canvas/nodes/shared/WorkflowNodeActions';
import { ImageCropEditor } from '@/components/canvas/nodes/image/ImageCropEditor';
import { ImageAnnotationEditor } from '@/components/canvas/nodes/image/ImageAnnotationEditor';
import { ImageEraseEditor } from '@/components/canvas/nodes/image/ImageEraseEditor';
import { captureDialogTrigger } from '@/components/ElasticDialog';
import { GenerationPanelDialog } from '@/components/canvas/nodes/shared/GenerationPanelDialog';
import styles from '@/components/canvas/nodes/shared/GenerationControls.module.css';
import { GenerationLoading } from '@/components/workspace/GenerationLoading';
import { getImagePreviewUrl, getWorkflowMediaUrl } from '@/lib/media-url';
import { prepareMaterialFiles, uploadMaterials } from '@/components/canvas/nodes/material/material-import';
import { storageUploadAccept } from '@/lib/storage-upload-files';
import { useVideoTask } from '@/features/video-generation/use-video-task';
import { getEditableImageSource } from '@/features/layer-editing/image-crop-workflow';
import type { WorkflowNode } from '@/lib/workflow-types';

const textNodeResizeControls = [
  { position: 'top-left', translate: '0 0', resizeDirection: undefined, kind: 'corner' },
  { position: 'top', translate: undefined, resizeDirection: 'vertical', kind: 'edge' },
  { position: 'top-right', translate: '-100% 0', resizeDirection: undefined, kind: 'corner' },
  { position: 'right', translate: undefined, resizeDirection: 'horizontal', kind: 'edge' },
  { position: 'bottom-right', translate: '-100% -100%', resizeDirection: undefined, kind: 'corner' },
  { position: 'bottom', translate: undefined, resizeDirection: 'vertical', kind: 'edge' },
  { position: 'bottom-left', translate: '0 -100%', resizeDirection: undefined, kind: 'corner' },
  { position: 'left', translate: undefined, resizeDirection: 'horizontal', kind: 'edge' },
] as const;

const genericNodeLabels: Record<WorkflowNode['data']['kind'], string> = {
  prompt: '文本节点',
  material: '素材输入',
  llm: '大模型配置',
  image: '图像生成设置',
  panorama: '全景生成设置',
  draw: '图层编辑设置',
  storyboard: '分镜裁切设置',
  motion: '动作捕捉设置',
  video: '视频生成设置',
  agent: 'Agent 配置',
};

function NodeOperationToolbar({ id, data }: { id: string; data: WorkflowNode['data'] }) {
  const flow = useReactFlow<WorkflowNode>();
  const [settings, setSettings] = useState(data.settings ?? {});
  const updateSetting = (key: string, value: string) => {
    const next = { ...settings, [key]: value };
    setSettings(next);
    flow.updateNodeData(id, { settings: next });
  };

  return (
    <NodeToolbar position={Position.Bottom} offset={18} align="center" className="nodrag nopan !z-50 w-[min(690px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">
      <div data-node-config-panel className="nodrag nowheel max-h-[calc(100vh-220px)] overflow-y-auto rounded-[18px] border border-white/[.16] bg-panel/95 p-4 shadow-[0_18px_60px_rgba(0,0,0,.42)] backdrop-blur-xl">
        <div className="mb-3 flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-[8px] border border-white/[.12] bg-white/[.05] text-secondary"><Sparkles size={14} /></span>
          <div><div className="text-xs font-bold text-ink">{genericNodeLabels[data.kind]}</div><div className="mt-0.5 text-[10px] text-muted">{data.title} 节点</div></div>
        </div>
        {data.kind === 'material' ? (
          <div className="rounded-[12px] border border-white/[.1] bg-black/15 px-3 py-3">
            <span className="mb-1 block text-[10px] font-medium tracking-[.08em] text-muted">当前素材</span>
            <span className="block truncate text-xs text-[#e1e3e5]" title={data.media?.name}>{data.media?.name ?? '尚未上传素材'}</span>
          </div>
        ) : (
          <label className="block">
            <span className="mb-1.5 block text-[10px] tracking-[.08em] text-muted">节点输入 / 指令</span>
            <textarea className="nodrag nowheel min-h-[86px] w-full resize-y rounded-[10px] border border-white/[.14] bg-black p-3 text-xs leading-[1.6] text-ink outline-none placeholder:text-[#687078] transition focus:border-white/50 focus:ring-2 focus:ring-white/[.08]" value={data.body} onChange={(event) => flow.updateNodeData(id, { body: event.target.value })} rows={3} aria-label={`${data.title}输入内容`} />
          </label>
        )}
        {data.kind === 'llm' || data.kind === 'agent' ? (
          <div className="mt-3 grid grid-cols-2 gap-2.5">
            <ConfigSelect label="API" value={settings.api ?? ''} placeholder="选择 API" options={[{ label: '默认 API', value: 'default' }, { label: '兼容 OpenAI', value: 'openai-compatible' }]} onChange={(value) => updateSetting('api', value)} />
            <ConfigSelect label="模型版本" value={settings.model ?? ''} placeholder="选择模型" options={[{ label: '默认模型', value: 'default-model' }, { label: 'doubao-seedream-5-0', value: 'doubao-seedream-5-0' }, { label: 'gpt-4.1', value: 'gpt-4.1' }]} onChange={(value) => updateSetting('model', value)} />
          </div>
        ) : null}
      </div>
    </NodeToolbar>
  );
}

function TextNodeToolbar({ id, data }: { id: string; data: WorkflowNode['data'] }) {
  const flow = useReactFlow<WorkflowNode>();
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState('');
  const [panelTrigger, setPanelTrigger] = useState<ReturnType<typeof captureDialogTrigger> | null>(null);
  const [promptDraft, setPromptDraft] = useState(data.body);
  const promptDraftRef = useRef(data.body);
  const promptFocused = useRef(false);
  const attachments = data.attachments ?? [];
  const hasPendingAttachments = attachments.some((attachment) => attachment.uploadStatus);
  const hasUploadingAttachments = attachments.some((attachment) => attachment.uploadStatus === 'uploading');
  const isUploading = uploading || hasUploadingAttachments;
  useEffect(() => {
    if (promptFocused.current) return;
    promptDraftRef.current = data.body;
    setPromptDraft(data.body);
  }, [data.body]);

  const addFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!files.length || uploadController.current || hasPendingAttachments) return;
    let prepared: ReturnType<typeof prepareMaterialFiles>;
    try {
      prepared = prepareMaterialFiles(files);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法上传素材。');
      return;
    }
    const controller = new AbortController();
    uploadController.current = controller;
    setUploading(true);
    setError('');
    let pending: NonNullable<WorkflowNode['data']['attachments']> = [];
    const pendingUrls = new Set<string>();
    try {
      pending = prepared.map(({ file, kind, mimeType }) => ({
        name: file.name,
        mimeType,
        kind,
        url: URL.createObjectURL(file),
        uploadStatus: 'uploading' as const,
      }));
      pending.forEach(({ url }) => pendingUrls.add(url));
      const current = flow.getNode(id)?.data.attachments ?? [];
      flow.updateNodeData(id, { attachments: [...current, ...pending] });
      const uploaded = await uploadMaterials(prepared.map(({ file }) => file), controller.signal);
      const currentNode = flow.getNode(id);
      if (currentNode) {
        flow.updateNodeData(id, { attachments: (currentNode.data.attachments ?? []).map((attachment) => {
          const index = pending.findIndex((item) => item.url === attachment.url);
          return index < 0 ? attachment : uploaded[index];
        }) });
      }
      requestAnimationFrame(() => pending.forEach(({ url }) => URL.revokeObjectURL(url)));
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : '素材上传失败，可移除后重新上传。';
        setError(message);
        const currentNode = flow.getNode(id);
        const currentAttachments = currentNode?.data.attachments ?? [];
        const retainedUrls = new Set(currentAttachments.map(({ url }) => url));
        if (currentNode) flow.updateNodeData(id, { attachments: currentAttachments.map((attachment) => pendingUrls.has(attachment.url)
          ? { ...attachment, uploadStatus: 'failed' as const, uploadError: message }
          : attachment) });
        pending.forEach(({ url }) => {
          if (!retainedUrls.has(url)) URL.revokeObjectURL(url);
        });
      }
    } finally {
      if (uploadController.current === controller) uploadController.current = null;
      setUploading(false);
    }
  };

  const removeAttachment = (index: number) => {
    const current = flow.getNode(id)?.data.attachments ?? [];
    const removed = current[index];
    if (removed?.url.startsWith('blob:')) URL.revokeObjectURL(removed.url);
    flow.updateNodeData(id, { attachments: current.filter((_, itemIndex) => itemIndex !== index) });
  };

  const analyze = async () => {
    const current = flow.getNode(id)?.data;
    const prompt = promptDraftRef.current;
    if (!current || (!prompt.trim() && !current.attachments?.length) || analyzing || isUploading
      || current.attachments?.some((attachment) => attachment.uploadStatus)) return;
    if (current.body !== prompt) flow.updateNodeData(id, { body: prompt });
    setAnalyzing(true);
    setError('');
    try {
      const response = await fetch('/api/vision/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, assets: current.attachments ?? [] }),
      });
      const result = await response.json() as { analysis?: string; error?: string };
      if (!response.ok || !result.analysis) throw new Error(result.error || '视觉分析失败，请重试。');
      flow.updateNodeData(id, { analysis: result.analysis });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '视觉分析失败，请重试。');
    } finally {
      setAnalyzing(false);
    }
  };

  const expanded = panelTrigger !== null;
  const panel = (
    <div data-node-config-panel className={`nodrag nowheel ${styles.panel} ${expanded ? styles.panelExpanded : ''}`}>
      <input ref={fileInput} hidden type="file" multiple accept={storageUploadAccept} onChange={(event) => { void addFiles(event); }} />
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5 overflow-x-auto overscroll-contain pb-1 pt-1 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]" aria-label="文本节点参考素材">
          {attachments.map((attachment, index) => {
            const Icon = attachment.kind === 'audio' ? Music2 : attachment.kind === 'video' ? Video : attachment.kind === 'file' ? FileText : ImageIcon;
            return <div key={`${attachment.url}-${index}`} className="group relative w-16 shrink-0" title={attachment.name}>
              <div className="relative grid size-16 place-items-center overflow-hidden rounded-xl border border-white/[.12] bg-white/[.035] text-secondary">
                {attachment.kind === 'image' ? <img src={getImagePreviewUrl(attachment)} alt={attachment.name} className="size-full object-cover" />
                  : attachment.kind === 'video' ? <video src={attachment.url} className="size-full object-cover" muted autoPlay loop playsInline preload="metadata" aria-hidden="true" />
                    : <Icon size={23} aria-hidden="true" />}
                {attachment.uploadStatus ? <UploadStatusOverlay status={attachment.uploadStatus} /> : null}
              </div>
              <span className="mt-1 block truncate text-[10px] text-secondary">{attachment.name}</span>
              <button type="button" disabled={uploading || analyzing} onClick={() => removeAttachment(index)} aria-label={`移除${attachment.name}`} title="移除素材"
                className="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full border border-line-strong bg-panel text-ink opacity-0 transition-opacity hover:bg-surface focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white group-hover:opacity-100 disabled:opacity-30 [@media(hover:none)]:opacity-100">
                <X size={12} aria-hidden="true" />
              </button>
            </div>;
          })}
          <button type="button" onClick={() => fileInput.current?.click()} aria-label="上传参考素材" title="上传参考素材" disabled={isUploading || analyzing || hasPendingAttachments}
            className="grid size-16 shrink-0 place-items-center rounded-xl border border-white/[.12] bg-white/[.035] text-secondary transition-colors hover:border-white/30 hover:bg-white/[.08] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50">
            {isUploading ? <span className="size-5 animate-spin rounded-full border-2 border-white/35 border-t-white" aria-label="素材上传中" /> : <Plus size={26} strokeWidth={1.5} aria-hidden="true" />}
          </button>
        </div>
        <button type="button" data-generation-panel-trigger={id} data-generation-panel-collapse={expanded ? '' : undefined}
          className="nodrag nopan mt-1 grid size-9 shrink-0 place-items-center rounded-[10px] text-secondary transition-colors hover:bg-white/[.08] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          aria-label={expanded ? '收起文本节点面板' : '展开文本节点面板'} title={expanded ? '收起面板' : '展开面板'} aria-expanded={expanded}
          onClick={(event) => setPanelTrigger(expanded ? null : captureDialogTrigger(event.currentTarget))}>
          {expanded ? <Minimize2 size={18} aria-hidden="true" /> : <Maximize2 size={18} aria-hidden="true" />}
        </button>
      </div>
      <textarea value={promptDraft} onFocus={() => { promptFocused.current = true; }} onBlur={() => {
        promptFocused.current = false;
        if (flow.getNode(id)?.data.body !== promptDraftRef.current) flow.updateNodeData(id, { body: promptDraftRef.current });
      }} onChange={(event) => {
        promptDraftRef.current = event.target.value;
        setPromptDraft(event.target.value);
      }}
        disabled={isUploading || analyzing} aria-label="视觉分析提示词" placeholder="描述你想分析的内容。添加文字、图片、视频、音频或 Markdown 文件作为参考。"
        className={`nodrag nowheel min-h-[112px] w-full resize-none rounded-[13px] bg-transparent px-3 py-2.5 text-[13px] leading-[1.75] text-[#e5e5e5] outline-none placeholder:text-muted ${expanded ? 'min-h-0 max-h-none flex-1' : 'max-h-52'}`} />
      <div className={styles.footer}>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink" aria-label="视觉模型">Doubao 2.0 Lite</span>
        <button type="button" className={styles.generateButton} onClick={() => void analyze()} disabled={analyzing || isUploading || hasPendingAttachments || (!promptDraft.trim() && !attachments.length)} aria-label={analyzing ? '正在分析' : '提交视觉分析'} title={analyzing ? '正在分析…' : '提交视觉分析'}>
          {analyzing ? <LoaderCircle className="animate-spin" size={19} aria-hidden="true" /> : <ArrowUp size={21} aria-hidden="true" />}
        </button>
      </div>
      {error ? <p role="alert" className="mt-2 text-[11px] leading-5 text-red-200">{error}</p> : null}
    </div>
  );

  return <>
    <NodeToolbar position={Position.Bottom} offset={22} align="center" className="nodrag nopan !z-50 w-[min(690px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">{expanded ? null : panel}</NodeToolbar>
    <GenerationPanelDialog trigger={panelTrigger} title="文本节点" onClose={() => setPanelTrigger(null)}>{expanded ? panel : null}</GenerationPanelDialog>
  </>;
}

export function WorkflowNodeCard({ id, data, selected, width, height }: NodeProps<WorkflowNode>) {
  const flow = useReactFlow<WorkflowNode>();
  const articleRef = useRef<HTMLElement>(null);
  const [gifSourceUrl, setGifSourceUrl] = useState<string | null>(null);
  const gifMedia = data.configOpen && data.media?.kind === 'video' && data.media.url === gifSourceUrl
    ? data.media
    : null;
  const closeVideoToGif = useCallback(() => setGifSourceUrl(null), []);
  useEffect(() => {
    if (!gifMedia) closeVideoToGif();
  }, [closeVideoToGif, gifMedia]);
  const [imageTool, setImageTool] = useState<{ tool: ImageNodeTool; url: string } | null>(null);
  const toolSource = getEditableImageSource(data);
  const activeImageTool = data.configOpen && imageTool && toolSource && imageTool.url === getWorkflowMediaUrl(toolSource) ? imageTool.tool : null;
  useEffect(() => {
    if (!activeImageTool) setImageTool(null);
  }, [activeImageTool]);
  const [isEditingAnalysis, setEditingAnalysis] = useState(false);
  const [analysisDraft, setAnalysisDraft] = useState(data.analysis ?? '');
  const analysisDraftRef = useRef(data.analysis ?? '');
  const analysisEditingRef = useRef(false);
  const analysisTextareaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (analysisEditingRef.current) return;
    analysisDraftRef.current = data.analysis ?? '';
    setAnalysisDraft(data.analysis ?? '');
  }, [data.analysis]);

  const startAnalysisEditing = () => {
    analysisDraftRef.current = data.analysis ?? '';
    setAnalysisDraft(data.analysis ?? '');
    analysisEditingRef.current = true;
    setEditingAnalysis(true);
    requestAnimationFrame(() => analysisTextareaRef.current?.focus({ preventScroll: true }));
  };

  const finishAnalysisEditing = () => {
    if (!analysisEditingRef.current) return;
    analysisEditingRef.current = false;
    setEditingAnalysis(false);
    if ((flow.getNode(id)?.data.analysis ?? '') !== analysisDraftRef.current) {
      flow.updateNodeData(id, { analysis: analysisDraftRef.current });
    }
  };

  const cancelAnalysisEditing = () => {
    analysisEditingRef.current = false;
    const currentAnalysis = flow.getNode(id)?.data.analysis ?? '';
    analysisDraftRef.current = currentAnalysis;
    setAnalysisDraft(currentAnalysis);
    setEditingAnalysis(false);
  };
  useVideoTask(id, data.kind === 'video' ? data.videoTaskId : undefined, data.videoGenerationStatus === 'generating' || data.videoGenerationStatus === 'cancelled', flow);
  const openMaterialPicker = useContext(OpenMaterialPickerContext);
  const isMaterial = data.kind === 'material';
  const generatingPanorama = data.kind === 'panorama' && data.imageGenerationStatus === 'generating';
  const generatingVideo = data.kind === 'video' && data.videoGenerationStatus === 'generating';
  const isWideNode = isMaterial || data.kind === 'prompt' || data.kind === 'image' || data.kind === 'panorama' || data.kind === 'draw' || data.kind === 'storyboard' || data.kind === 'motion' || data.kind === 'video';
  const storyboardFrames = data.kind === 'storyboard'
    ? [...(data.storyboardFrames ?? [])].sort((a, b) => a.row - b.row || a.column - b.column)
    : [];
  // Use the cropped grid, so changing draft settings doesn't rearrange existing results.
  const storyboardColumns = Math.max(1, ...storyboardFrames.map((frame) => frame.column));

  const saveMediaDuration = (event: { currentTarget: HTMLMediaElement }) => {
    const durationSeconds = event.currentTarget.duration;
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return;
    const media = flow.getNode(id)?.data.media;
    const sourceUrl = event.currentTarget.getAttribute('src');
    if (!media || sourceUrl !== media.url) return;
    if (media && Math.abs((media.durationSeconds ?? 0) - durationSeconds) > 0.05) {
      flow.updateNodeData(id, { media: { ...media, durationSeconds } });
    }
  };

  return (
    <>
      {data.configOpen && !activeImageTool && data.kind !== 'motion' && data.kind !== 'material' ? (
        data.kind === 'image'
          ? <ImageGenerationToolbar id={id} data={data} />
          : data.kind === 'panorama'
            ? <PanoramaGenerationToolbar id={id} data={data} />
          : data.kind === 'draw'
            ? <DrawingToolbar id={id} data={data} />
          : data.kind === 'video'
            ? <VideoGenerationToolbar id={id} data={data} hidden={Boolean(gifMedia)} />
          : data.kind === 'storyboard'
            ? <StoryboardToolbar id={id} data={data} />
          : data.kind === 'prompt'
            ? <TextNodeToolbar id={id} data={data} />
            : <NodeOperationToolbar id={id} data={data} />
      ) : null}
      {data.configOpen && !activeImageTool && (
        (data.kind === 'material' && Boolean(data.media?.url))
        || (data.kind === 'image' && Boolean(data.media?.url || data.generatedImages?.some((image) => image.url)))
        || (data.kind === 'video' && data.media?.kind === 'video' && Boolean(data.media.url))
      ) ? (
        <WorkflowNodeActions id={id} data={data} onReplace={() => openMaterialPicker(id)} onOpenVideoToGif={setGifSourceUrl}
          onSelectImageTool={(tool) => { if (toolSource) setImageTool({ tool, url: getWorkflowMediaUrl(toolSource) }); }} />
      ) : null}
      {gifMedia ? <VideoToGifPanel key={gifMedia.url} media={gifMedia} nodeRef={articleRef} onDismiss={closeVideoToGif} /> : null}
      <article
        ref={articleRef}
        className={`workflow-node group ${data.kind === 'prompt' ? 'flex h-full w-full min-h-0 min-w-0 flex-col' : storyboardFrames.length ? 'w-max' : isWideNode ? 'w-[360px]' : 'w-[320px]'} overflow-visible`}
        style={data.kind === 'prompt' ? { width: width && width > 0 ? width : 360, height: height && height > 0 ? height : 220 } : undefined}
        role={isMaterial ? 'group' : undefined}
      >
        <div data-node-drag-handle className="mb-2 flex h-6 shrink-0 cursor-grab items-center gap-2 px-1 active:cursor-grabbing">
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/[.15] bg-[#171717] text-[#d6d8da]">
            <WorkflowNodeIcon kind={data.kind} size={13} strokeWidth={1.8} />
          </span>
          <WorkflowNodeName id={id} data={data} reference={data.kind === 'draw'} />
          {data.kind === 'panorama' && data.media?.kind === 'image' ? (
            <GeneratedImageActions id={id} media={data.media} title={data.title} selected={selected} />
          ) : null}
          {data.kind === 'storyboard' && storyboardFrames.length ? (
            <GeneratedImageActions id={id} media={storyboardFrames[0].media} images={storyboardFrames.map((frame) => frame.media)} title={data.title} selected={selected} showPreview={false} />
          ) : null}
        </div>

        <WorkflowNodeSurface id={id} selected={selected} padded={!isWideNode}
          className={data.kind === 'prompt' ? 'flex min-h-0 flex-1 flex-col' : undefined}
          visualClassName={data.kind === 'prompt' ? 'flex min-h-0 flex-1 flex-col' : undefined}>
          {activeImageTool === 'erase' && toolSource ? (
            <ImageEraseEditor id={id} media={toolSource} onClose={() => setImageTool(null)} />
          ) : activeImageTool === 'annotation' && toolSource ? (
            <ImageAnnotationEditor id={id} media={toolSource} onClose={() => setImageTool(null)} />
          ) : activeImageTool === 'crop' && toolSource ? (
            <ImageCropEditor id={id} media={toolSource} onClose={() => setImageTool(null)} />
          ) : data.kind === 'prompt' ? (
            isEditingAnalysis ? (
              <textarea ref={analysisTextareaRef} className="nodrag nowheel min-h-0 w-full flex-1 resize-none overflow-y-auto overscroll-contain bg-transparent p-4 text-[14px] leading-7 text-[#e5e5e5] outline-none placeholder:text-muted [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]"
                value={analysisDraft} onChange={(event) => {
                  analysisDraftRef.current = event.target.value;
                  setAnalysisDraft(event.target.value);
                }} onBlur={finishAnalysisEditing} onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    cancelAnalysisEditing();
                  }
                }} aria-label="编辑视觉模型分析结果" placeholder="视觉分析结果将在这里显示" />
            ) : (
              <div role="group" aria-label="文本节点内容，双击编辑" tabIndex={0}
                onDoubleClick={(event) => {
                  if (event.target instanceof Element && event.target.closest('a, button')) return;
                  event.stopPropagation();
                  startAnalysisEditing();
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key !== 'Enter' && event.key !== 'F2') return;
                  event.preventDefault();
                  event.stopPropagation();
                  startAnalysisEditing();
                }}
                className="nowheel min-h-0 w-full flex-1 cursor-grab select-none overflow-y-auto overscroll-contain break-words bg-transparent p-4 text-[14px] leading-7 text-[#e5e5e5] outline-none placeholder:text-muted focus-visible:ring-1 focus-visible:ring-white/40 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]">
                {data.analysis ? <MarkdownMessage content={data.analysis} /> : <span className="text-muted">双击编辑文本</span>}
              </div>
            )
          ) : (
            data.kind === 'material' ? (
              data.media ? (
                <div className="relative">
                  <div className="group relative overflow-hidden rounded-[12px]">
                    {data.media.kind === 'image' ? (
                      <img className="nowheel block h-auto w-full object-contain" src={getImagePreviewUrl(data.media)} alt={data.media.name} draggable={false} />
                    ) : data.media.kind === 'video' ? (
                      <NodeVideoPreview key={data.media.url} src={data.media.url} label={data.media.name} onLoadedMetadata={saveMediaDuration} />
                    ) : data.media.kind === 'audio' ? (
                      <audio className="nodrag nowheel block w-full px-2 py-3" src={data.media.url} controls preload="metadata" aria-label={data.media.name} onLoadedMetadata={saveMediaDuration} />
                    ) : (
                      <div className="flex min-h-20 items-center gap-3 px-4 py-3 text-xs text-secondary"><FileImage size={20} />{data.media.name}</div>
                    )}
                    <span className={`pointer-events-none absolute right-2 top-2 rounded-[7px] border border-white/[.13] bg-black/70 px-2 py-1 text-[10px] font-medium text-[#ededed] transition-opacity ${data.media.kind === 'image' ? 'group-hover:opacity-0' : ''}`}>
                      {data.media.uploadStatus === 'uploading' ? '上传中…' : data.media.kind}
                    </span>
                    {data.media.uploadStatus ? <UploadStatusOverlay status={data.media.uploadStatus} /> : null}
                    <div className={data.media.kind === 'image' || data.media.kind === 'video'
                      ? 'pointer-events-none absolute left-2 top-2 max-w-[calc(100%_-_92px)] truncate rounded-md bg-black/70 px-2 py-1 text-[10px] text-ink opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
                      : 'truncate px-3 py-2 text-[10px] text-secondary'} title={data.media.name}>{data.media.name}</div>
                  </div>
                  {data.media.uploadStatus === 'failed' ? <div role="alert" className="px-3 py-2 text-[10px] leading-4 text-red-200">{data.media.uploadError ?? '上传 TOS 失败。'} · 生成时将尝试临时上传。</div> : null}
                </div>
              ) : (
                <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 px-3 text-center text-[11px] text-secondary">
                  <span className="grid size-11 place-items-center rounded-full bg-[#f4f4f6] text-[#171717]"><Plus size={22} strokeWidth={1.8} aria-hidden="true" /></span>
                  <span>点击上传素材</span>
                </div>
              )
            ) : data.kind === 'panorama' ? (
              <div className="relative">
                {data.media?.kind === 'image' ? (
                  <PanoramaViewer src={getImagePreviewUrl(data.media)} name={data.media.name} interactive={!generatingPanorama} />
                ) : (
                  <div aria-hidden={generatingPanorama || undefined} className="flex aspect-video flex-col items-center justify-center gap-2 text-[#a7a7a7]"><Orbit size={23} strokeWidth={1.5} /><span className="text-[10px]">生成后可拖动环视</span></div>
                )}
                <span className="absolute left-2 top-2 z-20 rounded-[7px] border border-white/[.13] bg-black/75 px-2 py-1 text-[10px] font-medium text-white">{data.referenceName ? `@${data.referenceName}` : '2:1 全景'}</span>
                {generatingPanorama ? <GenerationLoading kind="panorama" label="正在生成全景" /> : null}
                {data.imageGenerationStatus === 'failed' ? <div className="absolute inset-x-2 bottom-2 rounded-md bg-black/75 px-2 py-1.5 text-[10px] text-red-200">生成失败：{data.imageError}</div> : null}
              </div>
            ) : data.kind === 'image' ? (
              <GeneratedImageGallery id={id} data={data} />
            ) : data.kind === 'motion' ? <MotionCaptureNode id={id} data={data} /> : data.kind === 'video' ? (
              <>
                <div className="relative" style={data.media?.kind === 'video' ? undefined : { aspectRatio: (data.videoConfig?.aspectRatio ?? '16:9').replace(':', ' / ') }}>
                  <span className="absolute right-2 top-2 z-20 rounded-[7px] border border-white/[.13] bg-black/70 px-2.5 py-1.5 text-[10px] font-medium text-[#ededed]">video</span>
                  {data.media?.kind === 'video' ? (
                    <NodeVideoPreview key={data.media.url} src={data.media.url} label={data.media.name} disabled={generatingVideo} onLoadedMetadata={saveMediaDuration} />
                  ) : !generatingVideo ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-[#a7a7a7]"><WorkflowNodeIcon kind="video" size={22} /><span className="text-[10px]">生成结果预览</span></div>
                  ) : null}
                  {generatingVideo ? <GenerationLoading kind="video" label={data.videoGenerationStage || '正在生成视频'} /> : null}
                  {data.videoGenerationStatus === 'cancelled' ? <div className="absolute inset-x-2 bottom-2 rounded-md bg-black/75 px-2 py-1.5 text-[10px] text-secondary">已停止</div> : null}
                  {data.videoGenerationStatus === 'failed' ? <div className="absolute inset-x-2 bottom-2 rounded-md bg-black/75 px-2 py-1.5 text-[10px] text-red-200">生成失败：{data.videoError}</div> : null}
                </div>
              </>
            ) : data.kind === 'storyboard' ? (
              <div className="grid gap-3">
                {storyboardFrames.length ? (
                  <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${storyboardColumns}, 176px)` }}>
                    {storyboardFrames.map((frame, index) => (
                      <div key={frame.id} className="min-w-0 overflow-hidden" style={{ gridRow: frame.row, gridColumn: frame.column }}>
                        <div className="group/frame relative grid w-full place-items-center overflow-hidden" style={{ aspectRatio: `${frame.width} / ${frame.height}` }}>
                          <img className="absolute inset-0 h-full w-full object-contain" src={getImagePreviewUrl(frame.media)} alt={frame.referenceName} />
                          <span className="absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-1 text-[9px] font-medium text-white">{String(index + 1).padStart(2, '0')}</span>
                          <StoryboardFrameActions storyboardNodeId={id} frame={frame} />
                        </div>
                        <div className="truncate px-2 py-1.5 text-[10px] text-[#d4d4d4]" title={`@${frame.referenceName}`}>@{frame.referenceName}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 px-3 text-center text-[11px] text-secondary">
                    <WorkflowNodeIcon kind="storyboard" size={22} />
                    <span>裁切完成后，分镜会显示在这里。</span>
                  </div>
                )}
              </div>
            ) : data.kind === 'draw' ? (
              data.media?.kind === 'image' ? (
                <div className="relative">
                  <img className="block h-auto w-full" src={getImagePreviewUrl(data.media)} alt={data.media.name} />
                </div>
              ) : (
                <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 px-3 text-center text-[11px] text-secondary">
                  <WorkflowNodeIcon kind="draw" size={22} />
                  <span>连接图片素材或生图节点</span>
                </div>
              )
            ) : <><p className="mb-3 line-clamp-2 px-1 pt-1 text-xs leading-[1.6] text-[#d3d5d7]">{data.body}</p><span className="ml-1 inline-flex items-center gap-[5px] rounded-[7px] border border-white/[.14] px-2 py-1 text-[10px] text-[#d8dadd]"><Sparkles size={11} aria-hidden="true" /> ready</span></>
          )}
        </WorkflowNodeSurface>
      </article>
      {data.kind === 'prompt' && selected ? textNodeResizeControls.map(({ position, translate, resizeDirection, kind }) => (
        <NodeResizeControl key={position} position={position} variant={kind === 'edge' ? ResizeControlVariant.Line : ResizeControlVariant.Handle} minWidth={260} minHeight={180} resizeDirection={resizeDirection} className="nodrag nopan"
          style={kind === 'edge'
            ? { width: position === 'top' || position === 'bottom' ? '100%' : 14, height: position === 'top' || position === 'bottom' ? 14 : '100%', border: 0, background: 'transparent' }
            : { display: 'grid', width: 18, height: 18, placeItems: 'center', border: 0, borderRadius: 0, background: 'transparent', color: '#919497', translate }}>
          {position === 'bottom-right' ? <Iconfont name="icon-wenbenyu" className="mb-[6px] mr-[6px]" size={13} /> : null}
        </NodeResizeControl>
      )) : null}
    </>
  );
}

export const nodeTypes = {
  prompt: WorkflowNodeCard, material: WorkflowNodeCard, llm: WorkflowNodeCard,
  image: WorkflowNodeCard, panorama: WorkflowNodeCard, draw: WorkflowNodeCard, storyboard: WorkflowNodeCard, motion: WorkflowNodeCard, video: WorkflowNodeCard, agent: WorkflowNodeCard,
};
