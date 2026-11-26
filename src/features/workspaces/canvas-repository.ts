import type { WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { historyMedia } from '../generation-history/history';
import { ADMIN_ACCOUNT_ID, getAuthenticatedAccount } from '../auth/auth-store';
import { createCanvasDocument, defaultCanvasTitle, type CanvasDocument, type CanvasPreviewMedia, type CanvasSummary } from './types';
import { abortable } from './abortable';

const databaseName = 'vc-agent-workspaces';
const assetPrefix = 'canvas-asset:';
export const canvasSavedEvent = 'vc-agent:canvas-saved';
let canvasRevision = 0;
let databasePromise: Promise<IDBDatabase> | undefined;
let legacyOwnershipPromise: Promise<void> | undefined;

export class WorkspaceAuthenticationError extends Error {
  constructor() { super('请先登录账号'); this.name = 'WorkspaceAuthenticationError'; }
}

export class CanvasOwnershipError extends Error {
  constructor() { super('这张画布不属于当前账号。'); this.name = 'CanvasOwnershipError'; }
}

function requireAccountId() {
  const accountId = getAuthenticatedAccount();
  if (!accountId) throw new WorkspaceAuthenticationError();
  return accountId;
}

export class CanvasDeletedError extends Error {
  constructor() { super('这张画布已被删除，请返回工作台。'); this.name = 'CanvasDeletedError'; }
}

export function getCanvasRevision() { return canvasRevision; }
export function subscribeToCanvasChanges(listener: () => void) {
  window.addEventListener(canvasSavedEvent, listener);
  return () => window.removeEventListener(canvasSavedEvent, listener);
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('当前浏览器无法保存画布，请允许网站存储数据后重试。'));
  if (!databasePromise) {
    databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 2);
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error('本地画布存储长时间未响应，请稍后重试。')), 15_000);
      request.onupgradeneeded = () => {
        if (settled) { request.transaction?.abort(); return; }
        const database = request.result;
        if (!database.objectStoreNames.contains('canvases')) database.createObjectStore('canvases', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('summaries')) database.createObjectStore('summaries', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('assets')) database.createObjectStore('assets');
        if (!database.objectStoreNames.contains('creationGenerations')) database.createObjectStore('creationGenerations', { keyPath: 'id' });
      };
      request.onsuccess = () => {
        const database = request.result;
        if (settled) { database.close(); return; }
        settled = true;
        clearTimeout(timer);
        database.onversionchange = () => { database.close(); databasePromise = undefined; };
        resolve(database);
      };
      request.onerror = () => fail(request.error);
      request.onblocked = () => fail(new Error('画布存储升级被其他页面占用，请关闭其他网站标签页后重试。'));
    }).catch((error: unknown) => { databasePromise = undefined; throw error; });
  }
  return databasePromise;
}

async function readRecord<T>(store: string, key: string): Promise<T | undefined> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readonly');
    const request = transaction.objectStore(store).get(key);
    transaction.oncomplete = () => resolve(request.result as T | undefined);
    transaction.onabort = () => reject(transaction.error ?? new Error('读取画布失败。'));
  });
}

/** Blob URLs expire on reload. Store their bytes once and restore fresh URLs on open. */
export class CanvasMediaSession {
  private assetIds = new Map<string, string>();
  private pendingAssets = new Map<string, Blob>();
  private conversions = new Map<string, Promise<string>>();
  private restoredUrls = new Map<string, string>();
  private restorations = new Map<string, Promise<string>>();

  /** Keep an imported file available to autosave and undo for the editor session. */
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
    if (!media.url.startsWith('blob:')) return media;
    const existing = this.assetIds.get(media.url);
    if (existing) return { ...media, url: existing };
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

  async restoreMedia(media: WorkflowMediaAsset): Promise<WorkflowMediaAsset> {
    if (media.uploadStatus === 'uploading') media = { ...media, uploadStatus: 'failed', uploadError: '上次上传已中断，请重新上传。' };
    if (!media.url.startsWith(assetPrefix)) return media;
    let restoration = this.restorations.get(media.url);
    if (!restoration) {
      restoration = (async () => {
        const blob = await readRecord<Blob>('assets', media.url);
        if (!blob) throw new Error(`素材「${media.name}」的本地文件缺失，画布未被覆盖。`);
        const url = URL.createObjectURL(blob);
        this.restoredUrls.set(media.url, url);
        this.assetIds.set(url, media.url);
        return url;
      })();
      this.restorations.set(media.url, restoration);
    }
    const url = await restoration;
    return { ...media, url };
  }

  getPendingAssets() { return [...this.pendingAssets.entries()]; }
  markCommitted(ids: string[]) { ids.forEach((id) => this.pendingAssets.delete(id)); }
  dispose() { this.restoredUrls.forEach((url) => URL.revokeObjectURL(url)); this.restoredUrls.clear(); }
}

async function mapNodeMedia(nodes: WorkflowNode[], transform: (media: WorkflowMediaAsset) => Promise<WorkflowMediaAsset>): Promise<WorkflowNode[]> {
  return Promise.all(nodes.map(async (node) => {
    const { selected: _selected, dragging: _dragging, resizing: _resizing, measured: _measured, ...storedNode } = node;
    const [media, storyboardFrames, generatedImages, referenceAssets] = await Promise.all([
      node.data.media ? transform(node.data.media) : undefined,
      node.data.storyboardFrames ? Promise.all(node.data.storyboardFrames.map(async (frame) => ({ ...frame, media: await transform(frame.media) }))) : undefined,
      node.data.generatedImages ? Promise.all(node.data.generatedImages.map(transform)) : undefined,
      node.data.referenceAssets ? Promise.all(node.data.referenceAssets.map(async (asset) => ({ ...asset, media: await transform(asset.media) }))) : undefined,
    ]);
    return { ...storedNode, data: { ...node.data, configOpen: false, media, storyboardFrames, generatedImages, referenceAssets } };
  }));
}

function summarizeCanvas(canvas: CanvasDocument, previous?: CanvasSummary): CanvasSummary {
  const previewMedia = latestPreviewMedia(canvas);
  return {
    id: canvas.id, ownerId: canvas.ownerId, title: canvas.title, createdAt: canvas.createdAt, updatedAt: canvas.updatedAt,
    sortOrder: previous?.sortOrder ?? previous?.updatedAt ?? canvas.createdAt,
    nodeCount: canvas.nodes.length, edgeCount: canvas.edges.length,
    ...(previewMedia ? { previewMedia } : {}),
    preview: {
      nodes: canvas.nodes.slice(0, 40).map((node) => ({
        id: node.id, x: node.position.x, y: node.position.y,
        width: node.width ?? node.measured?.width ?? 280,
        height: node.height ?? node.measured?.height ?? 160,
        title: node.data.title, kind: node.data.kind,
      })),
      edges: canvas.edges.slice(0, 80).map(({ source, target }) => ({ source, target })),
    },
  };
}

function latestPreviewMedia(canvas: CanvasDocument): CanvasPreviewMedia | undefined {
  const latestEntry = (canvas.generationHistory ?? [])
    .toSorted((first, second) => (second.createdAt ?? 0) - (first.createdAt ?? 0))
    .find((entry) => historyMedia(entry.node).length > 0);
  if (!latestEntry) return undefined;

  const media = historyMedia(latestEntry.node);
  const selected = latestEntry.node.data.media;
  const selectedKey = selected?.storageUrl || selected?.url;
  const result = media.find((asset) => (asset.storageUrl || asset.url) === selectedKey) ?? media[0];
  if (!result || (result.kind !== 'image' && result.kind !== 'video')) return undefined;

  return {
    kind: result.kind,
    name: result.name,
    mimeType: result.mimeType,
    url: result.url,
    ...(result.storageUrl !== undefined ? { storageUrl: result.storageUrl } : {}),
    ...(result.durationSeconds !== undefined ? { durationSeconds: result.durationSeconds } : {}),
  };
}

function notifyCanvasChanges() {
  canvasRevision += 1;
  window.dispatchEvent(new Event(canvasSavedEvent));
}

/** Claim records from the original single-account database for the fixed admin account. */
export async function claimLegacyCanvasesForAdmin(): Promise<void> {
  legacyOwnershipPromise ??= claimLegacyCanvases().catch((error: unknown) => {
    legacyOwnershipPromise = undefined;
    throw error;
  });
  return legacyOwnershipPromise;
}

async function claimLegacyCanvases(): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(['canvases', 'summaries'], 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('绑定现有画布失败，请重试。'));
    for (const storeName of ['canvases', 'summaries']) {
      const store = transaction.objectStore(storeName);
      const request = store.getAll();
      request.onsuccess = () => {
        for (const record of request.result as Array<{ ownerId?: string }>) {
          if (!record.ownerId) store.put({ ...record, ownerId: ADMIN_ACCOUNT_ID });
        }
      };
    }
  });
}

async function ensureLegacyOwnershipClaimed(accountId: string): Promise<void> {
  if (accountId === ADMIN_ACCOUNT_ID) await claimLegacyCanvasesForAdmin();
}

async function persistCanvas(canvas: CanvasDocument, mediaSession: CanvasMediaSession, signal: AbortSignal, creating = false): Promise<void> {
  const accountId = requireAccountId();
  if (canvas.ownerId && canvas.ownerId !== accountId) throw new CanvasOwnershipError();
  signal.throwIfAborted();
  const transform = (media: WorkflowMediaAsset) => mediaSession.storeMedia(media, signal);
  const [nodes, historyNodes] = await abortable(Promise.all([
    mapNodeMedia(canvas.nodes, transform),
    mapNodeMedia((canvas.generationHistory ?? []).map((entry) => entry.node), transform),
  ]), signal);
  const storedCanvas = { ...canvas, ownerId: accountId, title: canvas.title.trim() || defaultCanvasTitle, nodes,
    generationHistory: canvas.generationHistory?.map((entry, index) => ({ ...entry, node: historyNodes[index] })),
    edges: canvas.edges.map(({ selected: _selected, ...edge }) => edge) };
  const assets = mediaSession.getPendingAssets();
  const database = await abortable(openDatabase(), signal);
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(['canvases', 'summaries', 'assets'], 'readwrite');
    let failure: unknown;
    const abortTransaction = () => transaction.abort();
    const cleanup = () => signal.removeEventListener('abort', abortTransaction);
    transaction.oncomplete = () => { cleanup(); resolve(); };
    transaction.onabort = () => { cleanup(); reject(signal.aborted ? signal.reason : failure ?? transaction.error ?? new Error('画布保存失败，请重试。')); };
    signal.addEventListener('abort', abortTransaction, { once: true });
    try {
      const store = transaction.objectStore('canvases');
      const request = store.get(canvas.id);
      request.onsuccess = () => {
        const existing = request.result as CanvasDocument | undefined;
        // A stale editor must not recreate a canvas deleted in another tab.
        if (!creating && !existing) {
          failure = new CanvasDeletedError();
          transaction.abort();
          return;
        }
        if (existing?.ownerId && existing.ownerId !== accountId) {
          failure = new CanvasOwnershipError();
          transaction.abort();
          return;
        }
        const summaries = transaction.objectStore('summaries');
        const previousSummary = summaries.get(canvas.id);
        previousSummary.onsuccess = () => {
          try {
            if (creating) store.add(storedCanvas);
            else store.put(storedCanvas);
            summaries.put(summarizeCanvas(storedCanvas, previousSummary.result as CanvasSummary | undefined));
            assets.forEach(([id, blob]) => transaction.objectStore('assets').put(blob, id));
          } catch (error) {
            failure = error;
            transaction.abort();
          }
        };
      };
    } catch (error) {
      transaction.abort();
      reject(error);
    }
  });
  mediaSession.markCommitted(assets.map(([id]) => id));
  notifyCanvasChanges();
}

export async function saveCanvas(canvas: CanvasDocument, mediaSession: CanvasMediaSession, signal = AbortSignal.timeout(15_000)): Promise<void> {
  await persistCanvas(canvas, mediaSession, signal);
}

export async function createCanvas(agentPrompt = ''): Promise<CanvasDocument> {
  const canvas = { ...createCanvasDocument(), ownerId: requireAccountId(), agentPrompt };
  await persistCanvas(canvas, new CanvasMediaSession(), AbortSignal.timeout(15_000), true);
  return canvas;
}

export async function duplicateCanvas(id: string, signal = AbortSignal.timeout(15_000)): Promise<CanvasSummary> {
  const accountId = requireAccountId();
  await ensureLegacyOwnershipClaimed(accountId);
  const database = await abortable(openDatabase(), signal);
  signal.throwIfAborted();
  const summary = await new Promise<CanvasSummary>((resolve, reject) => {
    const transaction = database.transaction(['canvases', 'summaries'], 'readwrite');
    let duplicate: CanvasSummary;
    let failure: unknown;
    const abortTransaction = () => transaction.abort();
    const cleanup = () => signal.removeEventListener('abort', abortTransaction);
    transaction.oncomplete = () => { cleanup(); resolve(duplicate); };
    transaction.onabort = () => { cleanup(); reject(signal.aborted ? signal.reason : failure ?? transaction.error ?? new Error('复制画布失败，请重试。')); };
    signal.addEventListener('abort', abortTransaction, { once: true });
    const canvases = transaction.objectStore('canvases');
    const summaries = transaction.objectStore('summaries');
    const source = canvases.get(id);
    source.onsuccess = () => {
      if (!source.result) {
        failure = new Error('这张画布已被删除，请刷新工作台。');
        transaction.abort();
        return;
      }
      if ((source.result as CanvasDocument).ownerId !== accountId) {
        failure = new CanvasOwnershipError();
        transaction.abort();
        return;
      }
      const titles = summaries.getAll();
      titles.onsuccess = () => {
        try {
          const original = source.result as CanvasDocument;
          const baseTitle = `${original.title} 副本`;
          const usedTitles = new Set((titles.result as CanvasSummary[]).filter((canvas) => canvas.ownerId === accountId).map((canvas) => canvas.title));
          let title = baseTitle;
          for (let number = 2; usedTitles.has(title); number += 1) title = `${baseTitle} ${number}`;
          const now = Date.now();
          const copyMedia = (media: WorkflowMediaAsset): WorkflowMediaAsset => ({ ...media,
            ...(media.uploadStatus === 'uploading' ? { uploadStatus: 'failed', uploadError: '上传尚未完成，请重新上传。' } : {}),
          });
          // IndexedDB gives us a detached clone; immutable asset keys can be shared.
          const copy: CanvasDocument = { ...original, ownerId: accountId, id: crypto.randomUUID(), title, createdAt: now, updatedAt: now,
            nodes: original.nodes.map((node) => ({ ...node, data: { ...node.data,
              media: node.data.media ? copyMedia(node.data.media) : undefined,
              generatedImages: node.data.generatedImages?.map(copyMedia),
              referenceAssets: node.data.referenceAssets?.map((asset) => ({ ...asset, media: copyMedia(asset.media) })),
              storyboardFrames: node.data.storyboardFrames?.map((frame) => ({ ...frame, media: copyMedia(frame.media) })),
              ...(node.data.imageGenerationStatus === 'generating' ? {
                imageGenerationStatus: 'failed' as const, imageError: '已复制画布内容，请点击生成以创建新图像。',
              } : {}),
              videoTaskId: undefined,
              ...(node.data.motionCaptureStatus === 'processing' ? {
                motionCaptureStatus: 'failed' as const, motionCaptureError: '已复制画布，请重新处理视频。',
              } : {}),
              ...(node.data.videoGenerationStatus === 'generating' ? {
                videoGenerationStatus: 'failed' as const, videoError: '已复制画布内容，请点击生成以创建新视频。',
              } : {}),
            } })),
          };
          duplicate = summarizeCanvas(copy);
          canvases.add(copy);
          summaries.add(duplicate);
        } catch (error) { failure = error; transaction.abort(); }
      };
    };
  });
  notifyCanvasChanges();
  return summary;
}

export async function deleteCanvas(id: string, signal = AbortSignal.timeout(15_000)): Promise<void> {
  const accountId = requireAccountId();
  await ensureLegacyOwnershipClaimed(accountId);
  const database = await abortable(openDatabase(), signal);
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(['canvases', 'summaries'], 'readwrite');
    let failure: unknown;
    const abortTransaction = () => transaction.abort();
    const cleanup = () => signal.removeEventListener('abort', abortTransaction);
    transaction.oncomplete = () => { cleanup(); resolve(); };
    transaction.onabort = () => { cleanup(); reject(signal.aborted ? signal.reason : failure ?? transaction.error ?? new Error('删除画布失败，请重试。')); };
    signal.addEventListener('abort', abortTransaction, { once: true });
    const canvases = transaction.objectStore('canvases');
    const request = canvases.get(id);
    request.onsuccess = () => {
      if (request.result && (request.result as CanvasDocument).ownerId !== accountId) {
        failure = new CanvasOwnershipError();
        transaction.abort();
        return;
      }
      canvases.delete(id);
      transaction.objectStore('summaries').delete(id);
      // Retain stored media: another canvas or copy may still reference these assets.
    };
  });
  notifyCanvasChanges();
}

export async function loadCanvas(id: string, mediaSession: CanvasMediaSession): Promise<CanvasDocument | undefined> {
  const accountId = requireAccountId();
  await ensureLegacyOwnershipClaimed(accountId);
  const canvas = await readRecord<CanvasDocument>('canvases', id);
  if (!canvas || canvas.ownerId !== accountId) return undefined;
  const transform = (media: WorkflowMediaAsset) => mediaSession.restoreMedia(media);
  const [nodes, historyNodes] = await Promise.all([
    mapNodeMedia(canvas.nodes, transform),
    mapNodeMedia((canvas.generationHistory ?? []).map((entry) => entry.node), transform),
  ]);
  return { ...canvas, generationHistory: canvas.generationHistory?.map((entry, index) => ({ ...entry, node: historyNodes[index] })),
    messages: canvas.messages.map((message) => message.workflow?.status === 'generating'
    ? { ...message, workflow: { ...message.workflow, status: 'failed' as const, error: '上次流程已中断。已提交的视频任务会继续查询；未提交的步骤请在画布中手动处理。' } } : message),
    nodes: nodes.map((node) => ({ ...node, data: { ...node.data,
    ...(node.data.kind === 'draw' && node.data.title === '绘制' ? { title: '图层编辑' } : {}),
    ...(node.data.motionCaptureStatus === 'processing' ? {
      motionCaptureStatus: 'failed' as const, motionCaptureError: '上次处理已中断，请重新处理视频。',
    } : {}),
    ...(node.data.imageGenerationStatus === 'generating' ? {
      imageGenerationStatus: 'failed' as const, imageError: '上次图像生成已中断，请重新生成。',
    } : {}),
    ...(node.data.videoGenerationStatus === 'generating' && !node.data.videoTaskId ? {
      videoGenerationStatus: 'failed' as const, videoError: '上次视频提交已中断，尚未取得任务编号。请先在服务商后台核对任务。',
    } : {}),
  } })) };
}

export async function listCanvases(includeAllHistoryMedia = false): Promise<CanvasSummary[]> {
  const accountId = requireAccountId();
  await ensureLegacyOwnershipClaimed(accountId);
  const database = await openDatabase();
  const canvases = await new Promise<CanvasSummary[]>((resolve, reject) => {
    const transaction = database.transaction('summaries', 'readonly');
    const request = transaction.objectStore('summaries').getAll();
    transaction.oncomplete = () => resolve(request.result as CanvasSummary[]);
    transaction.onabort = () => reject(transaction.error ?? new Error('读取画布列表失败。'));
  });
  const ownedCanvases = canvases.filter((canvas) => canvas.ownerId === accountId);
  const sortedCanvases = ownedCanvases.sort((first, second) => (second.sortOrder ?? second.updatedAt) - (first.sortOrder ?? first.updatedAt));
  const previewCount = includeAllHistoryMedia ? sortedCanvases.length : Math.min(3, sortedCanvases.length);
  const canvasesWithHistoryMedia = await Promise.all(sortedCanvases.slice(0, previewCount).map(async (summary) => {
    if (summary.previewMedia) return summary;
    const canvas = await readRecord<CanvasDocument>('canvases', summary.id).catch(() => undefined);
    const previewMedia = canvas ? latestPreviewMedia(canvas) : undefined;
    return previewMedia ? { ...summary, previewMedia } : summary;
  }));

  return [...canvasesWithHistoryMedia, ...sortedCanvases.slice(previewCount)];
}

export function describeStorageError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'TimeoutError') return '保存画布超时，当前页面的改动仍然保留，请重试保存后再返回。';
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return '浏览器存储空间不足，画布尚未保存。请释放磁盘空间后重试。';
  return error instanceof Error ? error.message : '无法访问本地画布存储，请检查浏览器是否允许保存网站数据后重试。';
}
