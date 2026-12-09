import type { Viewport } from '@xyflow/react';
import type { AgentAttachment, AgentMessage, AgentSession, WorkflowEdge, WorkflowMediaAsset, WorkflowNode, WorkflowNodeKind } from '@/lib/workflow-types';
import type { AgentGenerationSettings } from '@/features/agent/generation-settings';
import type { GenerationHistoryEntry } from '@/features/generation-history/types';

export type CanvasDocument = {
  id: string;
  ownerId?: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  viewport: Viewport;
  messages: AgentMessage[];
  agentPrompt: string;
  agentAttachments?: AgentAttachment[];
  agentImageAliases?: Record<string, string>;
  agentGenerationSettings?: AgentGenerationSettings;
  agentSessions?: AgentSession[];
  activeAgentSessionId?: string;
  agentOpen: boolean;
  generationHistory?: GenerationHistoryEntry[];
};

export type CanvasPreviewMedia = Pick<WorkflowMediaAsset, 'name' | 'mimeType' | 'url' | 'storageUrl' | 'posterUrl' | 'durationSeconds'> & {
  kind: 'image' | 'video';
};

export type CanvasSummary = Pick<CanvasDocument, 'id' | 'ownerId' | 'title' | 'createdAt' | 'updatedAt'> & {
  /** Fixed workbench position; old summaries retain their former updatedAt position on first save. */
  sortOrder?: number;
  nodeCount: number;
  edgeCount: number;
  previewMedia?: CanvasPreviewMedia;
  preview: {
    nodes: Array<{ id: string; x: number; y: number; width: number; height: number; title: string; kind: WorkflowNodeKind }>;
    edges: Array<{ source: string; target: string }>;
  };
};

export const defaultCanvasTitle = '未命名画布';

export function createCanvasDocument(): CanvasDocument {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: defaultCanvasTitle,
    createdAt: now,
    updatedAt: now,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    messages: [{ role: 'assistant', text: '你好，我是你的工作流专家助手。你可以描述创作目标，我会帮你拆解流程、规划节点和讨论可行方案。' }],
    agentPrompt: '',
    agentOpen: true,
  };
}

export function createAgentSession(source?: Pick<CanvasDocument, 'messages' | 'agentPrompt' | 'agentAttachments' | 'agentImageAliases' | 'agentGenerationSettings'>, title = '新会话'): AgentSession {
  return {
    id: crypto.randomUUID(),
    title,
    messages: source?.messages?.length ? source.messages : createCanvasDocument().messages,
    agentPrompt: source?.agentPrompt ?? '',
    ...(source?.agentAttachments?.length ? { agentAttachments: source.agentAttachments } : {}),
    ...(source?.agentImageAliases && Object.keys(source.agentImageAliases).length ? { agentImageAliases: source.agentImageAliases } : {}),
    ...(source?.agentGenerationSettings ? { agentGenerationSettings: source.agentGenerationSettings } : {}),
  };
}
