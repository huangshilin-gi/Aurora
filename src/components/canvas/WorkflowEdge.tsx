'use client';

import { BaseEdge, useStore, type EdgeProps } from '@xyflow/react';
import type { WorkflowEdge } from '@/lib/workflow-types';

export function WorkflowEdgeLine(props: EdgeProps<WorkflowEdge>) {
  const connectedNodeSelected = useStore((state) => Boolean(
    state.nodeLookup.get(props.source)?.selected || state.nodeLookup.get(props.target)?.selected,
  ));
  const isHighlighted = Boolean(props.selected || connectedNodeSelected);
  const horizontalDistance = props.targetX - props.sourceX;
  const verticalDistance = props.targetY - props.sourceY;
  const direction = horizontalDistance >= 0 ? 1 : -1;
  const controlDistance = Math.max(24, Math.abs(horizontalDistance) * 0.42);
  const bend = Math.min(42, Math.max(22, Math.abs(horizontalDistance) * 0.14));
  const bendDirection = Math.sign(verticalDistance);
  const edgePath = Math.abs(verticalDistance) < 16
    ? `M ${props.sourceX},${props.sourceY} L ${props.targetX},${props.targetY}`
    : `M ${props.sourceX},${props.sourceY} C ${props.sourceX + direction * controlDistance},${props.sourceY + bendDirection * bend} ${props.targetX - direction * controlDistance},${props.targetY + bendDirection * bend} ${props.targetX},${props.targetY}`;

  return (
    <g className="workflow-edge" data-highlighted={isHighlighted || undefined}>
      <BaseEdge
        id={props.id}
        style={isHighlighted ? { ...props.style, stroke: '#3b82f6' } : props.style}
        markerStart={props.markerStart}
        markerEnd={props.markerEnd}
        path={edgePath}
        className="workflow-edge-path"
        interactionWidth={22}
      />
    </g>
  );
}
