/**
 * On-device queue for packing clips that have not finished uploading.
 *
 * The alternative — buffering failed uploads on our servers "temporarily" —
 * is how a feature with no storage cost acquires one. A clip that cannot reach
 * the seller's cloud right now waits here, in IndexedDB, and survives a reload
 * or a closed tab until the network comes back.
 */

const DB_NAME = "sellvio-capture";
const STORE = "pending";
const DB_VERSION = 1;

export type QueuedUpload = {
  captureId: string;
  orderId: string;
  blob: Blob;
  uploadUrl: string;
  method: string;
  headers: Record<string, string>;
  createdAt: number;
  attempts: number;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "captureId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    t.oncomplete = () => db.close();
  });
}

export async function enqueue(item: QueuedUpload): Promise<void> {
  await tx("readwrite", (s) => s.put(item));
}

export async function dequeue(captureId: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(captureId));
}

export async function pending(): Promise<QueuedUpload[]> {
  try {
    const all = await tx<QueuedUpload[]>("readonly", (s) => s.getAll());
    return all ?? [];
  } catch {
    return [];
  }
}

export async function recordAttempt(item: QueuedUpload): Promise<void> {
  await enqueue({ ...item, attempts: item.attempts + 1 });
}

/** Give up after this many tries, so a permanently broken clip is not retried forever. */
export const MAX_ATTEMPTS = 5;
