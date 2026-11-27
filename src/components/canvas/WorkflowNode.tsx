'use client';

import { NodeToolbar, Position, useReactFlow, useStore, type NodeProps } from '@xyflow/react';
import { Bot, BrainCircuit, FileImage, Grid2X2, ImagePlus, MessageSquare, Orbit, Pencil, Plus, ScanLine, Sparkles, Video } from 'lucide-react';
import { useContext, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { shallow } from 'zustand/shallow';
import { ConfigSelect } from '@/components/canvas/nodes/shared/ConfigSelect';
import { PromptReferenceEditor, type PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { GeneratedImageActions } from '@/components/canvas/nodes/image/GeneratedImageActions';
import { GeneratedImageGallery } from '@/components/canvas/nodes/image/GeneratedImageGallery';
import { ImageGenerationToolbar } from '@/components/canvas/nodes/image/ImageGenerationToolbar';
import { DrawingToolbar } from '@/components/canvas/nodes/draw/DrawingToolbar';
import { OpenMaterialPickerContext } from '@/components/canvas/nodes/material/material-import';
import { MotionCaptureNode } from '@/components/canvas/nodes/motion/MotionCaptureNode';
import { PanoramaGenerationToolbar } from '@/components/canvas/nodes/panorama/PanoramaGenerationToolbar';
import { PanoramaViewer } from '@/components/canvas/nodes/panorama/PanoramaViewer';
import { StoryboardToolbar } from '@/components/canvas/nodes/storyboard/StoryboardToolbar';
import { VideoGenerationToolbar } from '@/components/canvas/nodes/video/VideoGenerationToolbar';
import { WorkflowNodeSurface } from '@/components/canvas/WorkflowNodeSurface';
import { WorkflowNodeName } from '@/components/canvas/WorkflowNodeName';
import { GenerationLoading } from '@/components/workspace/GenerationLoading';
import { findDuplicateReferenceNames, getSupportedImageMimeType, referenceNamePattern } from '@/features/image-generation/references';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import { useVideoTask } from '@/features/video-generation/use-video-task';
import type { WorkflowNode } from '@/lib/workflow-types';

const nodeIcons = { prompt: MessageSquare, material: FileImage, llm: BrainCircuit, image: ImagePlus, draw: Pencil, panorama: Orbit, storyboard: Grid2X2, motion: ScanLine, video: Video, agent: Bot };
const removeImageIcon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23e7e9eb' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M18 6 6 18'/%3E%3Cpath d='m6 6 12 12'/%3E%3C/svg%3E";

const genericNodeLabels: Record<WorkflowNode['data']['kind'], string> = {
  prompt: '提示词编辑',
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
    <NodeToolbar position={Position.Bottom} offset={18} align="center" className="nodrag nopan !z-50 w-[min(480px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">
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
        ) : data.kind === 'prompt' ? (
          <label className="block">
            <span className="mb-1.5 block text-[10px] tracking-[.08em] text-muted">提示词内容</span>
            <PromptNodeInput id={id} data={data} />
          </label>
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

function PromptNodeInput({ id, data, integrated = false }: { id: string; data: WorkflowNode['data']; integrated?: boolean }) {
  const flow = useReactFlow<WorkflowNode>();
  const connectedMaterialNodes = useStore((state) => {
    const sourceIds = new Set(state.edges.filter((edge) => edge.target === id).map((edge) => edge.source));
    return (state.nodes as WorkflowNode[]).filter((node) => sourceIds.has(node.id)
      && node.data.kind === 'material' && node.data.media?.kind === 'image');
  }, shallow);
  const duplicateNames = useMemo(() => findDuplicateReferenceNames(connectedMaterialNodes), [connectedMaterialNodes]);
  const candidates = useMemo<PromptReferenceCandidate[]>(() => connectedMaterialNodes.flatMap((node) => {
    const media = node.data.media;
    if (media?.kind !== 'image') return [];
    const referenceName = node.data.referenceName?.trim() ?? '';
    const mimeType = getSupportedImageMimeType(media.mimeType, media.name) ?? '';
    const isDuplicate = duplicateNames.some((name) => name.toLocaleLowerCase() === referenceName.toLocaleLowerCase());
    return [{
      nodeId: node.id,
      referenceName,
      fileName: media.name,
      mediaKind: 'image',
      mimeType,
      url: media.url,
      storageUrl: media.storageUrl,
      canReference: Boolean(mimeType && referenceName && referenceNamePattern.test(referenceName) && !isDuplicate),
    }];
  }), [connectedMaterialNodes, duplicateNames]);

  return (
    <PromptReferenceEditor
      integrated={integrated}
      value={data.body}
      candidates={candidates}
      onChange={(value) => flow.updateNodeData(id, { body: value })}
      ariaLabel="提示词内容"
      placeholder="输入提示词，输入 @ 可引用已连接的图片素材…"
    />
  );
}

export function WorkflowNodeCard({ id, data, selected }: NodeProps<WorkflowNode>) {
  const flow = useReactFlow<WorkflowNode>();
  useVideoTask(id, data.kind === 'video' ? data.videoTaskId : undefined, data.videoGenerationStatus === 'generating', flow);
  const openMaterialPicker = useContext(OpenMaterialPickerContext);
  const Icon = nodeIcons[data.kind];
  const isMaterial = data.kind === 'material';
  const isEmptyMaterial = isMaterial && !data.media;
  const generatingPanorama = data.kind === 'panorama' && data.imageGenerationStatus === 'generating';
  const generatingVideo = data.kind === 'video' && data.videoGenerationStatus === 'generating';
  const isWideNode = isMaterial || data.kind === 'image' || data.kind === 'panorama' || data.kind === 'draw' || data.kind === 'storyboard' || data.kind === 'motion' || data.kind === 'video';
  const storyboardFrames = data.kind === 'storyboard'
    ? [...(data.storyboardFrames ?? [])].sort((a, b) => a.row - b.row || a.column - b.column)
    : [];
  // Use the cropped grid, so changing draft settings doesn't rearrange existing results.
  const storyboardColumns = Math.max(1, ...storyboardFrames.map((frame) => frame.column));

  const handleNodeClick = (event: MouseEvent<HTMLElement>) => {
    if (!isEmptyMaterial || (event.target instanceof Element && event.target.closest('button,audio,video,input,select,textarea,.react-flow__handle,[data-no-upload-click]'))) return;
    openMaterialPicker(id);
  };

  const handleNodeKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!isEmptyMaterial || (event.key !== 'Enter' && event.key !== ' ')) return;
    if (event.target instanceof Element && event.target.closest('button,audio,video,input,select,textarea,.react-flow__handle,[data-no-upload-click]')) return;
    event.preventDefault();
    openMaterialPicker(id);
  };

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

  const removeImage = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    flow.updateNodeData(id, { body: '拖入图片、视频或音频素材', media: undefined, referenceName: undefined });
  };

  return (
    <>
      {data.configOpen && data.kind !== 'motion' && data.kind !== 'material' ? (
        data.kind === 'image'
          ? <ImageGenerationToolbar id={id} data={data} />
          : data.kind === 'panorama'
            ? <PanoramaGenerationToolbar id={id} data={data} />
          : data.kind === 'draw'
            ? <DrawingToolbar id={id} data={data} />
          : data.kind === 'video'
            ? <VideoGenerationToolbar id={id} data={data} />
          : data.kind === 'storyboard'
            ? <StoryboardToolbar id={id} data={data} />
            : <NodeOperationToolbar id={id} data={data} />
      ) : null}
      <article
        className={`workflow-node group ${storyboardFrames.length ? 'w-max' : isWideNode ? 'w-[360px]' : 'w-[320px]'} overflow-visible ${isEmptyMaterial ? 'cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white' : ''}`}
        onClick={handleNodeClick}
        onKeyDown={handleNodeKeyDown}
        role={isMaterial ? 'group' : undefined}
        tabIndex={isEmptyMaterial ? 0 : undefined}
        aria-label={isEmptyMaterial ? '上传素材' : undefined}
      >
        <div className="mb-2 flex h-6 items-center gap-2 px-1">
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/[.15] bg-[#171717] text-[#d6d8da]">
            <Icon size={13} strokeWidth={1.8} aria-hidden="true" />
          </span>
          <WorkflowNodeName id={id} data={data} reference={data.kind === 'draw'} />
          {(data.kind === 'image' || data.kind === 'panorama') && data.media?.kind === 'image' ? (
            <GeneratedImageActions media={data.media} images={data.kind === 'image' ? data.generatedImages : undefined} title={data.title} selected={selected} />
          ) : null}
          {isMaterial && (data.media?.kind === 'image' || data.media?.kind === 'video' || data.media?.kind === 'audio') ? (
            <button
              type="button"
              className={`nodrag nopan ml-auto grid h-8 w-8 shrink-0 place-items-center rounded-[9px] border border-white/25 bg-black text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`}
              onClick={removeImage}
              aria-label="移除素材"
              title="移除素材"
            >
              <img className="h-4 w-4" src={removeImageIcon} alt="" />
            </button>
          ) : null}
        </div>

        <WorkflowNodeSurface id={id} selected={selected} padded={!isWideNode}>
          {data.kind === 'prompt' ? (
            <PromptNodeInput id={id} data={data} integrated />
          ) : (
            data.kind === 'material' ? (
              data.media ? (
                <div className="relative">
                  {data.media.kind === 'image' ? (
                    <img className="nowheel block h-auto w-full object-contain" src={data.media.url} alt={data.media.name} draggable={false} />
                  ) : data.media.kind === 'video' ? (
                    <video className="nowheel block h-auto w-full cursor-grab object-contain active:cursor-grabbing" src={data.media.url} controls preload="metadata" aria-label={data.media.name} draggable={false} onLoadedMetadata={saveMediaDuration} />
                  ) : data.media.kind === 'audio' ? (
                    <audio className="nodrag nowheel block w-full px-2 py-3" src={data.media.url} controls preload="metadata" aria-label={data.media.name} onLoadedMetadata={saveMediaDuration} />
                  ) : (
                    <div className="flex min-h-20 items-center gap-3 px-4 py-3 text-xs text-secondary"><FileImage size={20} />{data.media.name}</div>
                  )}
                  <span className={`pointer-events-none absolute right-2 top-2 rounded-[7px] border border-white/[.13] bg-black/70 px-2 py-1 text-[10px] font-medium text-[#ededed] transition-opacity ${data.media.kind === 'image' ? 'group-hover:opacity-0' : ''}`}>
                    {data.media.uploadStatus === 'uploading' ? '上传中…' : data.media.kind}
                  </span>
                  <div className={data.media.kind === 'image' || data.media.kind === 'video'
                    ? 'pointer-events-none absolute left-2 top-2 max-w-[calc(100%_-_92px)] truncate rounded-md bg-black/70 px-2 py-1 text-[10px] text-ink opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
                    : 'truncate px-3 py-2 text-[10px] text-secondary'} title={data.media.name}>{data.media.name}</div>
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
                  <PanoramaViewer src={getWorkflowMediaUrl(data.media)} name={data.media.name} interactive={!generatingPanorama} />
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
                    <video inert={generatingVideo} className="nowheel block h-auto w-full cursor-grab object-contain active:cursor-grabbing" src={data.media.url} controls preload="metadata" draggable={false} aria-label={data.media.name} onLoadedMetadata={saveMediaDuration} />
                  ) : !generatingVideo ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-[#a7a7a7]"><Video size={22} strokeWidth={1.5} /><span className="text-[10px]">生成结果预览</span></div>
                  ) : null}
                  {generatingVideo ? <GenerationLoading kind="video" label={data.videoGenerationStage || '正在生成视频'} /> : null}
                  {data.videoGenerationStatus === 'failed' ? <div className="absolute inset-x-2 bottom-2 rounded-md bg-black/75 px-2 py-1.5 text-[10px] text-red-200">生成失败：{data.videoError}</div> : null}
                </div>
                {data.body ? <p className="line-clamp-2 px-3 py-2 text-[11px] leading-[1.55] text-secondary">{data.body}</p> : null}
              </>
            ) : data.kind === 'storyboard' ? (
              storyboardFrames.length ? (
                <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${storyboardColumns}, 176px)` }}>
                  {storyboardFrames.map((frame, index) => (
                    <div key={frame.id} className="min-w-0 overflow-hidden" style={{ gridRow: frame.row, gridColumn: frame.column }}>
                      <div className="relative grid w-full place-items-center overflow-hidden" style={{ aspectRatio: `${frame.width} / ${frame.height}` }}>
                        <img className="absolute inset-0 h-full w-full object-contain" src={frame.media.url} alt={frame.referenceName} />
                        <span className="absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-1 text-[9px] font-medium text-white">{String(index + 1).padStart(2, '0')}</span>
                      </div>
                      <div className="truncate px-2 py-1.5 text-[10px] text-[#d4d4d4]" title={`@${frame.referenceName}`}>@{frame.referenceName}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 px-3 text-center text-[11px] text-secondary">
                  <Grid2X2 size={22} strokeWidth={1.5} />
                  <span>连接分镜图后设置行列并裁切</span>
                </div>
              )
            ) : data.kind === 'draw' ? (
              data.media?.kind === 'image' ? (
                <div className="relative">
                  <img className="block h-auto w-full" src={data.media.url} alt={data.media.name} />
                </div>
              ) : (
                <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 px-3 text-center text-[11px] text-secondary">
                  <Pencil size={22} strokeWidth={1.5} />
                  <span>连接图片素材或生图节点</span>
                </div>
              )
            ) : <><p className="mb-3 line-clamp-2 px-1 pt-1 text-xs leading-[1.6] text-[#d3d5d7]">{data.body}</p><span className="ml-1 inline-flex items-center gap-[5px] rounded-[7px] border border-white/[.14] px-2 py-1 text-[10px] text-[#d8dadd]"><Sparkles size={11} aria-hidden="true" /> ready</span></>
          )}
        </WorkflowNodeSurface>
      </article>
    </>
  );
}

export const nodeTypes = {
  prompt: WorkflowNodeCard, material: WorkflowNodeCard, llm: WorkflowNodeCard,
  image: WorkflowNodeCard, panorama: WorkflowNodeCard, draw: WorkflowNodeCard, storyboard: WorkflowNodeCard, motion: WorkflowNodeCard, video: WorkflowNodeCard, agent: WorkflowNodeCard,
};
