'use client';

import { useEffect, useRef, useState } from 'react';
import type { AgentAttachment } from '@/lib/workflow-types';
import { uploadAgentMaterials } from './materials';

export function useAgentMaterials(initial: AgentAttachment[] = []) {
  const [attachments, setAttachments] = useState(initial);
  const [isUploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const uploadController = useRef<AbortController | null>(null);

  useEffect(() => () => uploadController.current?.abort(), []);

  const upload = async (files: File[]) => {
    if (!files.length || uploadController.current) return;
    const controller = new AbortController();
    uploadController.current = controller;
    setUploading(true);
    setError('');
    const timeout = setTimeout(() => controller.abort(new DOMException('素材上传超时，请重试。', 'TimeoutError')), 120_000);
    try {
      const added = await uploadAgentMaterials(files, attachments.length, controller.signal);
      if (!controller.signal.aborted) setAttachments((current) => [...current, ...added]);
    } catch (cause) {
      if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') {
        setError(controller.signal.reason?.name === 'TimeoutError' ? '素材上传超时，请重新选择文件后重试。' : cause instanceof Error ? cause.message : '素材上传失败，请重试。');
      }
    } finally {
      clearTimeout(timeout);
      if (uploadController.current === controller) { uploadController.current = null; setUploading(false); }
    }
  };

  const remove = (id: string) => setAttachments((current) => current.filter((asset) => asset.id !== id));
  const clear = () => { setAttachments([]); setError(''); };
  const replace = (next: AgentAttachment[] = []) => {
    uploadController.current?.abort();
    uploadController.current = null;
    setUploading(false);
    setAttachments(next);
    setError('');
  };
  return { attachments, isUploading, error, upload, remove, clear, replace };
}
