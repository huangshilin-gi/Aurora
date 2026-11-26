'use client';

import { useMemo, useRef, useState } from 'react';
import type { WorkflowNode } from '@/lib/workflow-types';
import type { VideoFlow } from '@/features/video-generation/workflow';
import { updateCreationGeneration } from './creation-records';

export type CreationFlow = VideoFlow & { getNode: (id: string) => WorkflowNode | undefined };

export function useCreationFlow(initialNodes: WorkflowNode[], onError: (message: string) => void) {
  const [nodes, setNodes] = useState(initialNodes);
  // The generation runners read their last update before React has rendered it.
  const currentNodes = useRef(nodes);

  const { flow, addNodes } = useMemo(() => {
    const publish = (next: WorkflowNode[]) => {
      currentNodes.current = next;
      setNodes(next);
    };

    const flow: CreationFlow = {
      getNodes: () => currentNodes.current,
      getNode: (id) => currentNodes.current.find((node) => node.id === id),
      getEdges: () => [],
      updateNodeData: (id, data) => {
        const previous = flow.getNode(id);
        if (!previous) return;
        const node = { ...previous, data: { ...previous.data, ...data } };
        publish(currentNodes.current.map((item) => item.id === id ? node : item));

        const status = data.imageGenerationStatus ?? data.videoGenerationStatus;
        if (node.data.creationRecordId && (data.videoTaskId || status === 'succeeded' || status === 'failed')) {
          void updateCreationGeneration(node).catch((error: unknown) => {
            onError(error instanceof Error ? error.message : '保存创作记录失败。');
          });
        }
      },
    };

    return { flow, addNodes: (added: WorkflowNode[]) => publish([...currentNodes.current, ...added]) };
  }, [onError]);

  return { nodes, flow, addNodes };
}
