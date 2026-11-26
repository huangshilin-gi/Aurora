'use client';

import { createContext, useCallback, useContext, useId, useRef, useState, type ReactNode } from 'react';
import { createNodeData } from '@/components/canvas/node-palette';
import { useVideoTask } from '@/features/video-generation/use-video-task';
import type { WorkflowNode } from '@/lib/workflow-types';
import { updateCreationGeneration, type CreationGenerationRecord } from './creation-records';
import { useCreationFlow, type CreationFlow } from './use-creation-flow';

type StudioTab = 'image' | 'video';

type CreationSession = {
  nodes: WorkflowNode[];
  flow: CreationFlow;
  activeTab: StudioTab;
  selectTab: (tab: StudioTab) => void;
  storageError: string;
  restorePendingGenerations: (records: CreationGenerationRecord[]) => void;
};

const CreationSessionContext = createContext<CreationSession | null>(null);

export function useCreationSession() {
  const session = useContext(CreationSessionContext);
  if (!session) throw new Error('Creation studio requires a session provider.');
  return session;
}

function CreationVideoTask({ node, flow }: { node: WorkflowNode; flow: CreationFlow }) {
  useVideoTask(node.id, node.data.videoTaskId, node.data.videoGenerationStatus === 'generating', flow);
  return null;
}

export function CreationSessionProvider({ children }: { children: ReactNode }) {
  const id = useId();
  const [activeTab, setActiveTab] = useState<StudioTab>('image');
  const [storageError, setStorageError] = useState('');
  const restoredPending = useRef(false);
  const [initialNodes] = useState(() => (['image', 'video'] as const).map((kind) => ({
    id: `${id}-${kind}`,
    position: { x: 0, y: 0 },
    data: createNodeData(kind),
  })));
  const { nodes, flow, addNodes } = useCreationFlow(initialNodes, setStorageError);

  const restorePendingGenerations = useCallback((records: CreationGenerationRecord[]) => {
    if (restoredPending.current) return;
    restoredPending.current = true;

    const resumedVideos: WorkflowNode[] = [];
    for (const record of records) {
      if (record.status !== 'generating') continue;
      if (record.kind === 'video' && record.node.data.videoTaskId) {
        resumedVideos.push({
          ...record.node,
          id: `${id}-resume-${record.id}`,
          data: { ...record.node.data, creationRecordId: record.id },
        });
        continue;
      }

      const failure: Partial<WorkflowNode['data']> = record.kind === 'image'
        ? { imageGenerationStatus: 'failed', imageError: '页面刷新时图像任务已中断，已保留本次记录。' }
        : { videoGenerationStatus: 'failed', videoError: '视频任务尚未提交，已将本次记录保留。' };
      void updateCreationGeneration({ ...record.node, data: { ...record.node.data, ...failure } }).catch((error: unknown) => {
        setStorageError(error instanceof Error ? error.message : '更新中断的创作记录失败。');
      });
    }

    if (resumedVideos.length) addNodes(resumedVideos);
  }, [addNodes, id]);

  const selectTab = (tab: StudioTab) => {
    setActiveTab(tab);
    setStorageError('');
  };

  return (
    <CreationSessionContext.Provider value={{ nodes, flow, activeTab, selectTab, storageError, restorePendingGenerations }}>
      {children}
      {nodes.filter((node) => node.data.videoGenerationStatus === 'generating' && node.data.videoTaskId)
        .map((node) => <CreationVideoTask key={node.id} node={node} flow={flow} />)}
    </CreationSessionContext.Provider>
  );
}
