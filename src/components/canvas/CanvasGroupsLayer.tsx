'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Grid3X3 } from 'lucide-react';
import { ViewportPortal, useReactFlow, useViewport } from '@xyflow/react';
import type { WorkflowGroupBounds, WorkflowGroupData, WorkflowNode } from '@/lib/workflow-types';
import { resizeWorkflowGroupBounds, type WorkflowGroupResizeHandle } from '@/lib/workflow-groups';

type GroupContextMenuPoint = {
  clientX: number;
  clientY: number;
  preventDefault: () => void;
  stopPropagation: () => void;
};

type Props = {
  groups: WorkflowGroupData[];
  zoom: number;
  selectedGroupId: string | null;
  editingGroupId: string | null;
  onSelect: (groupId: string) => void;
  onStartRename: (groupId: string) => void;
  onContextMenu: (groupId: string, event: GroupContextMenuPoint) => void;
  onMoveStart: () => void;
  onMove: (groupId: string, delta: { x: number; y: number }) => void;
  onResize: (groupId: string, bounds: WorkflowGroupBounds) => void;
  onRename: (groupId: string, name: string) => void;
  onCancelRename: () => void;
};

type ResizeSession = {
  groupId: string;
  corner: WorkflowGroupResizeHandle;
  pointerId: number;
  start: { x: number; y: number };
  initialBounds: WorkflowGroupBounds;
  bounds: WorkflowGroupBounds;
};

type MoveSession = {
  groupId: string;
  pointerId: number;
  start: { x: number; y: number };
  last: { x: number; y: number };
  moved: boolean;
};

const corners: WorkflowGroupResizeHandle[] = ['nw', 'ne', 'sw', 'se'];

export function CanvasGroupsLayer({ groups, zoom, selectedGroupId, editingGroupId, onSelect, onStartRename, onContextMenu, onMoveStart, onMove, onResize, onRename, onCancelRename }: Props) {
  const flow = useReactFlow<WorkflowNode>();
  const viewport = useViewport();
  const resizeSession = useRef<ResizeSession | null>(null);
  const moveSession = useRef<MoveSession | null>(null);
  const [draftBounds, setDraftBounds] = useState<Record<string, WorkflowGroupBounds>>({});
  const [draftName, setDraftName] = useState('');
  const editingGroupName = groups.find((group) => group.id === editingGroupId)?.name;

  useEffect(() => {
    if (!editingGroupId) return;
    setDraftName(editingGroupName ?? '');
  }, [editingGroupId, editingGroupName]);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const session = resizeSession.current;
      if (session?.pointerId === event.pointerId) {
        const current = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
        const bounds = resizeWorkflowGroupBounds(session.initialBounds, session.corner, session.start, current);
        resizeSession.current = { ...session, bounds };
        setDraftBounds((previous) => ({ ...previous, [session.groupId]: bounds }));
        return;
      }
      const moving = moveSession.current;
      if (!moving || moving.pointerId !== event.pointerId) return;
      const current = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      if (!moving.moved && Math.hypot(current.x - moving.start.x, current.y - moving.start.y) < 2) return;
      if (!moving.moved) {
        moving.moved = true;
        onMoveStart();
      }
      const delta = { x: current.x - moving.last.x, y: current.y - moving.last.y };
      moving.last = current;
      if (delta.x || delta.y) onMove(moving.groupId, delta);
    };
    const handlePointerUp = (event: PointerEvent) => {
      const session = resizeSession.current;
      if (session?.pointerId === event.pointerId) {
        const current = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
        const bounds = resizeWorkflowGroupBounds(session.initialBounds, session.corner, session.start, current);
        resizeSession.current = null;
        setDraftBounds((previous) => {
          const next = { ...previous };
          delete next[session.groupId];
          return next;
        });
        if (bounds.width !== session.initialBounds.width || bounds.height !== session.initialBounds.height) onResize(session.groupId, bounds);
        return;
      }
      if (moveSession.current?.pointerId === event.pointerId) moveSession.current = null;
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [flow, onMove, onMoveStart, onResize]);

  const startMove = (event: ReactPointerEvent<Element>, group: WorkflowGroupData, capturePointer: () => void) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(group.id);
    const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    capturePointer();
    moveSession.current = { groupId: group.id, pointerId: event.pointerId, start: point, last: point, moved: false };
  };

  const startResize = (event: ReactPointerEvent<SVGElement>, group: WorkflowGroupData, corner: WorkflowGroupResizeHandle) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(group.id);
    const start = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeSession.current = { groupId: group.id, corner, pointerId: event.pointerId, start, initialBounds: group.bounds, bounds: group.bounds };
  };

  const commitName = (group: WorkflowGroupData) => {
    const name = draftName.trim();
    if (name) onRename(group.id, name);
    else onCancelRename();
  };

  return (
    <>
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 h-full w-full"
        style={{ overflow: 'visible', transform: 'translate(' + viewport.x + 'px, ' + viewport.y + 'px) scale(' + viewport.zoom + ')', transformOrigin: '0 0' }}
      >
        {groups.map((group) => {
          const bounds = draftBounds[group.id] ?? group.bounds;
          return (
            <rect
              key={group.id}
              x={bounds.x}
              y={bounds.y}
              width={bounds.width}
              height={bounds.height}
              rx={10 / zoom}
              fill="#080808"
            />
          );
        })}
      </svg>
      <ViewportPortal>
      <svg aria-label="画布编组" width="1" height="1" style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}>
        {groups.map((group) => {
          const bounds = draftBounds[group.id] ?? group.bounds;
          const selected = selectedGroupId === group.id;
          const titleY = bounds.y - 36 / zoom;
          return (
            <g key={group.id} data-workflow-group={group.id}>
              <rect
                x={bounds.x}
                y={bounds.y}
                width={bounds.width}
                height={bounds.height}
                rx={10 / zoom}
                fill="transparent"
                stroke={selected ? 'rgba(255, 255, 255, 0.5)' : '#ffffff14'}
                strokeWidth={selected ? 2 / zoom : 1.4 / zoom}
                className="nopan"
                style={{ pointerEvents: 'all', cursor: selected ? 'grab' : 'pointer' }}
                onPointerDown={(event) => startMove(event, group, () => event.currentTarget.setPointerCapture(event.pointerId))}
                onContextMenu={(event) => onContextMenu(group.id, event)}
              />
              {selected ? (['n', 'e', 's', 'w'] as const).map((handle) => {
                const edgeLength = 44 / zoom;
                const thickness = 10 / zoom;
                const centeredX = bounds.x + bounds.width / 2;
                const centeredY = bounds.y + bounds.height / 2;
                const isHorizontal = handle === 'n' || handle === 's';
                const x = isHorizontal ? centeredX - edgeLength / 2 : handle === 'w' ? bounds.x - thickness / 2 : bounds.x + bounds.width - thickness / 2;
                const y = isHorizontal ? handle === 'n' ? bounds.y - thickness / 2 : bounds.y + bounds.height - thickness / 2 : centeredY - edgeLength / 2;
                return (
                  <rect
                    key={handle}
                    className="nopan"
                    x={x}
                    y={y}
                    width={isHorizontal ? edgeLength : thickness}
                    height={isHorizontal ? thickness : edgeLength}
                    rx={thickness / 2}
                    fill="transparent"
                    style={{ pointerEvents: 'all', cursor: isHorizontal ? 'ns-resize' : 'ew-resize', touchAction: 'none' }}
                    onPointerDown={(event) => startResize(event, group, handle)}
                  />
                );
              }) : null}
              <foreignObject
                x={bounds.x}
                y={titleY}
                width={190 / zoom}
                height={32 / zoom}
                style={{ overflow: 'visible', pointerEvents: 'auto' }}
              >
                <div className="nodrag nopan" style={{ width: 190 / zoom, height: 32 / zoom, pointerEvents: 'auto' }}>
                  {editingGroupId === group.id ? (
                    <input
                      className="nodrag nopan"
                      autoFocus
                      aria-label="编组名称"
                      value={draftName}
                      maxLength={48}
                      onChange={(event) => setDraftName(event.currentTarget.value)}
                      onBlur={() => commitName(group)}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          event.currentTarget.blur();
                        } else if (event.key === 'Escape') {
                          event.preventDefault();
                          onCancelRename();
                        }
                      }}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.stopPropagation();
                        onSelect(group.id);
                      }}
                      style={{ width: 180 / zoom, height: 30 / zoom, boxSizing: 'border-box', borderRadius: 8 / zoom,
                        border: '1px solid rgba(255,255,255,.2)', background: '#202020', color: '#f4f4f5',
                        padding: '0 ' + 10 / zoom + 'px', fontSize: 13 / zoom, outline: 'none' }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="nodrag nopan"
                      aria-label={'选择' + group.name}
                      onClick={(event) => { event.stopPropagation(); onSelect(group.id); }}
                      onDoubleClick={(event) => { event.stopPropagation(); onSelect(group.id); onStartRename(group.id); }}
                      onContextMenu={(event) => onContextMenu(group.id, event)}
                      onPointerDown={(event) => event.stopPropagation()}
                      style={{ display: 'flex', width: 'max-content', maxWidth: 180 / zoom, height: 30 / zoom,
                        alignItems: 'center', gap: 8 / zoom, borderRadius: 8 / zoom,
                        border: '1px solid rgba(255,255,255,.12)', background: 'rgba(31,31,31,.96)',
                        color: '#f4f4f5', padding: '0 ' + 10 / zoom + 'px', fontSize: 13 / zoom,
                        boxShadow: '0 8px 22px rgba(0,0,0,.28)', cursor: 'pointer' }}
                    >
                      <Grid3X3 aria-hidden="true" style={{ width: 16 / zoom, height: 16 / zoom, flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{group.name}</span>
                    </button>
                  )}
                </div>
              </foreignObject>
              {selected ? corners.map((corner) => {
                const cx = corner.endsWith('w') ? bounds.x : bounds.x + bounds.width;
                const cy = corner.startsWith('n') ? bounds.y : bounds.y + bounds.height;
                const cursor = corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize';
                return (
                  <circle
                    key={corner}
                    className="nopan"
                    cx={cx}
                    cy={cy}
                    r={6 / zoom}
                    fill="#f8fafc"
                    stroke="#3b82f6"
                    strokeWidth={2 / zoom}
                    style={{ pointerEvents: 'all', cursor, touchAction: 'none' }}
                    onPointerDown={(event) => startResize(event, group, corner)}
                  />
                );
              }) : null}
            </g>
          );
        })}
      </svg>
      </ViewportPortal>
    </>
  );
}
