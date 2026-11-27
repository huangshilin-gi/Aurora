import type { WorkflowNode } from '@/lib/workflow-types';

const databaseName = 'vc-agent-workspaces';
const storeName = 'creationGenerations';
export const creationChangedEvent = 'vc-agent:creation-changed';

export type CreationGenerationStatus = 'generating' | 'succeeded' | 'failed';
export type CreationGenerationRecord = {
  id: string;
  kind: 'image' | 'video';
  status: CreationGenerationStatus;
  createdAt: number;
  updatedAt: number;
  node: WorkflowNode;
};

let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('当前浏览器无法保存创作记录，请允许网站存储数据后重试。'));
  if (!databasePromise) {
    databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('canvases')) database.createObjectStore('canvases', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('summaries')) database.createObjectStore('summaries', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('assets')) database.createObjectStore('assets');
        if (!database.objectStoreNames.contains(storeName)) database.createObjectStore(storeName, { keyPath: 'id' });
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => { database.close(); databasePromise = undefined; };
        resolve(database);
      };
      request.onerror = () => reject(request.error ?? new Error('无法打开创作记录。'));
      request.onblocked = () => reject(new Error('创作记录存储正被其他页面占用，请关闭旧的 Aurora 页面后重试。'));
    }).catch((error: unknown) => { databasePromise = undefined; throw error; });
  }
  return databasePromise;
}

function notifyCreationChange() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(creationChangedEvent));
}

export function subscribeToCreationChanges(listener: () => void) {
  window.addEventListener(creationChangedEvent, listener);
  return () => window.removeEventListener(creationChangedEvent, listener);
}

export function getCreationGenerationStatus(node: WorkflowNode): CreationGenerationStatus {
  if (node.data.imageGenerationStatus === 'generating' || node.data.videoGenerationStatus === 'generating') return 'generating';
  if (node.data.imageGenerationStatus === 'failed' || node.data.videoGenerationStatus === 'failed') return 'failed';
  return 'succeeded';
}

export function snapshotCreationNode(node: WorkflowNode): WorkflowNode {
  const { selected: _selected, dragging: _dragging, resizing: _resizing, measured: _measured, ...saved } = structuredClone(node);
  return { ...saved, data: { ...saved.data, configOpen: false } };
}

export async function listCreationGenerations(): Promise<CreationGenerationRecord[]> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readonly');
    const request = transaction.objectStore(storeName).getAll();
    transaction.oncomplete = () => resolve((request.result as CreationGenerationRecord[])
      .sort((first, second) => second.createdAt - first.createdAt));
    transaction.onabort = () => reject(transaction.error ?? new Error('读取创作记录失败。'));
  });
}

export async function createCreationGeneration(node: WorkflowNode): Promise<string> {
  const database = await openDatabase();
  const id = crypto.randomUUID();
  const now = Date.now();
  const savedNode = snapshotCreationNode({ ...node, data: { ...node.data, creationRecordId: id } });
  const record: CreationGenerationRecord = {
    id,
    kind: node.data.kind === 'image' ? 'image' : 'video',
    status: getCreationGenerationStatus(savedNode),
    createdAt: now,
    updatedAt: now,
    node: savedNode,
  };
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('保存创作记录失败。'));
    transaction.objectStore(storeName).add(record);
  });
  notifyCreationChange();
  return id;
}

export async function updateCreationGeneration(node: WorkflowNode): Promise<void> {
  const id = node.data.creationRecordId;
  if (!id) return;
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('更新创作记录失败。'));
    const request = store.get(id);
    request.onsuccess = () => {
      const previous = request.result as CreationGenerationRecord | undefined;
      if (!previous) return;
      store.put({ ...previous, kind: node.data.kind === 'image' ? 'image' : 'video',
        status: getCreationGenerationStatus(node), updatedAt: Date.now(), node: snapshotCreationNode(node) });
    };
  });
  notifyCreationChange();
}

export async function deleteCreationGeneration(id: string): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('删除创作记录失败。'));
    transaction.objectStore(storeName).delete(id);
  });
  notifyCreationChange();
}

