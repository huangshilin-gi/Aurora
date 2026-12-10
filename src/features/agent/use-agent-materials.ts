'use client';

import { useEffect, useRef, useState } from 'react';
import type { AgentAttachment } from '@/lib/workflow-types';
import { prepareAgentMaterialUploads, uploadAgentMaterials } from './materials';

export function useAgentMaterials(initial: AgentAttachment[] = []) {
  const [attachments, setAttachments] = useState(initial);
  const [isUploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const uploadController = useRef<AbortController | null>(null);
  const previewUrls = useRef(new Set<string>());

  useEffect(() => () => {
    uploadController.current?.abort();
    previewUrls.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrls.current.clear();
  }, []);

  const upload = async (files: File[]) => {
    if (!files.length || uploadController.current) return;
    let pending: AgentAttachment[];
    try {
      pending = prepareAgentMaterialUploads(files, attachments.length);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '素材上传失败，请重试。');
      return;
    }
    const controller = new AbortController();
    uploadController.current = controller;
    setUploading(true);
    setError('');
    pending.forEach(({ url }) => previewUrls.current.add(url));
    setAttachments((current) => [...current, ...pending]);
    const timeout = setTimeout(() => controller.abort(new DOMException('素材上传超时，请重试。', 'TimeoutError')), 120_000);
    try {
      const added = await uploadAgentMaterials(files, attachments.length, controller.signal);
      if (!controller.signal.aborted) {
        setAttachments((current) => current.map((attachment) => {
          const index = pending.findIndex(({ id }) => id === attachment.id);
          return index < 0 ? attachment : { ...added[index], id: attachment.id };
        }));
        requestAnimationFrame(() => pending.forEach(({ url }) => {
          URL.revokeObjectURL(url);
          previewUrls.current.delete(url);
        }));
      }
    } catch (cause) {
      if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') {
        const message = controller.signal.reason?.name === 'TimeoutError' ? '素材上传超时，可移除后重新上传。'
          : cause instanceof Error ? cause.message : '素材上传失败，可移除后重新上传。';
        setError(message);
        setAttachments((current) => current.map((attachment) => pending.some(({ id }) => id === attachment.id)
          ? { ...attachment, uploadStatus: 'failed', uploadError: message }
          : attachment));
      }
    } finally {
      clearTimeout(timeout);
      if (uploadController.current === controller) { uploadController.current = null; setUploading(false); }
    }
  };

  const remove = (id: string) => {
    const removed = attachments.find((asset) => asset.id === id);
    if (removed?.url.startsWith('blob:')) {
      URL.revokeObjectURL(removed.url);
      previewUrls.current.delete(removed.url);
    }
    setAttachments((current) => current.filter((asset) => asset.id !== id));
    setError('');
  };
  const clear = () => {
    attachments.forEach(({ url }) => {
      if (url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
        previewUrls.current.delete(url);
      }
    });
    setAttachments([]);
    setError('');
  };
  const replace = (next: AgentAttachment[] = []) => {
    uploadController.current?.abort();
    uploadController.current = null;
    setUploading(false);
    attachments.forEach(({ url }) => {
      if (url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
        previewUrls.current.delete(url);
      }
    });
    setAttachments(next);
    setError('');
  };
  return { attachments, isUploading, error, upload, remove, clear, replace };
}
