import type { WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';

export const directStoryboardSourceValue = 'direct-upload';
export type StoryboardSourceMedia = NonNullable<WorkflowNode['data']['media']> & { kind: 'image' };

export type StoryboardSourceOption = {
  value: string;
  label: string;
  media: StoryboardSourceMedia;
  node?: WorkflowNode;
};

export function getStoryboardSourceNodes(nodes: WorkflowNode[], edges: WorkflowEdge[], storyboardNodeId: string) {
  const connectedNodeIds = new Set(edges.filter((edge) => edge.target === storyboardNodeId).map((edge) => edge.source));
  return nodes.filter((node) => connectedNodeIds.has(node.id)
    && ['material', 'image', 'draw', 'panorama'].includes(node.data.kind)
    && node.data.media?.kind === 'image');
}

export function getStoryboardSourceOptions(data: WorkflowNode['data'], sourceNodes: WorkflowNode[]): StoryboardSourceOption[] {
  const connectedOptions = sourceNodes.flatMap((node) => {
    const media = node.data.media;
    return media?.kind === 'image' ? [{
      value: node.id,
      label: node.data.kind === 'material' && node.data.referenceName ? `@${node.data.referenceName}` : node.data.title,
      media: media as StoryboardSourceMedia,
      node,
    }] : [];
  });
  const directMedia = data.media?.kind === 'image' ? data.media as StoryboardSourceMedia : undefined;
  const directOption = directMedia?.url ? [{
    value: directStoryboardSourceValue,
    label: `直接上传 · ${directMedia.name}`,
    media: directMedia,
  }] : [];
  return [...connectedOptions, ...directOption];
}

export function getSelectedStoryboardSource(data: WorkflowNode['data'], options: StoryboardSourceOption[]) {
  const selectedValue = data.storyboardSourceIsDirect ? directStoryboardSourceValue : data.storyboardSourceNodeId;
  return options.find(({ value }) => value === selectedValue) ?? options[0];
}
