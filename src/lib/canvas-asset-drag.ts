import { canvasAssetDragType } from './workflow-operations';
import type { WorkflowNode } from './workflow-types';

const draggedCanvasAssets = new Map<string, WorkflowNode>();

export function registerCanvasAssetDrag(node: WorkflowNode): string {
  const token = crypto.randomUUID();
  draggedCanvasAssets.set(token, structuredClone(node));
  return token;
}

export function readCanvasAssetDrag(dataTransfer: DataTransfer): WorkflowNode | undefined {
  const token = dataTransfer.getData(canvasAssetDragType);
  if (!token) return undefined;
  const node = draggedCanvasAssets.get(token);
  draggedCanvasAssets.delete(token);
  return node;
}

export function clearCanvasAssetDrag(token: string | null | undefined): void {
  if (token) draggedCanvasAssets.delete(token);
}
