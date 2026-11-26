'use client';

import { NodeToolbar, Position, useReactFlow, useStore } from '@xyflow/react';
import { ArrowRight, CircleAlert, LoaderCircle, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { shallow } from 'zustand/shallow';
import { referenceNamePattern } from '@/features/image-generation/references';
import { cancelMotionNode, runMotionNode } from '@/features/motion-capture/workflow';
import { captureMotion, checkMotionCaptureSupport } from '@/features/motion-capture/client';
import { motionCapturePresets, resolveMotionCaptureConfig } from '@/features/motion-capture/types';
import type { WorkflowNode } from '@/lib/workflow-types';

export function MotionCaptureNode({ id, data, capture = captureMotion }: { id: string; data: WorkflowNode['data']; capture?: typeof captureMotion }) {
  const flow = useReactFlow<WorkflowNode>();
  const sources = useStore((state) => {
    const sourceIds = new Set(state.edges.filter((edge) => edge.target === id).map((edge) => edge.source));
    return (state.nodes as WorkflowNode[]).filter((node) => sourceIds.has(node.id) && node.data.media?.kind === 'video');
  }, shallow);
  const source = sources.find((node) => node.id === data.motionCaptureSourceNodeId) ?? (sources.length === 1 ? sources[0] : undefined);
  const config = resolveMotionCaptureConfig(data.motionCaptureConfig);
  const processing = data.motionCaptureStatus === 'processing';
  const progress = data.motionCaptureProgress ?? 0;
  const stage = data.motionCaptureStage ?? '正在准备';
  const [ready, setReady] = useState<boolean | null>(null);
  const [environmentError, setEnvironmentError] = useState('');
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  useEffect(() => {
    if (!data.configOpen) return;
    const controller = new AbortController();
    setReady(null);
    setEnvironmentError('');
    checkMotionCaptureSupport(controller.signal).then(() => {
      if (controller.signal.aborted) return;
      setReady(true);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setReady(false);
      setEnvironmentError(error instanceof Error ? error.message : '服务检查失败，请重新打开设置。');
    });
    return () => controller.abort();
  }, [data.configOpen]);

  const processVideo = async () => {
    if (operation.current || !source?.data.media || !ready) return;
    const controller = new AbortController();
    operation.current = controller;
    try { await runMotionNode(id, flow, { signal: controller.signal, capture }); }
    catch { /* The shared runner writes the error on the node. */ }
    finally { operation.current = null; }
  };
  const referenceInvalid = Boolean(data.referenceName && !referenceNamePattern.test(data.referenceName));

  return (
    <>
      {data.configOpen ? (
        <NodeToolbar position={Position.Bottom} offset={18} align="center" className="nodrag nopan !z-50 w-[min(480px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">
          <form data-node-config-panel className="nodrag nowheel max-h-[calc(100dvh-180px)] overflow-y-auto rounded-[18px] border border-white/[.16] bg-panel/95 p-4 shadow-[0_18px_60px_rgba(0,0,0,.42)] backdrop-blur-xl" onSubmit={(event) => { event.preventDefault(); void processVideo(); }}>
            <h3 className="text-xs font-bold text-ink">动作捕捉设置</h3>
            <p className="mb-4 mt-1 text-[11px] leading-5 text-secondary">生成连续灰阶的深度视频，保留人物与场景的远近层次。</p>
            <label className="block text-[11px] text-secondary">
              输入视频
              <select aria-label="动作捕捉输入视频" className="mt-1.5 h-11 w-full rounded-[10px] border border-white/[.14] bg-[#111] px-3 text-xs text-ink outline-none focus-visible:border-white/60" disabled={processing || !sources.length} value={source?.id || ''} onChange={(event) => flow.updateNodeData(id, { motionCaptureSourceNodeId: event.target.value })}>
                <option value="" disabled>{sources.length ? '选择一个已连接的视频' : '请在左侧连接视频素材'}</option>
                {sources.map((node) => <option key={node.id} value={node.id}>{node.data.media?.name || node.data.title}</option>)}
              </select>
            </label>
            <label className="mt-4 block text-[11px] text-secondary">处理精度
              <select aria-label="动作捕捉处理精度" className="mt-1.5 h-11 w-full rounded-[10px] border border-white/[.14] bg-[#111] px-3 text-xs text-ink outline-none focus-visible:border-white/60" disabled={processing} value={config.quality} onChange={(event) => flow.updateNodeData(id, { motionCaptureConfig: { ...config, quality: event.target.value as typeof config.quality } })}>
                <option value="low">低 · 节省资源</option><option value="medium">中 · 均衡（推荐）</option><option value="high">高 · 更多细节</option>
              </select>
              <span className="mt-1.5 block leading-5 text-muted">{motionCapturePresets[config.quality].description}</span>
            </label>
            <div className="mt-4 grid grid-cols-2 gap-4">
              <label className="block text-[11px] text-secondary">深度对比度 <span className="float-right tabular-nums">{config.contrast.toFixed(2)}×</span>
                <input className="mt-1 block h-8 w-full accent-white" type="range" aria-label="深度对比度" min="0.5" max="2" step="0.05" value={config.contrast} disabled={processing} onChange={(event) => flow.updateNodeData(id, { motionCaptureConfig: { ...config, contrast: Number(event.target.value) } })} />
              </label>
              <label className="block text-[11px] text-secondary">灰阶方向
                <select aria-label="深度灰阶方向" className="mt-1.5 h-9 w-full rounded-[10px] border border-white/[.14] bg-[#111] px-2 text-xs text-ink outline-none focus-visible:border-white/60" disabled={processing} value={config.invert ? 'inverted' : 'normal'} onChange={(event) => flow.updateNodeData(id, { motionCaptureConfig: { ...config, invert: event.target.value === 'inverted' } })}>
                  <option value="normal">近白远黑</option><option value="inverted">近黑远白</option>
                </select>
              </label>
            </div>
            <label className="mt-4 block text-[11px] text-secondary">输出引用名称
              <input className="mt-1.5 h-11 w-full rounded-[10px] border border-white/[.14] bg-black/25 px-3 text-xs text-ink outline-none placeholder:text-muted focus-visible:border-white/60" aria-label="动作捕捉引用名称" placeholder="处理完成后自动命名" value={data.referenceName || ''} maxLength={32} aria-invalid={referenceInvalid} disabled={processing} onChange={(event) => flow.updateNodeData(id, { referenceName: event.target.value.replace(/^@/, '') })} />
            </label>
            {referenceInvalid ? <p className="mt-1 text-[11px] text-red-200">名称只支持中文、字母、数字、下划线和短横线。</p> : null}
            <p className="mb-3 mt-3 text-[11px] leading-5 text-secondary">最长 60 秒 · 长边最高 {motionCapturePresets[config.quality].outputSize}px · 保留原声 MP4</p>
            {environmentError ? <p role="alert" className="mb-3 text-[11px] leading-5 text-red-200">{environmentError}</p> : null}
            <div className="flex items-center justify-between gap-3 border-t border-white/[.1] pt-3">
              <span className="text-[11px] text-secondary">{ready === null ? '正在检查显卡与浏览器…' : '本机 GPU 处理 · 首次需下载模型'}</span>
              {processing ? <button type="button" className="h-11 rounded-[10px] border border-white/20 px-4 text-xs text-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white" onClick={() => cancelMotionNode(id)}>取消处理</button>
                : <button type="submit" disabled={!source || !ready || referenceInvalid} className="flex h-11 shrink-0 items-center gap-2 rounded-[10px] border border-white/[.12] bg-white/10 px-4 text-xs font-semibold text-white hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40"><ArrowRight size={15} aria-hidden="true" />{data.media ? '重新处理' : '开始处理'}</button>}
            </div>
          </form>
        </NodeToolbar>
      ) : null}
      <div className="relative">
        {data.media?.kind === 'video' ? <video className="nowheel block h-auto w-full cursor-grab object-contain active:cursor-grabbing" src={data.media.url} controls preload="metadata" draggable={false} aria-label="动作捕捉处理结果" />
          : <div className="flex aspect-video flex-col items-center justify-center gap-2 text-secondary"><ScanLine size={24} strokeWidth={1.5} aria-hidden="true" /><span className="text-[11px]">连接视频素材，生成深度视频</span></div>}
        {processing ? <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 px-6 text-center" role="status">
          <div className="flex items-center gap-2 text-xs text-white"><LoaderCircle size={17} className="animate-spin" aria-hidden="true" />{stage}</div>
          <progress className="h-1.5 w-full accent-white" value={progress} max={100} aria-label="动作捕捉处理进度" />
          <span className="text-[11px] tabular-nums text-secondary">{progress}%</span>
        </div> : null}
      </div>
      {data.motionCaptureError ? <p role="alert" className="flex items-start gap-1.5 px-3 py-2 text-[11px] leading-5 text-red-200"><CircleAlert size={13} className="mt-1 shrink-0" aria-hidden="true" />{data.motionCaptureError}</p> : null}
      {data.media && data.motionCaptureOutputMode !== 'depth' ? <p className="px-3 pt-2 text-[11px] leading-5 text-secondary">这是旧版遮罩结果，重新处理后生成深度视频。</p> : null}
      {data.media ? <p className="truncate px-3 py-2 text-[11px] text-secondary" title={data.referenceName ? `@${data.referenceName}` : undefined}>{data.referenceName ? `@${data.referenceName}` : '已处理视频'} · 连接右侧视频节点引用</p> : null}
    </>
  );
}
