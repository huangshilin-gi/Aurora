import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import type { NodeReferenceAsset, WorkflowNode } from '@/lib/workflow-types';

/** Expose node uploads through the same reference resolver as connected materials. */
export function getUploadedReferenceNodes(id: string, nodes: WorkflowNode[], connectedSourceIds: ReadonlySet<string> = new Set()): WorkflowNode[] {
  return (nodes.find((node) => node.id === id)?.data.referenceAssets ?? []).filter((asset) =>
    !asset.sourceEdgeId && (!asset.sourceNodeId || !connectedSourceIds.has(asset.sourceNodeId))).map((asset) => ({
    id: asset.id,
    position: { x: 0, y: 0 },
    data: { kind: 'material', title: asset.referenceName, body: '', accent: '', referenceName: asset.referenceName, media: asset.media },
  }));
}

/** Uploads participate even without an explicit mention; keep the editable prompt unchanged. */
export function withUploadedReferenceMentions(prompt: string, assets: NodeReferenceAsset[] = []): string {
  const mentioned = new Set(extractMentionedReferenceNames(prompt).map((name) => name.toLocaleLowerCase()));
  const missing = assets.filter((asset) => !mentioned.has(asset.referenceName.toLocaleLowerCase()));
  return missing.length ? `${prompt.trim()}\n\n参考素材：${missing.map((asset) => `@${asset.referenceName}`).join(' ')}` : prompt;
}
