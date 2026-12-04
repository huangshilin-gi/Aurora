import type { WorkflowEdge, WorkflowNode } from './workflow-types';

export function getPromptNodeText(node: WorkflowNode) {
  return node.data.analysis?.trim() || node.data.body.trim();
}

export function getLinkedPromptText(nodeId: string, nodes: WorkflowNode[], edges: WorkflowEdge[]) {
  const sourceIds = new Set(edges.filter((edge) => edge.target === nodeId).map((edge) => edge.source));
  return nodes.filter((node) => sourceIds.has(node.id) && node.data.kind === 'prompt')
    .map(getPromptNodeText).filter(Boolean).join('\n\n');
}

export function syncLinkedPrompt(prompt: string, previousLinkedPrompt: string, nextLinkedPrompt: string) {
  let editable = prompt.trim();
  const previous = previousLinkedPrompt.trim();
  const next = nextLinkedPrompt.trim();
  if (previous && previous !== next) {
    const index = editable.indexOf(previous);
    if (index >= 0) editable = [editable.slice(0, index).trim(), editable.slice(index + previous.length).trim()].filter(Boolean).join('\n\n');
  }
  if (!next) return editable;
  const included = editable === next || editable.startsWith(`${next}\n\n`) || editable.endsWith(`\n\n${next}`) || editable.includes(`\n\n${next}\n\n`);
  return included ? editable : [next, editable].filter(Boolean).join('\n\n');
}
