import type { CanvasDocument } from './types';
import { abortable } from './abortable';

type SaveDocument = (canvas: CanvasDocument, signal: AbortSignal) => Promise<void>;

/** Each caller waits for the edits already present when it requests a save. */
export class CanvasSaveQueue {
  private latest: CanvasDocument | undefined;
  private revision = 0;
  private savedRevision = 0;
  private running: Promise<void> | undefined;

  constructor(private save: SaveDocument, private timeoutMs = 15_000) {}

  update(canvas: CanvasDocument) {
    this.latest = canvas;
    this.revision += 1;
  }

  get hasChanges() { return this.savedRevision < this.revision; }

  async flush(): Promise<void> {
    const requiredRevision = this.revision;
    while (this.savedRevision < requiredRevision) {
      if (!this.running) {
        const snapshot = this.latest!;
        const snapshotRevision = this.revision;
        this.running = this.persist(snapshot, snapshotRevision).finally(() => { this.running = undefined; });
      }
      await this.running;
    }
  }

  private async persist(snapshot: CanvasDocument, snapshotRevision: number): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('保存画布超时，当前页面的改动仍然保留，请重试保存后再返回。')), this.timeoutMs);
    try {
      await abortable(this.save({ ...snapshot, updatedAt: Date.now() }, controller.signal), controller.signal);
      this.savedRevision = snapshotRevision;
    } finally {
      clearTimeout(timer);
    }
  }
}
