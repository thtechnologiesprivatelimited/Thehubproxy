import type { ApiClient } from '../api/client';
import type { OutboxStore, PendingOp } from './types';

export interface DrainResult {
  synced: number;
  failed: number;
  /** True when a network error interrupted the drain (remaining ops untouched). */
  interrupted: boolean;
}

export class SyncEngine {
  constructor(
    private readonly store: OutboxStore,
    private readonly api: ApiClient,
  ) {}

  /**
   * Sends queued ops FIFO. Each op is sent with Idempotency-Key = opId so the
   * server can dedupe retries. 2xx marks the op synced; any other HTTP status
   * marks it failed (attempts incremented, error recorded) and moves on; a
   * network error stops the drain — the op stays retryable for the next run.
   */
  async drain(): Promise<DrainResult> {
    const result: DrainResult = { synced: 0, failed: 0, interrupted: false };

    // Guard against infinite loops if a store misbehaves.
    const seen = new Set<string>();

    for (;;) {
      const op = await this.store.nextQueued();
      if (!op || seen.has(op.opId)) break;
      seen.add(op.opId);

      await this.store.markSyncing(op.opId);
      let response;
      try {
        response = await this.sendOp(op);
      } catch {
        // Network failure: stop draining. The op remains in 'syncing' state,
        // which nextQueued() treats as retryable on the next drain.
        result.interrupted = true;
        break;
      }

      if (response.ok) {
        await this.store.markSynced(op.opId);
        result.synced += 1;
      } else {
        await this.store.markFailed(op.opId, response.error ?? `HTTP ${response.status}`);
        result.failed += 1;
      }
    }

    return result;
  }

  private sendOp(op: PendingOp) {
    return this.api.send(op.endpoint, {
      method: op.method,
      body: op.payload,
      idempotencyKey: op.opId,
    });
  }
}
