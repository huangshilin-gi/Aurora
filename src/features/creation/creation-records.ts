import type { WorkflowNode } from '@/lib/workflow-types';

const databaseName = 'vc-agent-workspaces';
const storeName = 'creationGenerations';
const legacyImportKey = 'aurora:legacy-creations-imported';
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

async function requestApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, cache: 'no-store' });
  const result = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) {
    const message = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
      ? result.error
      : '创作记录请求失败，请稍后重试。';
    throw new Error(message);
  }
  return result as T;
}

function hasCompletedLegacyImport() {
  try {
    return window.localStorage.getItem(legacyImportKey) === 'true';
  } catch {
    return false;
  }
}

function markLegacyImportComplete() {
  try { window.localStorage.setItem(legacyImportKey, 'true'); } catch {}
}

function openLegacyDatabase(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(undefined);

  return new Promise((resolve, reject) => {
    let createdForThisRead = false;
    const request = indexedDB.open(databaseName);
    request.onupgradeneeded = () => {
      createdForThisRead = true;
      request.transaction?.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      if (createdForThisRead) resolve(undefined);
      else reject(request.error ?? new Error('无法读取浏览器中的旧创作记录。'));
    };
    request.onblocked = () => reject(new Error('旧创作记录正被其他页面占用，请关闭旧的 Aurora 页面后重试。'));
  });
}

async function readLegacyCreationRecords(): Promise<CreationGenerationRecord[]> {
  const database = await openLegacyDatabase();
  if (!database) return [];
  if (!database.objectStoreNames.contains(storeName)) {
    database.close();
    return [];
  }

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readonly');
    const request = transaction.objectStore(storeName).getAll();
    transaction.oncomplete = () => {
      database.close();
      resolve((request.result as CreationGenerationRecord[]).sort((first, second) => second.createdAt - first.createdAt));
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error ?? new Error('读取旧创作记录失败。'));
    };
  });
}

async function clearLegacyCreationRecords() {
  const database = await openLegacyDatabase();
  if (!database) return;
  if (!database.objectStoreNames.contains(storeName)) {
    database.close();
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    transaction.objectStore(storeName).clear();
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error ?? new Error('清理已迁移的旧创作记录失败。'));
    };
  });
}

async function importLegacyCreationRecords() {
  if (hasCompletedLegacyImport()) return;

  const records = await readLegacyCreationRecords();
  if (!records.length) {
    markLegacyImportComplete();
    return;
  }

  for (let start = 0; start < records.length; start += 50) {
    await requestApi('/api/creations/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: records.slice(start, start + 50) }),
    });
  }

  markLegacyImportComplete();
  await clearLegacyCreationRecords().catch(() => {});
}

export async function listCreationGenerations(): Promise<CreationGenerationRecord[]> {
  await importLegacyCreationRecords();
  const result = await requestApi<{ records: CreationGenerationRecord[] }>('/api/creations');
  return result.records;
}

export async function createCreationGeneration(node: WorkflowNode): Promise<string> {
  const result = await requestApi<{ record: CreationGenerationRecord }>('/api/creations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ node: snapshotCreationNode(node) }),
  });
  notifyCreationChange();
  return result.record.id;
}

export async function updateCreationGeneration(node: WorkflowNode): Promise<void> {
  const id = node.data.creationRecordId;
  if (!id) return;

  await requestApi(`/api/creations/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ node: snapshotCreationNode(node) }),
  });
  notifyCreationChange();
}

export async function deleteCreationGeneration(id: string): Promise<void> {
  await requestApi(`/api/creations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  notifyCreationChange();
}
