import { uuid } from '../api/uuid';
import type { NewPendingOp, OutboxStore, PendingOp } from './types';

export class InMemoryOutboxStore implements OutboxStore {
  private ops: PendingOp[] = [];

  async enqueue(op: NewPendingOp): Promise<PendingOp> {
    const pending: PendingOp = {
      ...op,
      opId: uuid(),
      state: 'queued',
      attempts: 0,
      createdAt: new Date().toISOString(),
    };
    this.ops.push(pending);
    return { ...pending };
  }

  async nextQueued(): Promise<PendingOp | null> {
    const next = this.ops.find((op) => op.state === 'queued' || op.state === 'syncing');
    return next ? { ...next } : null;
  }

  async markSyncing(opId: string): Promise<void> {
    this.update(opId, (op) => {
      op.state = 'syncing';
    });
  }

  async markSynced(opId: string): Promise<void> {
    this.update(opId, (op) => {
      op.state = 'synced';
    });
  }

  async markFailed(opId: string, error: string): Promise<void> {
    this.update(opId, (op) => {
      op.state = 'failed';
      op.lastError = error;
      op.attempts += 1;
    });
  }

  async all(): Promise<PendingOp[]> {
    return this.ops.map((op) => ({ ...op }));
  }

  private update(opId: string, mutate: (op: PendingOp) => void): void {
    const op = this.ops.find((o) => o.opId === opId);
    if (!op) {
      throw new Error(`Unknown outbox op: ${opId}`);
    }
    mutate(op);
  }
}
