'use client';

import { NodeToolbar, Position, useReactFlow, useStore } from '@xyflow/react';
import { ArrowRight, CircleAlert, LoaderCircle, ScanLine, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { shallow } from 'zustand/shallow';
import { NodeVideoPreview } from '@/components/canvas/nodes/shared/NodeVideoPreview';
import { prepareMaterialFiles, uploadMaterials } from '@/components/canvas/nodes/material/material-import';
import { GenerationLoading } from '@/components/workspace/GenerationLoading';
import { referenceNamePattern } from '@/features/image-generation/references';
import { cancelMotionNode, runMotionNode } from '@/features/motion-capture/workflow';
import { captureMotion, checkMotionCaptureSupport } from '@/features/motion-capture/client';
import { motionCapturePresets, resolveMotionCaptureConfig } from '@/features/motion-capture/types';
import { getWorkflowMediaUrl } from '@/lib/media-url';
import type { WorkflowNode } from '@/lib/workflow-types';

const directMotionSourceValue = 'direct-upload';
const motionVideoAccept = 'video/mp4,video/quicktime,video/webm,video/ogg,video/x-m4v,.mp4,.mov,.webm,.ogv,.m4v';

export function MotionCaptureNode({ id, data, capture = captureMotion }: { id: string; data: WorkflowNode['data']; capture?: typeof captureMotion }) {
  const flow = useReactFlow<WorkflowNode>();
  const sources = useStore((state) => {
    const sourceIds = new Set(state.edges.filter((edge) => edge.target === id).map((edge) => edge.source));
    return (state.nodes as WorkflowNode[]).filter((node) => sourceIds.has(node.id) && node.data.media?.kind === 'video');
  }, shallow);
  const source = sources.find((node) => node.id === data.motionCaptureSourceNodeId) ?? (sources.length === 1 ? sources[0] : undefined);
  const directSource = data.motionCaptureSourceIsDirect && data.motionCaptureInputMedia?.kind === 'video'
    ? data.motionCaptureInputMedia : undefined;
  const selectedSource = data.motionCaptureSourceIsDirect ? directSource : source?.data.media?.kind === 'video' ? source.data.media : undefined;
  const selectedSourceValue = directSource ? directMotionSourceValue : source?.id ?? '';
  const config = resolveMotionCaptureConfig(data.motionCaptureConfig);
  const processing = data.motionCaptureStatus === 'processing';
  const progress = data.motionCaptureProgress ?? 0;
  const stage = data.motionCaptureStage ?? '正在准备';
  const [ready, setReady] = useState<boolean | null>(null);
  const [environmentError, setEnvironmentError] = useState('');
  const operation = useRef<AbortController | null>(null);
  const uploadOperation = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  useEffect(() => () => { operation.current?.abort(); uploadOperation.current?.abort(); }, []);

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
    if (operation.current || !selectedSource || !ready) return;
    const controller = new AbortController();
    operation.current = controller;
    try { await runMotionNode(id, flow, { signal: controller.signal, capture }); }
    catch { /* The shared runner writes the error on the node. */ }
    finally { operation.current = null; }
  };

  const clearProcessedOutput = () => ({ media: undefined, motionCaptureOutputMode: undefined,
    motionCaptureStatus: undefined, motionCaptureError: undefined, motionCaptureProgress: undefined,
    motionCaptureStage: undefined, generationId: undefined, generatedAt: undefined });

  const selectSource = (value: string) => {
    if (value === directMotionSourceValue) {
      if (!directSource) return;
      flow.updateNodeData(id, { motionCaptureSourceNodeId: undefined, motionCaptureSourceIsDirect: true, ...clearProcessedOutput() });
      return;
    }
    flow.updateNodeData(id, { motionCaptureSourceNodeId: value, motionCaptureSourceIsDirect: false, ...clearProcessedOutput() });
  };

  const uploadVideo = async (event: ChangeEvent<HTMLInputElement>) => {
    const [file] = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!file || uploadOperation.current || operation.current) return;
    let prepared: ReturnType<typeof prepareMaterialFiles>;
    try {
      prepared = prepareMaterialFiles([file]);
      if (prepared[0].kind !== 'video') throw new Error('请选择 MP4、MOV 或 WebM 视频。');
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : '视频文件无效，请重新选择。');
      return;
    }

    const controller = new AbortController();
    uploadOperation.current = controller;
    setUploading(true);
    setUploadError('');
    try {
      const [uploaded] = await uploadMaterials([file], controller.signal);
      if (!uploaded || uploaded.kind !== 'video') throw new Error('上传结果中没有视频，请重试。');
      flow.updateNodeData(id, {
        motionCaptureInputMedia: uploaded,
        motionCaptureSourceNodeId: undefined,
        motionCaptureSourceIsDirect: true,
        ...clearProcessedOutput(),
      });
    } catch (error) {
      if (!controller.signal.aborted) setUploadError(error instanceof Error ? error.message : '视频上传失败，请重试。');
    } finally {
      if (uploadOperation.current === controller) uploadOperation.current = null;
      setUploading(false);
    }
  };

  const referenceInvalid = Boolean(data.referenceName && !referenceNamePattern.test(data.referenceName));

  return (
    <>
      {data.configOpen ? (
        <NodeToolbar position={Position.Bottom} offset={18} align="center" className="nodrag nopan !z-50 w-[min(690px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">
          <form data-node-config-panel className="nodrag nowheel max-h-[calc(100dvh-180px)] overflow-y-auto rounded-[18px] border border-white/[.16] bg-panel/95 p-4 shadow-[0_18px_60px_rgba(0,0,0,.42)] backdrop-blur-xl" onSubmit={(event) => { event.preventDefault(); void processVideo(); }}>
            <input ref={fileInput} type="file" accept={motionVideoAccept} className="hidden" aria-label="上传深度捕捉视频"
              disabled={processing || uploading} onChange={(event) => { void uploadVideo(event); }} />
            <h3 className="text-xs font-bold text-ink">动作捕捉设置</h3>
            <p className="mb-4 mt-1 text-[11px] leading-5 text-secondary">生成连续灰阶的深度视频，保留人物与场景的远近层次。</p>
            <label className="block text-[11px] text-secondary">
              输入视频
              <span className="mt-1.5 flex gap-2">
                <select aria-label="动作捕捉输入视频" className="h-11 min-w-0 flex-1 rounded-[10px] border border-white/[.14] bg-[#111] px-3 text-xs text-ink outline-none focus-visible:border-white/60"
                  disabled={processing || uploading} value={selectedSourceValue} onChange={(event) => selectSource(event.target.value)}>
                  <option value="" disabled>{sources.length || directSource ? '选择一个输入视频' : '连接或上传视频素材'}</option>
                  {sources.map((node) => <option key={node.id} value={node.id}>{node.data.media?.name || node.data.title}</option>)}
                  {directSource ? <option value={directMotionSourceValue}>{directSource.name}</option> : null}
                </select>
                <button type="button" className="flex h-11 shrink-0 items-center gap-2 rounded-[10px] border border-white/[.12] bg-white/[.07] px-3 text-xs text-ink hover:bg-white/[.12] focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50"
                  disabled={processing || uploading} onClick={() => fileInput.current?.click()} aria-label="直接上传深度捕捉视频">
                  {uploading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Upload size={14} aria-hidden="true" />}
                  {uploading ? '上传中…' : '上传视频'}
                </button>
              </span>
            </label>
            {uploadError ? <p role="alert" className="mt-2 text-[11px] leading-5 text-red-200">{uploadError}</p> : null}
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
                : <button type="submit" disabled={!selectedSource || !ready || referenceInvalid || uploading} className="flex h-11 shrink-0 items-center gap-2 rounded-[10px] border border-white/[.12] bg-white/10 px-4 text-xs font-semibold text-white hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40"><ArrowRight size={15} aria-hidden="true" />{data.media ? '重新处理' : '开始处理'}</button>}
            </div>
          </form>
        </NodeToolbar>
      ) : null}
      <div className="relative">
        {data.media?.kind === 'video' ? <NodeVideoPreview key={data.media.url} src={getWorkflowMediaUrl(data.media)} label="深度捕捉结果" disabled={processing} />
          : selectedSource ? <NodeVideoPreview key={selectedSource.url} src={getWorkflowMediaUrl(selectedSource)} label={selectedSource.name} disabled={processing} />
          : <div aria-hidden={processing || undefined} className="flex aspect-video flex-col items-center justify-center gap-2 text-secondary"><ScanLine size={24} strokeWidth={1.5} aria-hidden="true" /><span className="text-[11px]">连接或上传视频素材，生成深度视频</span></div>}
        {processing ? <GenerationLoading kind="depth" label={stage} progress={progress} /> : null}
      </div>
      {data.motionCaptureError ? <p role="alert" className="flex items-start gap-1.5 px-3 py-2 text-[11px] leading-5 text-red-200"><CircleAlert size={13} className="mt-1 shrink-0" aria-hidden="true" />{data.motionCaptureError}</p> : null}
      {data.media && data.motionCaptureOutputMode !== 'depth' ? <p className="px-3 pt-2 text-[11px] leading-5 text-secondary">这是旧版遮罩结果，重新处理后生成深度视频。</p> : null}
    </>
  );
}
