export function createDepthWorker() {
  return new Worker(new URL('./depth.worker.ts', import.meta.url), { type: 'module' });
}
