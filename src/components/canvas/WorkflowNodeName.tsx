'use client';

import { createContext, useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useReactFlow } from '@xyflow/react';
import { renameWorkflowNode } from '@/lib/workflow-node-names';
import type { WorkflowNode } from '@/lib/workflow-types';

export const WorkflowNodeRenameContext = createContext<((id: string, name: string, field?: 'title' | 'referenceName') => void) | null>(null);

export function WorkflowNodeName({ id, data, reference = false }: { id: string; data: WorkflowNode['data']; reference?: boolean }) {
  const flow = useReactFlow<WorkflowNode>();
  const rename = useContext(WorkflowNodeRenameContext);
  const material = data.kind === 'material';
  const alias = material || reference;
  const title = data.kind === 'draw' && data.title === '绘制' ? '图层编辑' : data.title;
  const name = alias ? data.referenceName || (reference ? '编辑图' : title) : title;
  const label = alias && (data.referenceName || reference) ? `@${name}` : name;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const cancelled = useRef(false);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [editing]);

  const startEditing = () => {
    cancelled.current = false;
    setDraft(name);
    setError('');
    setEditing(true);
  };
  const commit = () => {
    if (cancelled.current) return;
    try {
      const field = alias ? 'referenceName' : 'title';
      if (rename) rename(id, draft, field);
      else flow.setNodes(renameWorkflowNode(flow.getNodes(), flow.getEdges(), id, draft, field));
      setEditing(false);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '修改名称失败，请重试。'); }
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') { event.preventDefault(); commit(); }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelled.current = true;
      setEditing(false);
      setError('');
    }
  };

  return (
    <div data-node-name className="nodrag nopan nowheel relative min-w-0 flex-1 text-[13px] font-semibold leading-5 text-[#ededed]"
      onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
      {editing ? (
        <div className="flex h-6 min-w-0 items-center gap-0.5">
          {alias ? <span aria-hidden="true">@</span> : null}
          <input ref={inputRef} className="nodrag nopan nowheel h-6 min-w-0 w-full rounded bg-white/[.07] px-1 text-[13px] font-semibold text-ink outline-none focus-visible:ring-1 focus-visible:ring-white/40"
            value={draft} onChange={(event) => { setDraft(event.target.value); setError(''); }} onBlur={commit} onKeyDown={handleKeyDown}
            maxLength={alias ? 33 : 100} aria-label={material ? '素材引用名称' : reference ? '图层引用名称' : '节点名称'} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} />
        </div>
      ) : (
        <button type="button" className="nodrag nopan block h-6 max-w-full cursor-text truncate rounded text-left outline-none focus-visible:ring-1 focus-visible:ring-white/50"
          title={`${label} · 双击修改名称`} aria-label={`重命名${material ? '素材' : reference ? '图层引用' : '节点'} ${label}`} onDoubleClick={startEditing}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter' || event.key === 'F2' || event.key === ' ') { event.preventDefault(); startEditing(); }
          }}>{label}</button>
      )}
      {error ? <p id={errorId} role="alert" className="absolute left-0 top-full z-50 mt-1 w-max max-w-[280px] rounded-lg border border-white/15 bg-panel px-2 py-1.5 text-[11px] font-normal leading-4 text-red-200">{error}</p> : null}
    </div>
  );
}
