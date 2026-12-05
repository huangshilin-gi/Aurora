import type { WorkflowNode } from '@/lib/workflow-types';

/** Treat selected canvas images as an implicit reference only when the prompt has no @ references. */
export function getImplicitlySelectedImageNames(nodes: WorkflowNode[], explicitReferenceNames: string[]): string[] {
  if (explicitReferenceNames.length) return [];
  return [...new Set(nodes.filter((node) => node.selected && node.data.media?.kind === 'image')
    .map((node) => node.data.referenceName?.trim())
    .filter((name): name is string => Boolean(name)))];
}
