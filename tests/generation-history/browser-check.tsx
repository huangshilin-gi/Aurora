'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CanvasMediaSession, createCanvas, saveCanvas } from '@/features/workspaces/canvas-repository';
import { collectGenerationHistory } from '@/features/generation-history/history';
import { createNodeData } from '@/components/canvas/node-palette';
import type { WorkflowNode } from '@/lib/workflow-types';

/** Local-only synthetic fixture. A temporary route mounts this; it never calls generation APIs. */
export default function HistoryBrowserCheck() {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const create = async (long = false) => {
    setStatus('正在准备测试画布');
    try {
      const canvas = await createCanvas();
      const imageBlob = await (await fetch('/__history-fixture.png')).blob();
      const videoBlob = await (await fetch('/__history-fixture.mp4')).blob();
      const generatedImages = [1, 2, 3].map((index) => ({ kind: 'image' as const, name: `测试图片${index}.png`, mimeType: 'image/png', url: URL.createObjectURL(imageBlob) }));
      const video = { kind: 'video' as const, name: '测试视频.mp4', mimeType: 'video/mp4', url: URL.createObjectURL(videoBlob), durationSeconds: 1.3 };
      const now = Date.now();
      const image: WorkflowNode = { id: 'history-image', type: 'image', position: { x: 120, y: 170 }, data: {
        ...createNodeData('image'), title: '测试多图结果', referenceName: '测试图', media: generatedImages[0], generatedImages,
        imageGenerationStatus: 'succeeded', generationId: 'fixture-image', generatedAt: now,
      } };
      const motion: WorkflowNode = { id: 'history-depth', type: 'motion', position: { x: 560, y: 190 }, data: {
        ...createNodeData('motion'), title: '测试深度结果', referenceName: '测试深度', media: video,
        motionCaptureStatus: 'succeeded', motionCaptureOutputMode: 'depth', generationId: 'fixture-depth', generatedAt: now - 86400000,
      } };
      const removed: WorkflowNode = { id: 'history-removed', type: 'video', position: { x: 0, y: 0 }, data: {
        ...createNodeData('video'), title: '测试已移除视频', referenceName: '测试视频', media: video,
        videoGenerationStatus: 'succeeded', videoTaskId: 'must-not-resume', generationId: 'fixture-removed', generatedAt: now - 2 * 86400000,
      } };
      const session = new CanvasMediaSession();
      const older = long ? Array.from({ length: 14 }, (_, index): WorkflowNode => ({ ...image, id: `old-image-${index}`,
        data: { ...image.data, title: `较早的图片${index + 1}`, generatedImages: [generatedImages[0]], generationId: `fixture-old-${index}`,
          generatedAt: now - (index + 3) * 86400000 },
      })) : [];
      await saveCanvas({ ...canvas, title: long ? '长历史验证（测试）' : '生成历史验证（测试）', agentOpen: false, nodes: [image, motion],
        generationHistory: collectGenerationHistory([], [image, motion, removed, ...older]), viewport: { x: -30, y: 20, zoom: 0.8 },
      }, session);
      generatedImages.forEach((asset) => URL.revokeObjectURL(asset.url));
      URL.revokeObjectURL(video.url);
      router.push(`/canvas/${canvas.id}`);
    } catch (error) { setStatus(error instanceof Error ? error.message : '测试画布创建失败'); }
  };
  return <main style={{ padding: 40, color: 'white' }}><h1>生成历史测试</h1><p>使用本地合成素材，不调用生图或生视频接口。</p>
    <button type="button" onClick={() => void create()} disabled={Boolean(status)}>创建历史测试画布</button>
    <button type="button" onClick={() => void create(true)} disabled={Boolean(status)}>创建长历史测试画布</button><p role="status">{status}</p></main>;
}
