import type { AgentMessage, AgentWorkflowTask, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { replaceMotionCaptureSourceAlias } from '../agent/motion-capture-label';
import { getAuthenticatedAccount } from '../auth/auth-store';
import { createCanvasDocument, defaultCanvasTitle, type CanvasDocument, type CanvasSummary } from './types';
import { abortable } from './abortable';

const assetPrefix = 'canvas-asset:';
const canvasesApiPath = '/api/canvases';
const assetsApiPath = '/api/assets';
export const canvasSavedEvent = 'vc-agent:canvas-saved';
let canvasRevision = 0;

export class WorkspaceAuthenticationError extends Error {
  constructor() { super('请先登录账号'); this.name = 'WorkspaceAuthenticationError'; }
}

export class CanvasOwnershipError extends Error {
  constructor() { super('这张画布不属于当前账号。'); this.name = 'CanvasOwnershipError'; }
}

export class CanvasDeletedError extends Error {
  constructor() { super('这张画布已被删除，请返回工作台。'); this.name = 'CanvasDeletedError'; }
}

class CanvasApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'CanvasApiError';
  }
}

function requireAccountId() {
  const accountId = getAuthenticatedAccount();
  if (!accountId) throw new WorkspaceAuthenticationError();
  return accountId;
}

export function getCanvasRevision() { return canvasRevision; }
export function subscribeToCanvasChanges(listener: () => void) {
  window.addEventListener(canvasSavedEvent, listener);
  return () => window.removeEventListener(canvasSavedEvent, listener);
}

async function readResponsePayload(response: Response): Promise<Record<string, unknown>> {
  const body = await response.text();
  if (!body) return {};
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

async function requestJson<T>(url: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const response = await fetch(url, {
    ...init,
    cache: 'no-store',
    signal: signal ?? init.signal,
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    const message = typeof payload.error === 'string' ? payload.error : `画布数据库请求失败（HTTP ${response.status}）。`;
    throw new CanvasApiError(response.status, message);
  }
  return payload as T;
}

async function requestVoid(url: string, init: RequestInit = {}, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const response = await fetch(url, {
    ...init,
    cache: 'no-store',
    signal: signal ?? init.signal,
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    const message = typeof payload.error === 'string' ? payload.error : `画布数据库请求失败（HTTP ${response.status}）。`;
    throw new CanvasApiError(response.status, message);
  }
}

function assetUrl(assetId: string) {
  return `${assetsApiPath}/${encodeURIComponent(assetId)}`;
}

function assetIdFromUrl(url: string): string | undefined {
  const prefix = `${assetsApiPath}/`;
  if (!url.startsWith(prefix)) return undefined;
  const encodedId = url.slice(prefix.length);
  try {
    const id = decodeURIComponent(encodedId);
    return id.startsWith(assetPrefix) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keeps temporary browser URLs alive while a canvas is open and uploads their bytes
 * to the server-owned asset table before the canvas document is committed.
 */
export class CanvasMediaSession {
  private assetIds = new Map<string, string>();
  private pendingAssets = new Map<string, Blob>();
  private conversions = new Map<string, Promise<string>>();
  private restoredUrls = new Map<string, string>();

  stageLocalMedia(blob: Blob): string {
    const id = `${assetPrefix}${crypto.randomUUID()}`;
    const url = URL.createObjectURL(blob);
    this.restoredUrls.set(id, url);
    this.assetIds.set(url, id);
    this.pendingAssets.set(id, blob);
    return url;
  }

  async storeMedia(media: WorkflowMediaAsset, signal?: AbortSignal): Promise<WorkflowMediaAsset> {
    signal?.throwIfAborted();
    if (media.storageUrl) return { ...media, url: media.storageUrl };
    const existing = this.assetIds.get(media.url) ?? assetIdFromUrl(media.url);
    if (existing) return { ...media, url: existing };
    if (!media.url.startsWith('blob:')) return media;

    let conversion = this.conversions.get(media.url);
    if (!conversion) {
      conversion = (async () => {
        const response = await fetch(media.url, { signal });
        if (!response.ok) throw new Error(`无法保存素材「${media.name}」，请重新上传后重试。`);
        const blob = await response.blob();
        signal?.throwIfAborted();
        const id = `${assetPrefix}${crypto.randomUUID()}`;
        this.assetIds.set(media.url, id);
        this.pendingAssets.set(id, blob);
        return id;
      })();
      this.conversions.set(media.url, conversion);
      conversion.catch(() => this.conversions.delete(media.url));
    }
    return { ...media, url: await conversion };
  }

  async uploadPendingAssets(signal: AbortSignal): Promise<void> {
    for (const [assetId, blob] of this.pendingAssets) {
      signal.throwIfAborted();
      const response = await fetch(assetsApiPath, {
        method: 'POST',
        headers: {
          'content-type': blob.type || 'application/octet-stream',
          'x-asset-id': assetId,
        },
        body: blob,
        signal,
      });
      const payload = await readResponsePayload(response);
      if (!response.ok) {
        const message = typeof payload.error === 'string' ? payload.error : `素材「${assetId}」保存失败。`;
        throw new CanvasApiError(response.status, message);
      }
    }
  }

  async restoreMedia(media: WorkflowMediaAsset): Promise<WorkflowMediaAsset> {
    if (media.uploadStatus === 'uploading') {
      media = { ...media, uploadStatus: 'failed', uploadError: '上次上传已中断，请重新上传。' };
    }
    if (!media.url.startsWith(assetPrefix)) return media;
    const url = assetUrl(media.url);
    this.assetIds.set(url, media.url);
    return { ...media, url };
  }

  getPendingAssets() { return [...this.pendingAssets.entries()]; }
  markCommitted(ids: string[]) { ids.forEach((id) => this.pendingAssets.delete(id)); }

  dispose() {
    this.restoredUrls.forEach((url) => URL.revokeObjectURL(url));
    this.restoredUrls.clear();
    this.pendingAssets.clear();
    this.conversions.clear();
  }
}

async function mapNodeMedia(nodes: WorkflowNode[], transform: (media: WorkflowMediaAsset) => Promise<WorkflowMediaAsset>): Promise<WorkflowNode[]> {
  return Promise.all(nodes.map(async (node) => {
    const { selected: _selected, dragging: _dragging, resizing: _resizing, measured: _measured, ...storedNode } = node;
    const [media, motionCaptureInputMedia, attachments, storyboardFrames, generatedImages, referenceAssets] = await Promise.all([
      node.data.media ? transform(node.data.media) : undefined,
      node.data.motionCaptureInputMedia ? transform(node.data.motionCaptureInputMedia) : undefined,
      node.data.attachments ? Promise.all(node.data.attachments.map(transform)) : undefined,
      node.data.storyboardFrames ? Promise.all(node.data.storyboardFrames.map(async (frame) => ({ ...frame, media: await transform(frame.media) }))) : undefined,
      node.data.generatedImages ? Promise.all(node.data.generatedImages.map(transform)) : undefined,
      node.data.referenceAssets ? Promise.all(node.data.referenceAssets.map(async (asset) => ({ ...asset, media: await transform(asset.media) }))) : undefined,
    ]);
    return { ...storedNode, data: { ...node.data, configOpen: false, media, motionCaptureInputMedia, attachments, storyboardFrames, generatedImages, referenceAssets } };
  }));
}

function notifyCanvasChanges() {
  canvasRevision += 1;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(canvasSavedEvent));
}

function mapApiError(error: unknown, treatNotFoundAsDeleted = false): never {
  if (error instanceof CanvasApiError) {
    if (error.status === 401) throw new WorkspaceAuthenticationError();
    if (error.status === 403) throw new CanvasOwnershipError();
    if (treatNotFoundAsDeleted && error.status === 404) throw new CanvasDeletedError();
  }
  throw error;
}

async function fetchCanvasDocument(id: string, signal?: AbortSignal): Promise<CanvasDocument | undefined> {
  try {
    const result = await requestJson<{ canvas?: CanvasDocument }>(`${canvasesApiPath}/${encodeURIComponent(id)}`, {}, signal);
    return result.canvas;
  } catch (error) {
    if (error instanceof CanvasApiError && error.status === 404) return undefined;
    mapApiError(error);
  }
}

async function persistCanvas(canvas: CanvasDocument, mediaSession: CanvasMediaSession, signal: AbortSignal, creating = false): Promise<{ canvas: CanvasDocument; summary: CanvasSummary }> {
  requireAccountId();
  signal.throwIfAborted();
  const transform = (media: WorkflowMediaAsset) => mediaSession.storeMedia(media, signal);
  const [nodes, historyNodes] = await abortable(Promise.all([
    mapNodeMedia(canvas.nodes, transform),
    mapNodeMedia((canvas.generationHistory ?? []).map((entry) => entry.node), transform),
  ]), signal);
  const storedCanvas: CanvasDocument = {
    ...canvas,
    title: canvas.title.trim() || defaultCanvasTitle,
    nodes,
    generationHistory: canvas.generationHistory?.map((entry, index) => ({ ...entry, node: historyNodes[index] })),
    edges: canvas.edges.map(({ selected: _selected, ...edge }) => edge),
  };

  await mediaSession.uploadPendingAssets(signal);
  const url = creating ? canvasesApiPath : `${canvasesApiPath}/${encodeURIComponent(canvas.id)}`;
  const method = creating ? 'POST' : 'PUT';
  try {
    const result = await requestJson<{ canvas: CanvasDocument; summary: CanvasSummary }>(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(storedCanvas),
    }, signal);
    mediaSession.markCommitted(mediaSession.getPendingAssets().map(([id]) => id));
    notifyCanvasChanges();
    return result;
  } catch (error) {
    mapApiError(error, !creating);
  }
}

export async function saveCanvas(canvas: CanvasDocument, mediaSession: CanvasMediaSession, signal = AbortSignal.timeout(15_000)): Promise<void> {
  await persistCanvas(canvas, mediaSession, signal);
}

export async function createCanvas(agentPrompt = ''): Promise<CanvasDocument> {
  const canvas = { ...createCanvasDocument(), agentPrompt };
  const result = await persistCanvas(canvas, new CanvasMediaSession(), AbortSignal.timeout(15_000), true);
  return result.canvas;
}

function copyMedia(media: WorkflowMediaAsset): WorkflowMediaAsset {
  return {
    ...media,
    ...(media.uploadStatus === 'uploading' ? { uploadStatus: 'failed', uploadError: '上传尚未完成，请重新上传。' } : {}),
  };
}

function copyNode(node: WorkflowNode): WorkflowNode {
  return {
    ...node,
    data: {
      ...node.data,
      media: node.data.media ? copyMedia(node.data.media) : undefined,
      motionCaptureInputMedia: node.data.motionCaptureInputMedia ? copyMedia(node.data.motionCaptureInputMedia) : undefined,
      attachments: node.data.attachments?.map(copyMedia),
      generatedImages: node.data.generatedImages?.map(copyMedia),
      referenceAssets: node.data.referenceAssets?.map((asset) => ({ ...asset, media: copyMedia(asset.media) })),
      storyboardFrames: node.data.storyboardFrames?.map((frame) => ({ ...frame, media: copyMedia(frame.media) })),
      ...(node.data.imageGenerationStatus === 'generating' ? {
        imageGenerationStatus: 'failed' as const,
        imageError: '已复制画布内容，请点击生成以创建新图像。',
      } : {}),
      videoTaskId: undefined,
      ...(node.data.motionCaptureStatus === 'processing' ? {
        motionCaptureStatus: 'failed' as const,
        motionCaptureError: '已复制画布，请重新处理视频。',
      } : {}),
      ...(node.data.videoGenerationStatus === 'generating' ? {
        videoGenerationStatus: 'failed' as const,
        videoError: '已复制画布内容，请点击生成以创建新视频。',
      } : {}),
    },
  };
}

export async function duplicateCanvas(id: string, signal = AbortSignal.timeout(15_000)): Promise<CanvasSummary> {
  requireAccountId();
  const [original, summaries] = await Promise.all([
    fetchCanvasDocument(id, signal),
    listCanvases(true, signal),
  ]);
  if (!original) throw new CanvasDeletedError();

  const baseTitle = `${original.title} 副本`;
  const usedTitles = new Set(summaries.map((canvas) => canvas.title));
  let title = baseTitle;
  for (let number = 2; usedTitles.has(title); number += 1) title = `${baseTitle} ${number}`;
  const now = Date.now();
  const copy: CanvasDocument = {
    ...original,
    id: crypto.randomUUID(),
    title,
    createdAt: now,
    updatedAt: now,
    nodes: original.nodes.map(copyNode),
    generationHistory: original.generationHistory?.map((entry) => ({ ...entry, node: copyNode(entry.node) })),
  };
  const result = await persistCanvas(copy, new CanvasMediaSession(), signal, true);
  return result.summary;
}

export async function deleteCanvas(id: string, signal = AbortSignal.timeout(15_000)): Promise<void> {
  requireAccountId();
  try {
    await requestVoid(`${canvasesApiPath}/${encodeURIComponent(id)}`, { method: 'DELETE' }, signal);
  } catch (error) {
    mapApiError(error);
  }
  notifyCanvasChanges();
}

function normalizeLoadedCanvas(canvas: CanvasDocument, mediaSession: CanvasMediaSession): Promise<CanvasDocument> {
  const transform = (media: WorkflowMediaAsset) => mediaSession.restoreMedia(media);
  const nodesById = new Map(canvas.nodes.map((node) => [node.id, node]));
  const motionTitles = new Map<string, string>();
  const normalizeMessage = (message: AgentMessage): AgentMessage => {
    const interrupted = message.executionSteps?.some((step) => step.status === 'running');
    let { text, resultSummary } = message;
    const normalizeWorkflow = (task: AgentWorkflowTask): AgentWorkflowTask => {
      if (task.kind === 'motion-capture') {
        const { plan } = task;
        const node = nodesById.get(task.motionNodeId);
        const source = node?.data.motionCaptureSourceIsDirect ? node.data.motionCaptureInputMedia
          : nodesById.get(node?.data.motionCaptureSourceNodeId ?? '')?.data.media;
        const fileName = source?.kind === 'video' ? source.name.trim() : '';
        if (fileName) {
          const display = (value: string) => replaceMotionCaptureSourceAlias(value, plan.sourceVideoName, fileName);
          const title = display(plan.title).slice(0, 100);
          if (node?.data.title === plan.title && title !== plan.title) motionTitles.set(node.id, title);
          text = display(text);
          if (resultSummary) resultSummary = { ...resultSummary, text: display(resultSummary.text) };
          task = { ...task, plan: { ...plan, title, summary: display(plan.summary) } };
        }
      }
      return task.status === 'generating' || (interrupted && task.status === 'ready')
        ? { ...task, status: 'failed', error: '上次流程已中断。已提交的视频任务会继续查询；未提交的步骤请在画布中手动处理。' }
        : task;
    };
    const workflow = message.workflow && normalizeWorkflow(message.workflow);
    const workflows = message.workflows?.map(normalizeWorkflow);
    return {
      ...message, text,
      ...(resultSummary ? { resultSummary } : {}),
      ...(workflow ? { workflow } : {}),
      ...(workflows ? { workflows } : {}),
      ...(interrupted ? {
        executionSteps: message.executionSteps?.map((step) => step.status === 'running' ? { ...step, status: 'failed' } : step),
      } : {}),
      ...(message.skillCallout?.status === 'running' ? {
        skillCallout: { ...message.skillCallout, status: 'failed', stage: undefined },
        text: text || '上次对话已中断，请重新发送需求。',
      } : {}),
    };
  };
  return Promise.all([
    mapNodeMedia(canvas.nodes, transform),
    mapNodeMedia((canvas.generationHistory ?? []).map((entry) => entry.node), transform),
  ]).then(([nodes, historyNodes]) => ({
    ...canvas,
    generationHistory: canvas.generationHistory?.map((entry, index) => ({ ...entry, node: historyNodes[index] })),
    messages: canvas.messages.map(normalizeMessage),
    agentSessions: canvas.agentSessions?.map((session) => ({ ...session, messages: session.messages.map(normalizeMessage) })),
    nodes: nodes.map((node) => ({ ...node, data: {
      ...node.data,
      ...(motionTitles.has(node.id) ? { title: motionTitles.get(node.id)! } : {}),
      ...(node.data.kind === 'draw' && node.data.title === '绘制' ? { title: '图层编辑' } : {}),
      ...(node.data.motionCaptureStatus === 'processing' ? {
        motionCaptureStatus: 'failed' as const,
        motionCaptureError: '上次处理已中断，请重新处理视频。',
      } : {}),
      ...(node.data.imageGenerationStatus === 'generating' ? {
        imageGenerationStatus: 'failed' as const,
        imageError: '上次图像生成已中断，请重新生成。',
      } : {}),
      ...(node.data.videoGenerationStatus === 'generating' && !node.data.videoTaskId ? {
        videoGenerationStatus: 'failed' as const,
        videoError: '上次视频提交已中断，尚未取得任务编号。请先在服务商后台核对任务。',
      } : {}),
    } })),
  }));
}

export async function loadCanvas(id: string, mediaSession: CanvasMediaSession): Promise<CanvasDocument | undefined> {
  requireAccountId();
  const canvas = await fetchCanvasDocument(id);
  return canvas ? normalizeLoadedCanvas(canvas, mediaSession) : undefined;
}

export async function listCanvases(_includeAllHistoryMedia = false, signal?: AbortSignal): Promise<CanvasSummary[]> {
  requireAccountId();
  try {
    const result = await requestJson<{ canvases?: CanvasSummary[] }>(canvasesApiPath, {}, signal);
    return Array.isArray(result.canvases) ? result.canvases : [];
  } catch (error) {
    mapApiError(error);
  }
}

export function describeStorageError(error: unknown): string {
  if (error instanceof CanvasApiError) return error.message;
  if (error instanceof DOMException && error.name === 'TimeoutError') return '保存画布超时，当前页面的改动仍然保留，请重试保存后再返回。';
  if (error instanceof DOMException && error.name === 'AbortError') return '保存画布已取消，当前页面的改动仍然保留，请重试保存后再返回。';
  if (error instanceof Error) return error.message;
  return '无法访问画布数据库，请检查网络连接后重试。';
}
