import { createUniqueReferenceName } from './references';
import { expandWorkflowGroupBounds, getNextWorkflowGroupName } from '@/lib/workflow-groups';
import { getWorkflowBounds } from '@/lib/workflow-operations';
import type { WorkflowEdge, WorkflowGroupData, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';

export type ImageBatchOutput = Pick<WorkflowNode['data'], 'title' | 'body' | 'referenceName' | 'imagePresetId' | 'linkedPromptSnapshot' | 'referenceAssets'> & {
  imageConfig: NonNullable<WorkflowNode['data']['imageConfig']>;
  generatedAt: number;
};

function overlaps(left: WorkflowGroupData['bounds'], right: WorkflowGroupData['bounds']): boolean {
  const gap = 32;
  return left.x < right.x + right.width + gap
    && left.x + left.width + gap > right.x
    && left.y < right.y + right.height + gap
    && left.y + left.height + gap > right.y;
}

export function distributeImageBatchResults(
  sourceNodeId: string,
  images: WorkflowMediaAsset[],
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  output: ImageBatchOutput,
) {
  const source = nodes.find((node) => node.id === sourceNodeId && node.data.kind === 'image');
  if (!source || source.data.media || images.length < 2) return null;

  const baseBounds = getWorkflowBounds([source]);
  const [ratioWidth, ratioHeight] = output.imageConfig.aspectRatio.split(':').map(Number);
  if (ratioWidth > 0 && ratioHeight > 0) baseBounds.height = 36 + baseBounds.width * ratioHeight / ratioWidth;
  const columns = Math.min(3, images.length);
  const occupied = nodes.filter((node) => node.id !== source.id).map((node) => getWorkflowBounds([node]));
  occupied.push(baseBounds);
  const referenceNames = nodes.flatMap((node) => [
    node.data.referenceName ?? '',
    ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
    ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName),
  ]).filter(Boolean);
  const baseTitle = output.title.trim() || '图像生成';
  let slot = 1;
  const outputNodes = images.map((media, index): WorkflowNode => {
    let position = source.position;
    if (index > 0) {
      while (true) {
        const row = Math.floor(slot / columns);
        const column = slot % columns;
        slot += 1;
        position = {
          x: source.position.x + column * (baseBounds.width + 64),
          y: source.position.y + row * (baseBounds.height + 56),
        };
        const candidate = { ...baseBounds, ...position };
        if (!occupied.some((bounds) => overlaps(candidate, bounds))) {
          occupied.push(candidate);
          break;
        }
      }
    }

    const referenceName = (index === 0 ? output.referenceName : undefined) || createUniqueReferenceName('生成图', referenceNames);
    referenceNames.push(referenceName);
    return {
      ...(index === 0 ? source : { id: 'image-' + crypto.randomUUID(), type: 'image' }),
      position,
      data: {
        ...source.data,
        ...output,
        title: baseTitle + '-' + (index + 1),
        imageConfig: { ...output.imageConfig },
        referenceName,
        referenceAssets: index === 0 ? source.data.referenceAssets : output.referenceAssets?.map((asset) => ({
          ...asset, id: 'reference-' + crypto.randomUUID(), media: { ...asset.media },
        })),
        media,
        generatedImages: undefined,
        generationId: crypto.randomUUID(),
        creationRecordId: undefined,
        imageGenerationStatus: 'succeeded',
        imageError: undefined,
        configOpen: false,
      },
      selected: false,
    };
  });
  const group: WorkflowGroupData = {
    id: 'group-' + crypto.randomUUID(),
    name: getNextWorkflowGroupName(nodes),
    bounds: expandWorkflowGroupBounds(getWorkflowBounds(outputNodes.map((node) => ({
      ...node, measured: { width: baseBounds.width, height: baseBounds.height },
    })))),
  };
  const [firstNode, ...addedNodes] = outputNodes.map((node) => ({ ...node, data: { ...node.data, group } }));
  const incomingEdges = edges.filter((edge) => edge.target === source.id);
  const addedEdges = addedNodes.flatMap((node) => incomingEdges.map((edge) => ({
    ...structuredClone(edge),
    id: 'edge-' + crypto.randomUUID(),
    target: node.id,
    selected: false,
  })));

  return { firstNode, addedNodes, addedEdges };
}
