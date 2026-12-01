'use client';

import { Handle, Position, useConnection } from '@xyflow/react';
import { Plus } from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { WorkflowNode } from '@/lib/workflow-types';

function activateHandle(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.click();
}

/** Keep the hit areas still while the node's visible surface tilts toward a connection. */
export function WorkflowNodeSurface({ id, selected, padded = false, className = '', visualClassName = '', children }: { id: string; selected: boolean; padded?: boolean; className?: string; visualClassName?: string; children: ReactNode }) {
  // Subscribe to discrete states, not pointer coordinates, so previews don't render on every move.
  const connectionState = useConnection<WorkflowNode, string>((connection) => {
    if (!connection.inProgress) return 'idle';
    const side = connection.fromHandle.type === 'source' ? 'left' : 'right';
    if (connection.fromNode.id === id) return `origin-${side === 'left' ? 'right' : 'left'}`;
    return connection.toNode?.id === id && connection.isValid ? `over-${side}` : `receive-${side}`;
  });
  const receivingSide = connectionState.startsWith('receive-') || connectionState.startsWith('over-')
    ? connectionState.split('-')[1] : undefined;
  const activeSide = connectionState.startsWith('over-') ? receivingSide : undefined;

  return (
    <div className={`workflow-node-surface ${className}`} data-connection-state={connectionState} data-receiving-side={receivingSide} data-active-side={activeSide}>
      <Handle type="target" position={Position.Left} className="workflow-handle" role="button" tabIndex={0}
        aria-label="左侧输入连接点" title="拖动连接，或点击后选择输出连接点" onKeyDown={activateHandle}>
        <span className="workflow-handle-icon"><Plus size={17} strokeWidth={1.6} aria-hidden="true" /></span>
      </Handle>
      <div className={`workflow-node-visual relative overflow-hidden rounded-[14px] border bg-surface ${visualClassName} ${padded ? 'p-3' : ''} ${selected ? 'border-white/60 ring-1 ring-white/[.12]' : 'border-white/[.15] group-hover:border-white/30'}`}>
        {children}
      </div>
      <Handle type="source" position={Position.Right} className="workflow-handle" role="button" tabIndex={0}
        aria-label="右侧输出连接点" title="拖动连接，或点击后选择输入连接点" onKeyDown={activateHandle}>
        <span className="workflow-handle-icon"><Plus size={17} strokeWidth={1.6} aria-hidden="true" /></span>
      </Handle>
    </div>
  );
}
