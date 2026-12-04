'use client';

import { Grid2X2, LoaderCircle, Scissors, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { NodeToolbar, Position, useReactFlow, useStore } from '@xyflow/react';
import { shallow } from 'zustand/shallow';
import { createStoryboardFrameName, getSupportedImageMimeType } from '@/features/image-generation/references';
import { getStoryboardSourceNodes, getStoryboardSourceOptions, getSelectedStoryboardSource, directStoryboardSourceValue } from '@/features/storyboard/source';
import { StoryboardGridPreview } from './StoryboardGridPreview';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import type { StoryboardFrame, WorkflowNode } from '@/lib/workflow-types';
import { prepareMaterialFiles, uploadMaterials } from '@/components/canvas/nodes/material/material-import';

const storyboardImageAccept = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';

function loadSourceImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (url.startsWith('http')) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法读取分镜图片。请确认图片已加载，或先上传图片素材再试。'));
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('无法导出裁切结果，请换一张图片后重试。'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}

export function StoryboardToolbar({ id, data }: { id: string; data: WorkflowNode['data'] }) {
  const flow = useReactFlow<WorkflowNode>();
  const sourceNodes = useStore((state) => {
    return getStoryboardSourceNodes(state.nodes as WorkflowNode[], state.edges, id);
  }, shallow);
  const sourceOptions = getStoryboardSourceOptions(data, sourceNodes);
  const source = getSelectedStoryboardSource(data, sourceOptions);
  const sourceNode = source?.node;
  const sourceMedia = source?.media;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | null>(null);
  const [isCropping, setIsCropping] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [notice, setNotice] = useState('');
  const rows = Math.max(1, Math.min(6, data.storyboardRows ?? 2));
  const columns = Math.max(1, Math.min(6, data.storyboardColumns ?? 2));
  const frameCount = rows * columns;
  const frames = useMemo(() => data.storyboardFrames ?? [], [data.storyboardFrames]);

  useEffect(() => () => uploadController.current?.abort(), []);

  const updateGrid = (nextRows: number, nextColumns: number) => {
    flow.updateNodeData(id, { storyboardRows: nextRows, storyboardColumns: nextColumns });
  };

  const selectSource = (value: string) => {
    const nextIsDirect = value === directStoryboardSourceValue;
    const nextNodeId = nextIsDirect ? undefined : value;
    if (nextIsDirect === Boolean(data.storyboardSourceIsDirect) && nextNodeId === data.storyboardSourceNodeId) return;
    flow.updateNodeData(id, {
      storyboardSourceNodeId: nextNodeId,
      storyboardSourceIsDirect: nextIsDirect,
      storyboardFrames: undefined,
    });
    setNotice('');
  };

  const uploadSourceImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const [file] = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!file) return;
    const mimeType = getSupportedImageMimeType(file.type, file.name);
    if (!mimeType) {
      setUploadError('请选择 PNG、JPEG 或 WebP 图片。');
      return;
    }
    if (isCropping || isUploading) return;

    try {
      prepareMaterialFiles([file]);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : '图片文件无效，请重新选择。');
      return;
    }

    const controller = new AbortController();
    uploadController.current = controller;
    setIsUploading(true);
    setUploadError('');
    try {
      const [uploaded] = await uploadMaterials([file], controller.signal);
      if (!uploaded || uploaded.kind !== 'image') throw new Error('上传结果中没有图片，请重试。');
      flow.updateNodeData(id, {
        media: { ...uploaded, mimeType, kind: 'image' },
        storyboardSourceNodeId: undefined,
        storyboardSourceIsDirect: true,
        storyboardFrames: undefined,
      });
      setNotice('原图已上传。');
    } catch (error) {
      if (!controller.signal.aborted) setUploadError(error instanceof Error ? error.message : '图片上传失败，请重试。');
    } finally {
      if (uploadController.current === controller) uploadController.current = null;
      setIsUploading(false);
    }
  };

  const cropStoryboard = async () => {
    if (!sourceMedia?.url || isCropping || isUploading) return;
    setIsCropping(true);
    setNotice('正在裁切分镜图…');
    try {
      const image = await loadSourceImage(getWorkflowMediaUrl(sourceMedia));
      const cellWidth = image.naturalWidth / columns;
      const cellHeight = image.naturalHeight / rows;
      const nextFrames: StoryboardFrame[] = [];
      const frameBlobs: Blob[] = [];
      const frameSource = sourceNode?.data ?? {
        kind: 'material' as const,
        title: sourceMedia.name.replace(/\.[^.]+$/u, ''),
        referenceName: undefined,
      };

      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const left = Math.round(column * cellWidth);
          const top = Math.round(row * cellHeight);
          const right = Math.round((column + 1) * cellWidth);
          const bottom = Math.round((row + 1) * cellHeight);
          const canvas = document.createElement('canvas');
          canvas.width = right - left;
          canvas.height = bottom - top;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('无法初始化图片裁切，请刷新页面后重试。');
          context.drawImage(image, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
          const index = row * columns + column + 1;
          const referenceName = createStoryboardFrameName(frameSource, row + 1, column + 1);
          const blob = await canvasToBlob(canvas);
          frameBlobs.push(blob);
          nextFrames.push({
            id: `${id}-frame-${index}`,
            referenceName,
            media: {
              name: `${referenceName}.png`,
              mimeType: 'image/png',
              url: URL.createObjectURL(blob),
              kind: 'image',
            },
            width: canvas.width,
            height: canvas.height,
            row: row + 1,
            column: column + 1,
          });
        }
      }

      const formData = new FormData();
      frameBlobs.forEach((blob, index) => formData.append('files', blob, nextFrames[index].media.name));
      let storedFrames: StoryboardFrame[];
      try {
        const response = await fetch('/api/storage/upload', { method: 'POST', body: formData });
        const result = await response.json() as { assets?: Array<{ url: string; mimeType: string; kind: string; name: string }>; error?: string };
        if (!response.ok || !result.assets || result.assets.length !== nextFrames.length) throw new Error(result.error || '分镜已裁切，但上传到 TOS 失败。');
        storedFrames = nextFrames.map((frame, index) => {
          URL.revokeObjectURL(frame.media.url);
          return { ...frame, media: { ...frame.media, ...result.assets![index], name: frame.media.name, kind: 'image' as const, storageUrl: result.assets![index].url } };
        });
      } catch (error) {
        storedFrames = nextFrames.map((frame) => ({ ...frame, media: { ...frame.media, uploadStatus: 'failed', uploadError: error instanceof Error ? error.message : 'TOS 上传失败。' } }));
        flow.updateNodeData(id, {
          storyboardSourceNodeId: sourceNode?.id,
          storyboardSourceIsDirect: !sourceNode,
          storyboardRows: rows,
          storyboardColumns: columns,
          storyboardFrames: storedFrames,
        });
        setNotice(error instanceof Error ? `已裁切 ${storedFrames.length} 张分镜，上传 TOS 失败：${error.message}` : `已裁切 ${storedFrames.length} 张分镜，但上传 TOS 失败。`);
        return;
      }

      flow.updateNodeData(id, {
        storyboardSourceNodeId: sourceNode?.id,
        storyboardSourceIsDirect: !sourceNode,
        storyboardRows: rows,
        storyboardColumns: columns,
        storyboardFrames: storedFrames,
      });
      setNotice(`已裁切 ${storedFrames.length} 张分镜并保存到火山 TOS。`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '分镜裁切失败，请重试。');
    } finally {
      setIsCropping(false);
    }
  };

  const uploadButton = (
    <button type="button" className="nodrag flex h-10 shrink-0 items-center justify-center gap-2 rounded-[10px] border border-white/[.12] bg-white/[.07] px-3 text-xs font-medium text-ink transition-colors hover:bg-white/[.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50"
      onClick={() => fileInputRef.current?.click()} disabled={isCropping || isUploading} aria-label="直接上传分镜原图">
      {isUploading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Upload size={14} aria-hidden="true" />}
      {isUploading ? '上传中…' : '上传图片'}
    </button>
  );

  return (
    <NodeToolbar position={Position.Bottom} offset={22} align="center" className="nodrag nopan !z-50 w-[min(500px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">
      <div data-node-config-panel className="nodrag nowheel max-h-[calc(100vh-220px)] overflow-y-auto rounded-[22px] border border-white/[.16] bg-panel/95 p-5 shadow-[0_18px_60px_rgba(0,0,0,.42)] backdrop-blur-xl">
        <input ref={fileInputRef} type="file" accept={storyboardImageAccept} className="hidden" aria-label="上传分镜原图"
          disabled={isCropping || isUploading} onChange={(event) => { void uploadSourceImage(event); }} />
        <div className="mb-4">
          <div className="text-xs font-bold text-ink">分镜图裁切</div>
          <div className="mt-1 text-[10px] leading-5 text-muted">按原图网格拆分独立分镜，之后可在视频节点里单独 @ 引用。</div>
        </div>
        {sourceOptions.length > 0 ? (
          <div className="mb-3">
            <span className="mb-1.5 block text-[10px] font-medium text-muted">分镜图片</span>
            <div className="flex min-w-0 gap-2">
              <select
                className="nodrag nowheel h-10 min-w-0 flex-1 rounded-[10px] border border-white/[.14] bg-surface px-3 text-xs text-[#e7e9eb] outline-none focus:border-white/50 focus:ring-2 focus:ring-white/[.08] disabled:opacity-50"
                value={source?.value ?? ''}
                onChange={(event) => selectSource(event.target.value)}
                aria-label="选择要裁切的分镜图片"
                disabled={isUploading || isCropping}
              >
                {sourceOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              {uploadButton}
            </div>
          </div>
        ) : (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-[10px] border border-dashed border-white/[.15] bg-black/20 px-3 py-3 text-[10px] text-muted">
            <div className="flex min-w-0 items-center gap-2">
              <Grid2X2 size={15} className="shrink-0" aria-hidden="true" />
              <span>连接图片节点，或直接上传一张原图。</span>
            </div>
            {uploadButton}
          </div>
        )}
        {sourceMedia?.url ? (
          <div className="mb-3 rounded-[12px] border border-white/[.1] bg-black/15 p-2">
            <span className="mb-2 block truncate text-[10px] text-muted" title={sourceMedia.name}>原图预览 · {sourceMedia.name}</span>
            <StoryboardGridPreview src={getWorkflowMediaUrl(sourceMedia)} alt={sourceMedia.name} rows={rows} columns={columns} maxHeight={230} />
          </div>
        ) : null}
        {uploadError ? <p role="alert" className="mb-3 text-[10px] leading-5 text-red-200">{uploadError}</p> : null}

        <div className="grid grid-cols-2 gap-2.5">
          <label className="block">
            <span className="mb-1.5 block text-[10px] font-medium text-muted">行数</span>
            <select className="nodrag nowheel h-10 w-full rounded-[10px] border border-white/[.14] bg-surface px-3 text-xs text-[#e7e9eb] outline-none focus:border-white/50 disabled:opacity-50" value={rows} onChange={(event) => updateGrid(Number(event.target.value), columns)} aria-label="分镜网格行数" disabled={isCropping || isUploading}>
              {Array.from({ length: 6 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value} 行</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[10px] font-medium text-muted">列数</span>
            <select className="nodrag nowheel h-10 w-full rounded-[10px] border border-white/[.14] bg-surface px-3 text-xs text-[#e7e9eb] outline-none focus:border-white/50 disabled:opacity-50" value={columns} onChange={(event) => updateGrid(rows, Number(event.target.value))} aria-label="分镜网格列数" disabled={isCropping || isUploading}>
              {Array.from({ length: 6 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value} 列</option>)}
            </select>
          </label>
        </div>
        <button type="button" className="nodrag mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-[10px] border border-white/[.1] bg-white/10 text-xs font-semibold text-white transition hover:bg-white/[.16] disabled:cursor-not-allowed disabled:opacity-45" onClick={cropStoryboard} disabled={!sourceMedia?.url || isCropping || isUploading}>
          {isCropping ? <LoaderCircle className="animate-spin" size={15} /> : <Scissors size={15} />}
          {isCropping ? '正在裁切…' : `裁切为 ${frameCount} 张分镜`}
        </button>
        {frames.length > 0 ? <p className="mb-0 mt-2 text-[10px] text-muted">当前已有 {frames.length} 张分镜；重新裁切会替换这些结果。</p> : null}
        {notice ? <p className="mb-0 mt-2 text-[10px] leading-5 text-muted" role="status">{notice}</p> : null}
      </div>
    </NodeToolbar>
  );
}
