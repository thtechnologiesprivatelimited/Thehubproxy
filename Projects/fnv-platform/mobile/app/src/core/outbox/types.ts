export type MutatingMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type PendingOpState = 'queued' | 'syncing' | 'failed' | 'synced';

export interface PendingOp {
  opId: string;
  endpoint: string;
  method: MutatingMethod;
  payload: unknown;
  entityKind: string;
  state: PendingOpState;
  attempts: number;
  lastError?: string;
  createdAt: string;
}

export type NewPendingOp = Pick<PendingOp, 'endpoint' | 'method' | 'payload' | 'entityKind'>;

export interface OutboxStore {
  /** Adds an op with a fresh opId, state 'queued', attempts 0. */
  enqueue(op: NewPendingOp): Promise<PendingOp>;
  /**
   * Oldest op still needing a send (FIFO by createdAt). Includes ops stuck
   * in 'syncing' — a drain interrupted by a network error leaves them there
   * and they must be retried on the next drain.
   */
  nextQueued(): Promise<PendingOp | null>;
  markSyncing(opId: string): Promise<void>;
  markSynced(opId: string): Promise<void>;
  /** Records the error and increments attempts. */
  markFailed(opId: string, error: string): Promise<void>;
  all(): Promise<PendingOp[]>;
}
