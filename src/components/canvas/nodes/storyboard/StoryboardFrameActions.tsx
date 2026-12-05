'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, LoaderCircle, MoreHorizontal, Split } from 'lucide-react';
import { useReactFlow } from '@xyflow/react';
import { createNodeData } from '@/components/canvas/node-palette';
import { createUniqueReferenceName } from '@/features/image-generation/references';
import type { StoryboardFrame, WorkflowNode } from '@/lib/workflow-types';

export function StoryboardFrameActions({ storyboardNodeId, frame }: {
  storyboardNodeId: string;
  frame: StoryboardFrame;
}) {
  const flow = useReactFlow<WorkflowNode>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const downloadController = useRef<AbortController | null>(null);
  const canSplitOut = !flow.getNode(frame.id);

  useEffect(() => () => downloadController.current?.abort(), []);
  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!containerRef.current?.contains(target) && !menuRef.current?.contains(target)) setMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const download = async () => {
    if (downloadController.current || frame.media.kind !== 'image') return;
    const controller = new AbortController();
    downloadController.current = controller;
    setIsDownloading(true);
    setDownloadError('');
    try {
      const { prepareImageDownload, saveImageDownload } = await import('@/features/image-generation/download');
      const result = await prepareImageDownload([frame.media], frame.referenceName, controller.signal);
      controller.signal.throwIfAborted();
      saveImageDownload(result);
      setMenuOpen(false);
    } catch (error) {
      if (!controller.signal.aborted) setDownloadError(error instanceof Error ? error.message : '分镜下载失败，请重试。');
    } finally {
      controller.abort();
      downloadController.current = null;
      setIsDownloading(false);
    }
  };

  const splitOut = () => {
    const storyboard = flow.getNode(storyboardNodeId);
    if (!storyboard) return;
    const nodes = flow.getNodes();
    const usedNames = nodes.flatMap((node) => [node.data.referenceName ?? '',
      ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
      ...(node.data.storyboardFrames ?? []).map((item) => item.referenceName)]).filter(Boolean);
    const referenceName = createUniqueReferenceName(frame.referenceName, usedNames);
    const material: WorkflowNode = {
      id: `material-${crypto.randomUUID()}`,
      type: 'material',
      position: { x: storyboard.position.x + 420 + (frame.column - 1) * 408, y: storyboard.position.y + (frame.row - 1) * 260 },
      data: {
        ...createNodeData('material'),
        title: referenceName,
        referenceName,
        body: frame.media.name,
        media: { ...frame.media },
        configOpen: false,
      },
      selected: true,
      dragging: false,
    };
    flow.addNodes(material);
    setMenuOpen(false);
  };

  return (
    <div ref={containerRef} className="nodrag nopan absolute right-1 top-1 z-30 opacity-0 transition-opacity group-hover/frame:opacity-100 group-focus-within/frame:opacity-100 [@media(hover:none)]:opacity-100"
      onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      <button type="button" className="grid size-7 place-items-center rounded-md border border-white/20 bg-black/80 text-white hover:bg-black focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-white"
        aria-label={`分镜 ${frame.referenceName} 的操作`} aria-haspopup="menu" aria-expanded={menuOpen}
        onClick={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          setMenuPosition({
            left: Math.max(8, Math.min(bounds.right - 128, window.innerWidth - 136)),
            top: Math.min(bounds.bottom + 4, window.innerHeight - 88),
          });
          setMenuOpen((open) => !open);
        }}>
        {isDownloading ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <MoreHorizontal size={16} aria-hidden="true" />}
      </button>
      {menuOpen && menuPosition ? createPortal(
        <div ref={menuRef} role="menu" aria-label={`${frame.referenceName} 的操作`} className="fixed z-[140] w-32 rounded-[10px] border border-white/15 bg-panel p-1 shadow-[0_12px_36px_rgba(0,0,0,.6)]"
          style={menuPosition} onPointerDown={(event) => event.stopPropagation()}>
          <button type="button" role="menuitem" disabled={isDownloading} onClick={() => void download()}
            className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs text-ink hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none disabled:opacity-50">
            <Download size={14} aria-hidden="true" />下载
          </button>
          {canSplitOut ? <button type="button" role="menuitem" onClick={splitOut}
            className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs text-ink hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none">
            <Split size={14} aria-hidden="true" />拆出
          </button> : null}
        </div>, document.body,
      ) : null}
      {downloadError ? <span role="alert" className="absolute right-0 top-9 w-48 rounded-md border border-white/15 bg-panel px-2 py-1.5 text-[10px] text-red-200">{downloadError}</span> : null}
    </div>
  );
}
