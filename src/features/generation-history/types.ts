import type { WorkflowNode } from '@/lib/workflow-types';

/** A completed result, kept independently from the live canvas and its undo stack. */
export type GenerationHistoryEntry = {
  id: string;
  createdAt?: number;
  kind: 'image' | 'video';
  model: string;
  node: WorkflowNode;
};
