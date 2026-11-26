import type { WorkflowMediaAsset } from '@/lib/workflow-types';
import { maxMotionVideoBytes, resolveMotionCaptureConfig, type MotionCaptureConfig } from './types';
import { createDepthWorker } from './worker-factory';

let active = false;

export async function checkMotionCaptureSupport(signal: AbortSignal) {
  if (!window.isSecureContext || !('gpu' in navigator) || !('VideoEncoder' in window) || !('VideoDecoder' in window)
    || !navigator.storage?.getDirectory || typeof OffscreenCanvas === 'undefined') {
    throw new Error('当前浏览器不支持本地 GPU 视频处理，请使用支持 WebGPU 的新版 Chrome 或 Edge。');
  }
  const gpu = (navigator as unknown as { gpu: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!await gpu.requestAdapter()) throw new Error('无法使用显卡，请开启浏览器硬件加速后重试。');
  signal.throwIfAborted();
  const response = await fetch('/api/motion-capture', { signal });
  if (!response.ok) throw new Error('无法检查素材存储，请重试。');
  const result = await response.json() as { ready: boolean; storageReady: boolean; modelsReady?: boolean };
  if (!result.storageReady) throw new Error('请先配置 TOS 素材存储。');
  if (!result.ready || result.modelsReady === false) throw new Error('浏览器深度模型尚未准备完成，请联系维护者准备模型文件。');
}

type WorkerEvent = { type: 'progress'; progress: number; stage: string }
  | { type: 'error'; error: string }
  | { type: 'result'; blob: Blob; durationSeconds: number };

export async function renderMotionVideoBrowser(input: Parameters<typeof captureMotion>[0], video: Blob) {
  input.signal.throwIfAborted();
  const worker = createDepthWorker();
  const temporaryName = `motion-depth-${crypto.randomUUID()}`;
  try {
    return await new Promise<Extract<WorkerEvent, { type: 'result' }>>((resolve, reject) => {
      const abort = () => reject(new DOMException('已取消处理', 'AbortError'));
      input.signal.addEventListener('abort', abort, { once: true });
      const finish = (result?: Extract<WorkerEvent, { type: 'result' }>, error?: Error) => {
        input.signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else if (result) resolve(result);
      };
      worker.onmessage = (event: MessageEvent<WorkerEvent>) => {
        if (input.signal.aborted) return;
        if (event.data.type === 'progress') input.onProgress(event.data.progress, event.data.stage);
        if (event.data.type === 'error') finish(undefined, new Error(event.data.error));
        if (event.data.type === 'result') finish(event.data);
      };
      worker.onerror = () => finish(undefined, new Error('GPU 处理线程意外停止，请降低精度或刷新页面后重试。'));
      worker.postMessage({ video, config: resolveMotionCaptureConfig(input.config), temporaryName });
    });
  } finally {
    worker.terminate();
    // Termination cancels GPU work immediately. Clean disk state even when the worker cannot run its finally block.
    const root = await navigator.storage.getDirectory().catch(() => undefined);
    await root?.removeEntry(temporaryName, { recursive: true }).catch(() => {});
  }
}

export async function captureMotion(input: {
  media: WorkflowMediaAsset; config: MotionCaptureConfig; signal: AbortSignal;
  onProgress: (progress: number, stage: string) => void;
}): Promise<WorkflowMediaAsset> {
  if (active) throw new Error('已有一个视频正在使用显卡，请等待完成或取消后再处理。');
  active = true;
  try {
    await checkMotionCaptureSupport(input.signal);
    input.onProgress(0, '正在读取视频');
    const url = input.media.storageUrl || input.media.url;
    const source = url.startsWith('blob:') || url.startsWith('data:')
      ? url : `/api/motion-capture/source?url=${encodeURIComponent(url)}`;
    const response = await fetch(source, { signal: input.signal });
    if (!response.ok) throw new Error('无法读取上游视频，请重新上传素材。');
    if (Number(response.headers.get('content-length')) > maxMotionVideoBytes) throw new Error('视频不能超过 200 MB。');
    const video = await response.blob();
    if (!video.size || video.size > maxMotionVideoBytes) throw new Error('视频不能为空或超过 200 MB。');
    const rendered = await renderMotionVideoBrowser(input, video);
    input.signal.throwIfAborted();
    input.onProgress(97, '正在保存深度视频');
    const form = new FormData();
    const name = `${input.media.name.replace(/\.[^.]+$/, '')}-动作捕捉-深度.mp4`;
    form.set('files', rendered.blob, name);
    const uploaded = await fetch('/api/storage/upload', { method: 'POST', body: form, signal: input.signal });
    const result = await uploaded.json() as { error?: string; assets?: WorkflowMediaAsset[] };
    const asset = result.assets?.[0];
    if (!uploaded.ok || !asset?.url || asset.kind !== 'video') throw new Error(result.error || '深度视频保存失败，请重试。');
    input.signal.throwIfAborted();
    input.onProgress(100, '处理完成');
    return { ...asset, storageUrl: asset.url, durationSeconds: rendered.durationSeconds };
  } finally { active = false; }
}
