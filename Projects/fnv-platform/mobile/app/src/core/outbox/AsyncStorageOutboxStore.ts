import AsyncStorage from '@react-native-async-storage/async-storage';
import { uuid } from '../api/uuid';
import type { NewPendingOp, OutboxStore, PendingOp } from './types';

const DEFAULT_STORAGE_KEY = 'fnv.outbox.ops';

/**
 * Persists the whole outbox as one JSON array under a single key. Fine for
 * the skeleton; a SQLite-backed store replaces this in milestone B3.
 */
export class AsyncStorageOutboxStore implements OutboxStore {
  constructor(private readonly storageKey: string = DEFAULT_STORAGE_KEY) {}

  async enqueue(op: NewPendingOp): Promise<PendingOp> {
    const ops = await this.load();
    const pending: PendingOp = {
      ...op,
      opId: uuid(),
      state: 'queued',
      attempts: 0,
      createdAt: new Date().toISOString(),
    };
    ops.push(pending);
    await this.save(ops);
    return pending;
  }

  async nextQueued(): Promise<PendingOp | null> {
    const ops = await this.load();
    return ops.find((op) => op.state === 'queued' || op.state === 'syncing') ?? null;
  }

  async markSyncing(opId: string): Promise<void> {
    await this.update(opId, (op) => {
      op.state = 'syncing';
    });
  }

  async markSynced(opId: string): Promise<void> {
    await this.update(opId, (op) => {
      op.state = 'synced';
    });
  }

  async markFailed(opId: string, error: string): Promise<void> {
    await this.update(opId, (op) => {
      op.state = 'failed';
      op.lastError = error;
      op.attempts += 1;
    });
  }

  async all(): Promise<PendingOp[]> {
    return this.load();
  }

  private async load(): Promise<PendingOp[]> {
    const raw = await AsyncStorage.getItem(this.storageKey);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as PendingOp[]) : [];
    } catch {
      return [];
    }
  }

  private async save(ops: PendingOp[]): Promise<void> {
    await AsyncStorage.setItem(this.storageKey, JSON.stringify(ops));
  }

  private async update(opId: string, mutate: (op: PendingOp) => void): Promise<void> {
    const ops = await this.load();
    const op = ops.find((o) => o.opId === opId);
    if (!op) {
      throw new Error(`Unknown outbox op: ${opId}`);
    }
    mutate(op);
    await this.save(ops);
  }
}
