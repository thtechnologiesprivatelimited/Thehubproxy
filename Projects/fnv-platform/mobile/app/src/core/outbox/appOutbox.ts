import { AsyncStorageOutboxStore } from './AsyncStorageOutboxStore';

/**
 * App-wide outbox instance: every feature enqueues offline mutations here so
 * a single SyncEngine drain flushes them all in FIFO order.
 */
export const appOutbox = new AsyncStorageOutboxStore();
