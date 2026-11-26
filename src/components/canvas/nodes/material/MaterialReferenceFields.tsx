'use client';

import { NodeToolbar, Position, useReactFlow, useStore } from '@xyflow/react';
import { useMemo } from 'react';
import { shallow } from 'zustand/shallow';
import { findDuplicateReferenceNames, getSupportedImageMimeType, referenceNamePattern } from '@/features/image-generation/references';
import type { WorkflowNode } from '@/lib/workflow-types';

export function MaterialReferenceFields({ id, data }: { id: string; data: WorkflowNode['data'] }) {
  const flow = useReactFlow<WorkflowNode>();
  const materialNodes = useStore(
    (state) => (state.nodes as WorkflowNode[]).filter((node) => node.data.kind === 'material' && node.data.media),
    shallow,
  );
  const duplicateNames = useMemo(() => findDuplicateReferenceNames(materialNodes, ['image', 'video', 'audio', 'file']), [materialNodes]);
  const referenceName = data.referenceName ?? '';
  const isImageReferenceSupported = data.media?.kind === 'image' && Boolean(getSupportedImageMimeType(data.media.mimeType, data.media.name));
  const invalidName = referenceName.length > 0 && !referenceNamePattern.test(referenceName);
  const duplicateName = referenceName.length > 0 && duplicateNames.some((name) => name.toLocaleLowerCase() === referenceName.toLocaleLowerCase());

  const updateReferenceName = (value: string) => {
    flow.updateNodeData(id, { referenceName: value });
  };

  return (
    <NodeToolbar position={Position.Bottom} offset={18} align="center" className="nodrag nopan !z-50 w-[min(730px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">
      <div data-node-config-panel className="nodrag nowheel max-h-[calc(100vh-220px)] overflow-y-auto rounded-[22px] border border-white/[.16] bg-panel/95 p-5 shadow-[0_18px_60px_rgba(0,0,0,.42)] backdrop-blur-xl">
        <div className="mb-4">
          <div className="text-xs font-bold text-ink">素材引用设置</div>
          <div className="mt-1 text-[10px] text-muted">设置名称后，可在生成节点提示词里输入 @ 选择该素材</div>
        </div>

        <label className="block min-w-0">
          <span className="mb-1.5 block text-[10px] font-medium tracking-[.06em] text-muted">@ 引用名称</span>
          <input
            className="nodrag nowheel h-11 w-full rounded-[10px] border border-white/[.14] bg-black/25 px-3 text-sm text-ink outline-none transition focus:border-white/50 focus:ring-2 focus:ring-white/[.08]"
            value={referenceName}
            onChange={(event) => updateReferenceName(event.target.value)}
            placeholder="例如：logo"
            aria-label="素材 @ 引用名称"
            aria-invalid={invalidName || duplicateName}
            aria-describedby="material-reference-help"
            maxLength={32}
          />
          <span id="material-reference-help" className={`mt-2 block text-[10px] ${invalidName || duplicateName ? 'text-red-200' : 'text-muted'}`}>
            {invalidName
              ? '名称仅可使用中英文、数字、下划线或连字符。'
              : duplicateName
                ? '引用名称已被其他图片素材使用，请改成唯一名称。'
              : !data.media
                ? '先上传素材，再设置引用名称。'
                : data.media.kind === 'image' && !isImageReferenceSupported
                  ? `当前图片：${data.media.name} · 生图引用仅支持 PNG、JPEG 或 WebP。`
                  : `当前素材：${data.media.name} · 在生成节点提示词里输入 @${referenceName || '名称'} 引用`}
          </span>
        </label>
      </div>
    </NodeToolbar>
  );
}
