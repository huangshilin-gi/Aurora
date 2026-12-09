import type { CanvasDocument, CanvasSummary } from '@/features/workspaces/types';
import type { CreationGenerationRecord, CreationGenerationStatus } from '@/features/creation/creation-records';
import type { WorkflowEdge, WorkflowMediaAsset, WorkflowNode, WorkflowNodeKind } from '@/lib/workflow-types';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const workflowNodeKinds = new Set<WorkflowNodeKind>(['prompt', 'material', 'llm', 'image', 'draw', 'panorama', 'storyboard', 'motion', 'video', 'agent']);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isUuid(value: string): boolean {
  return uuidPattern.test(value);
}

export function parseWorkflowNode(value: unknown): WorkflowNode | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || !isRecord(value.position) || !isRecord(value.data)) return undefined;
  if (!isFiniteNumber(value.position.x) || !isFiniteNumber(value.position.y) || typeof value.data.kind !== 'string'
    || !workflowNodeKinds.has(value.data.kind as WorkflowNodeKind)) return undefined;
  return value as unknown as WorkflowNode;
}

export function parseCanvas(value: unknown, expectedId?: string, ownerId = 'admin'): CanvasDocument | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || !isUuid(value.id) || (expectedId && value.id !== expectedId)) return undefined;
  if (typeof value.title !== 'string' || !Number.isSafeInteger(value.createdAt) || !Number.isSafeInteger(value.updatedAt)
    || !Array.isArray(value.nodes) || !value.nodes.every(parseWorkflowNode)
    || !Array.isArray(value.edges) || !value.edges.every((edge) => isRecord(edge) && typeof edge.source === 'string' && typeof edge.target === 'string')
    || !isRecord(value.viewport) || !isFiniteNumber(value.viewport.x) || !isFiniteNumber(value.viewport.y)
    || !isFiniteNumber(value.viewport.zoom) || value.viewport.zoom <= 0 || !Array.isArray(value.messages)
    || typeof value.agentPrompt !== 'string' || typeof value.agentOpen !== 'boolean'
    || (value.generationHistory !== undefined && !Array.isArray(value.generationHistory))) return undefined;

  const title = value.title.trim().slice(0, 200) || '未命名画布';
  return { ...value, ownerId, title, nodes: value.nodes as WorkflowNode[], edges: value.edges as WorkflowEdge[] } as CanvasDocument;
}

function mediaForNode(node: WorkflowNode): WorkflowMediaAsset[] {
  const data = node.data;
  const candidates = data.generatedImages?.length ? data.generatedImages : data.media ? [data.media] : [];
  return candidates.filter((media) => (media.kind === 'image' || media.kind === 'video') && Boolean(media.url) && !media.uploadStatus);
}

function previewMediaForCanvas(canvas: CanvasDocument) {
  const latest = [...(canvas.generationHistory ?? [])]
    .sort((first, second) => (second.createdAt ?? 0) - (first.createdAt ?? 0))
    .find((entry) => mediaForNode(entry.node).length > 0);
  if (!latest) return undefined;

  const media = mediaForNode(latest.node);
  const selected = latest.node.data.media;
  const selectedKey = selected?.storageUrl || selected?.url;
  const result = media.find((asset) => (asset.storageUrl || asset.url) === selectedKey) ?? media[0];
  if (!result || (result.kind !== 'image' && result.kind !== 'video')) return undefined;
  return {
    kind: result.kind,
    name: result.name,
    mimeType: result.mimeType,
    url: result.url,
    ...(result.storageUrl !== undefined ? { storageUrl: result.storageUrl } : {}),
    ...(result.posterUrl !== undefined ? { posterUrl: result.posterUrl } : {}),
    ...(result.durationSeconds !== undefined ? { durationSeconds: result.durationSeconds } : {}),
  };
}

export function summarizeCanvas(canvas: CanvasDocument, sortOrder = canvas.createdAt): CanvasSummary {
  const previewMedia = previewMediaForCanvas(canvas);
  return {
    id: canvas.id,
    ownerId: canvas.ownerId,
    title: canvas.title,
    createdAt: canvas.createdAt,
    updatedAt: canvas.updatedAt,
    sortOrder,
    nodeCount: canvas.nodes.length,
    edgeCount: canvas.edges.length,
    ...(previewMedia ? { previewMedia } : {}),
    preview: {
      nodes: canvas.nodes.slice(0, 40).map((node) => ({
        id: node.id,
        x: node.position.x,
        y: node.position.y,
        width: node.width ?? node.measured?.width ?? 280,
        height: node.height ?? node.measured?.height ?? 160,
        title: node.data.title,
        kind: node.data.kind,
      })),
      edges: canvas.edges.slice(0, 80).map(({ source, target }) => ({ source, target })),
    },
  };
}

export function creationGenerationStatus(node: WorkflowNode): CreationGenerationStatus {
  if (node.data.imageGenerationStatus === 'generating' || node.data.videoGenerationStatus === 'generating') return 'generating';
  if (node.data.imageGenerationStatus === 'failed' || node.data.videoGenerationStatus === 'failed') return 'failed';
  return 'succeeded';
}

export function creationGenerationFromRow(row: {
  id: string;
  kind: 'image' | 'video';
  status: CreationGenerationStatus;
  created_at_ms: string;
  updated_at_ms: string;
  node: WorkflowNode;
}): CreationGenerationRecord {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: Number(row.created_at_ms),
    updatedAt: Number(row.updated_at_ms),
    node: row.node,
  };
}
