'use client';

import { useRef, useState } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { NodeReferenceAsset, WorkflowNode } from '@/lib/workflow-types';
import { prepareReferenceUploads, uploadReferenceFiles } from './uploads';

export function useNodeReferenceUploads(id: string, kind: 'image' | 'video', maxCount: number) {
  const flow = useReactFlow<WorkflowNode>();
  return useReferenceUploads(flow, id, kind, maxCount);
}

export function useReferenceUploads(flow: {
  getNode: (id: string) => WorkflowNode | undefined;
  getNodes: () => WorkflowNode[];
  updateNodeData: (id: string, data: Partial<WorkflowNode['data']>) => void;
}, id: string, kind: 'image' | 'video', maxCount: number) {
  const uploadLock = useRef(false);
  const [error, setError] = useState('');

  const upload = async (files: File[]) => {
    const node = flow.getNode(id);
    if (!files.length || !node || uploadLock.current || node.data.referenceAssets?.some((asset) => asset.media.uploadStatus === 'uploading')) return;
    setError('');
    let pending: NodeReferenceAsset[];
    try { pending = prepareReferenceUploads(files, kind, flow.getNodes(), maxCount, node.data.referenceAssets?.length ?? 0); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '无法添加参考素材。'); return; }
    uploadLock.current = true;
    flow.updateNodeData(id, { referenceAssets: [...(node.data.referenceAssets ?? []), ...pending] });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    const updatePending = (transform: (asset: NodeReferenceAsset, index: number) => NodeReferenceAsset) => {
      const current = flow.getNode(id);
      if (!current) return;
      flow.updateNodeData(id, { referenceAssets: (current.data.referenceAssets ?? []).map((asset) => {
        const index = pending.findIndex((entry) => entry.id === asset.id);
        return index >= 0 ? transform(asset, index) : asset;
      }) });
    };
    // The request continues when the config panel closes; results belong to the node.
    try {
      const uploaded = await uploadReferenceFiles(files, controller.signal);
      updatePending((asset, index) => ({ ...asset, media: uploaded[index] }));
    } catch (cause) {
      const message = controller.signal.aborted ? '素材上传超时，请移除后重新上传。' : cause instanceof Error ? cause.message : '素材上传失败，请重试。';
      updatePending((asset) => ({ ...asset, media: { ...asset.media, uploadStatus: 'failed', uploadError: message } }));
    } finally { clearTimeout(timeout); uploadLock.current = false; }
  };

  const remove = (referenceId: string) => {
    const node = flow.getNode(id);
    const removed = node?.data.referenceAssets?.find((asset) => asset.id === referenceId);
    if (node && removed) {
      const removeMention = (prompt: string) => prompt.replace(/@([\p{L}\p{N}_-]{1,32})/gu,
        (mention, name: string) => name.toLocaleLowerCase() === removed.referenceName.toLocaleLowerCase() ? '' : mention);
      const prompt = removeMention(node.data.imageConfig?.prompt ?? node.data.body);
      flow.updateNodeData(id, { referenceAssets: node.data.referenceAssets?.filter((asset) => asset.id !== referenceId),
        ...(kind === 'image' && node.data.imageConfig ? { imageConfig: { ...node.data.imageConfig, prompt } } : {}),
        body: prompt,
      });
      setError('');
      return prompt;
    }
    setError('');
  };
  return { upload, remove, error };
}
