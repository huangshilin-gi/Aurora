import type { ReactFlowInstance } from '@xyflow/react';
import { createNodeData } from '@/components/canvas/node-palette';
import { createUniqueReferenceName } from '@/features/image-generation/references';
import { uploadReferenceFiles } from '@/features/node-references/uploads';
import type { DrawingCrop, DrawingMark, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { renderDrawingImage } from './drawing';

export function getEditableImageSource(data: WorkflowNode['data'] | undefined) {
  if (data?.kind !== 'image' && data?.kind !== 'material') return undefined;
  if (data.imageGenerationStatus === 'generating') return undefined;
  const media = data.media ?? (data.kind === 'image' ? data.generatedImages?.[0] : undefined);
  return media?.kind === 'image' && media.url && media.uploadStatus !== 'uploading' ? media : undefined;
}

type ImageEditInput = {
  id: string;
  source: WorkflowMediaAsset;
  image: HTMLImageElement;
  marks: DrawingMark[];
  crop?: DrawingCrop;
  editName: '裁剪' | '标注';
  flow: ReactFlowInstance<WorkflowNode>;
  signal: AbortSignal;
  beforeCreate: () => void;
};

async function createImageEditedMaterial({ id, source, image, marks, crop, editName, flow, signal, beforeCreate }: ImageEditInput) {
  const currentSource = () => {
    signal.throwIfAborted();
    const node = flow.getNode(id);
    const media = getEditableImageSource(node?.data);
    if (!node || !media || media.url !== source.url || media.storageUrl !== source.storageUrl) {
      throw new Error(`原图已变化，请重新打开${editName}工具。`);
    }
    return node;
  };

  currentSource();
  const canvas = renderDrawingImage(image, marks, crop);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => {
    if (result) resolve(result);
    else reject(new Error(`无法导出${editName}结果，请重试。`));
  }, 'image/png'));
  const original = currentSource();
  const name = original.data.kind === 'material' ? original.data.referenceName || original.data.title : original.data.title;
  const baseName = createUniqueReferenceName(`${(name || '图片').slice(0, 27)}-${editName}.png`, []);
  const file = new File([blob], `${baseName}.png`, { type: 'image/png' });
  const [media] = await uploadReferenceFiles([file], signal);
  const parent = currentSource();
  const usedNames = flow.getNodes().flatMap(({ data }) => [data.referenceName ?? '',
    ...(data.referenceAssets ?? []).map((asset) => asset.referenceName),
    ...(data.storyboardFrames ?? []).map((frame) => frame.referenceName)]);
  const referenceName = createUniqueReferenceName(baseName, usedNames);
  const node: WorkflowNode = {
    id: `material-${crypto.randomUUID()}`,
    type: 'material',
    position: { x: parent.position.x + (parent.measured?.width ?? parent.width ?? 360) + 120, y: parent.position.y },
    data: { ...createNodeData('material'), title: referenceName, referenceName, body: media.name, media },
  };
  beforeCreate();
  flow.addNodes(node);
  flow.addEdges({ id: `edge-${crypto.randomUUID()}`, type: 'workflow', source: id, target: node.id });
  return node;
}

export function createImageCropMaterial(input: Omit<ImageEditInput, 'marks' | 'editName'> & { crop: DrawingCrop }) {
  return createImageEditedMaterial({ ...input, marks: [], editName: '裁剪' });
}

export function createImageAnnotationMaterial(input: Omit<ImageEditInput, 'crop' | 'editName'>) {
  return createImageEditedMaterial({ ...input, editName: '标注' });
}
