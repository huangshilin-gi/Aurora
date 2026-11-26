'use client';

import { useEffect, useRef, useState } from 'react';
import { renderMotionVideoBrowser } from '@/features/motion-capture/client';
import type { MotionCaptureQuality } from '@/features/motion-capture/types';
import { ReactFlow, useNodesState } from '@xyflow/react';
import { MotionCaptureNode } from '@/components/canvas/nodes/motion/MotionCaptureNode';
import type { WorkflowNode } from '@/lib/workflow-types';

const previewTypes = { motionPreview: MotionCaptureNode };
const previewNodes: WorkflowNode[] = [{ id: 'motion-preview', type: 'motionPreview', position: { x: 0, y: 0 }, selected: true,
  style: { width: 320 }, data: { kind: 'motion', title: '动作捕捉', body: '', accent: '', configOpen: true } }];

export default function MotionBrowserCheck() {
  const [nodes, , onNodesChange] = useNodesState(previewNodes);
  const operation = useRef<AbortController | null>(null);
  const [quality, setQuality] = useState<MotionCaptureQuality>('low');
  const [status, setStatus] = useState('等待验证');
  const [heartbeat, setHeartbeat] = useState(0);
  const [results, setResults] = useState<Array<{ quality: string; url: string; details: string }>>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { const timer = setInterval(() => setHeartbeat((value) => value + 1), 100); return () => { clearInterval(timer); operation.current?.abort(); }; }, []);
  const run = async () => {
    setBusy(true);
    const started = performance.now();
    try {
      const response = await fetch('/motion-browser-fixture.mp4');
      const video = await response.blob();
      const controller = new AbortController();
      operation.current = controller;
      const value = await renderMotionVideoBrowser({ media: { kind: 'video', name: 'fixture.mp4', mimeType: 'video/mp4', url: '' }, config: { quality, contrast: 1, invert: false }, signal: controller.signal,
        onProgress(progress, stage) { setStatus(`${progress}% ${stage}`); } }, video);
      const url = URL.createObjectURL(value.blob);
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      const { Input, BlobSource, ALL_FORMATS } = await import('mediabunny');
      const input = new Input({ source: new BlobSource(value.blob), formats: ALL_FORMATS });
      try {
        const track = await input.getPrimaryVideoTrack();
        const audio = await input.getPrimaryAudioTrack();
        const details = JSON.stringify({ seconds, bytes: value.blob.size, duration: value.durationSeconds,
          width: await track?.getDisplayWidth(), height: await track?.getDisplayHeight(),
          audioCodec: await audio?.getCodec(), videoStats: await track?.computePacketStats() }, null, 2);
        setResults((previous) => [...previous, { quality, url, details }]);
        setStatus(`完成 ${quality}`);
      } finally { input.dispose(); operation.current = null; setBusy(false); }
    } catch (error) { setStatus(error instanceof DOMException && error.name === 'AbortError' ? '已取消，Worker 已终止' : String(error)); setBusy(false); }
  };
  return <main style={{ padding: 32, maxWidth: 1100, margin: 'auto', color: 'white', height: '100dvh', overflow: 'auto' }}>
    <h1>动作捕捉浏览器验证</h1>
    <div style={{ height: 710 }}><ReactFlow nodeTypes={previewTypes} nodes={nodes} onNodesChange={onNodesChange} defaultViewport={{ x: 200, y: 0, zoom: 0.5 }} /></div>
    <p>仅使用本机测试素材，不上传结果。主线程心跳：{heartbeat}</p>
    <select aria-label="测试精度" value={quality} disabled={busy} onChange={(event) => setQuality(event.target.value as MotionCaptureQuality)} style={{ background: '#222', padding: 12 }}>
      <option value="low">低</option><option value="medium">中</option><option value="high">高</option>
    </select>
    <button disabled={busy} onClick={() => void run()} style={{ padding: 12, margin: 12 }}>开始验证</button>
    <button disabled={!busy} onClick={() => { operation.current?.abort(); operation.current = null; setStatus('正在取消'); }} style={{ padding: 12 }}>取消验证</button>
    <p role="status">{status}</p>
    {results.map((result, index) => <section key={index}><h2>{result.quality}</h2><pre>{result.details}</pre>
      <video src={result.url} controls style={{ width: 480 }} /><a href={result.url} download={`motion-${result.quality}.mp4`}>下载 {result.quality}</a></section>)}
  </main>;
}
