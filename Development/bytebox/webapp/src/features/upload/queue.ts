import { api, BASE, refreshSession } from "../../lib/api";
import { tokens } from "../../lib/tokens";
import type { FileItem } from "../../lib/types";
import type { HashRequest, HashResponse } from "../../workers/hash.worker";

// The upload queue.
//
// One item's life: hash the bytes locally, ask the server to presign, and then
// either learn the server already has this content (instant, zero transfer) or
// PUT straight to R2 and commit. That mirrors ApiClient.uploadResumable in the
// Flutter app, so both clients hit the same dedup path and the same quota rules.
//
// Known limitation, stated plainly because the UI must not pretend otherwise:
// the PUT is a single request. R2 multipart is not wired up on the API, so an
// interrupted upload restarts from zero. Retry re-sends the whole file (though
// the hash is kept, so a retry after a successful-but-uncommitted PUT is cheap).

export type UploadStatus =
  | "queued"
  | "hashing"
  | "uploading"
  | "finishing"
  | "done"
  | "failed"
  | "cancelled";

export interface UploadItem {
  id: string;
  file: File;
  name: string;
  folderId: string | null;
  status: UploadStatus;
  /** Bytes hashed so far, for the hashing phase. */
  hashed: number;
  /** Bytes sent so far, for the uploading phase. */
  sent: number;
  total: number;
  error?: string;
  /** Set when the server had the content already: no bytes moved. */
  deduped?: boolean;
  result?: FileItem;
  startedAt?: number;
  /** Bytes per second, smoothed, while uploading. */
  rate?: number;
}

type Listener = () => void;

const MAX_CONCURRENT = 3;
const HASH_WORKERS = 2;

/**
 * Ceiling for the proxied upload path.
 *
 * /v1/uploads/direct streams through the API box, and Cloudflare caps a proxied
 * request body at 100 MB in front of it. Anything larger has to go straight to
 * R2, which is why the presigned path exists at all.
 */
const DIRECT_UPLOAD_LIMIT = 100 * 1024 * 1024;

let nextId = 1;

/**
 * In development the presigned PUT is routed through the vite proxy. R2 has no
 * CORS policy (the Android app never needed one), so a browser PUT straight to
 * the bucket would be blocked by preflight. The proxy forwards with the Host
 * header rewritten to the real R2 host, which is what SigV4 signs, so the
 * signature survives. In production this is a no-op and the bucket needs a
 * proper CORS rule.
 */
function proxiedPutUrl(url: string): string {
  if (!import.meta.env.DEV) return url;
  try {
    const u = new URL(url);
    if (u.hostname.endsWith(".r2.cloudflarestorage.com")) return `/r2${u.pathname}${u.search}`;
  } catch {
    // Not an absolute URL; leave it alone.
  }
  return url;
}

class HashPool {
  private workers: Worker[] = [];
  private pending = new Map<string, { resolve: (sha: string) => void; reject: (e: Error) => void; onProgress: (n: number) => void }>();
  private rr = 0;

  private ensure() {
    if (this.workers.length) return;
    for (let i = 0; i < HASH_WORKERS; i++) {
      const w = new Worker(new URL("../../workers/hash.worker.ts", import.meta.url), { type: "module" });
      w.onmessage = (e: MessageEvent<HashResponse>) => {
        const msg = e.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        if (msg.type === "progress") entry.onProgress(msg.hashed);
        if (msg.type === "done") {
          this.pending.delete(msg.id);
          entry.resolve(msg.sha256);
        }
        if (msg.type === "error") {
          this.pending.delete(msg.id);
          entry.reject(new Error(msg.message));
        }
      };
      this.workers.push(w);
    }
  }

  hash(id: string, file: File, onProgress: (n: number) => void): Promise<string> {
    this.ensure();
    const worker = this.workers[this.rr++ % this.workers.length];
    return new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      worker.postMessage({ id, file } satisfies HashRequest);
    });
  }
}

class UploadQueue {
  private items: UploadItem[] = [];
  private listeners = new Set<Listener>();
  private controllers = new Map<string, () => void>();
  private hashes = new HashPool();
  private running = 0;
  /** Fired whenever a file lands, so views can refetch the folder they show. */
  private completionListeners = new Set<(item: UploadItem) => void>();

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  onComplete = (fn: (item: UploadItem) => void): (() => void) => {
    this.completionListeners.add(fn);
    return () => {
      this.completionListeners.delete(fn);
    };
  };

  getSnapshot = () => this.items;

  private emit() {
    // A new array identity is what tells useSyncExternalStore something changed.
    this.items = [...this.items];
    for (const fn of this.listeners) fn();
  }

  private patch(id: string, patch: Partial<UploadItem>) {
    const i = this.items.findIndex((it) => it.id === id);
    if (i === -1) return;
    this.items[i] = { ...this.items[i], ...patch };
    this.emit();
  }

  add(files: File[], folderId: string | null) {
    const added = files.map<UploadItem>((file) => ({
      id: `u${nextId++}`,
      file,
      // A folder drop gives paths like "holiday/day1/img.jpg". The API has no
      // nested-path upload, so keep the leaf name; recreating the tree would
      // mean creating folders the user did not ask for.
      name: file.name,
      folderId,
      status: "queued",
      hashed: 0,
      sent: 0,
      total: file.size,
    }));
    this.items = [...this.items, ...added];
    this.emit();
    this.pump();
  }

  cancel(id: string) {
    const abort = this.controllers.get(id);
    if (abort) abort();
    this.controllers.delete(id);
    this.patch(id, { status: "cancelled" });
    this.pump();
  }

  retry(id: string) {
    this.patch(id, { status: "queued", error: undefined, sent: 0, hashed: 0 });
    this.pump();
  }

  remove(id: string) {
    this.items = this.items.filter((it) => it.id !== id);
    this.emit();
  }

  clearFinished() {
    this.items = this.items.filter((it) => !["done", "cancelled", "failed"].includes(it.status));
    this.emit();
  }

  get active(): UploadItem[] {
    return this.items.filter((it) => ["queued", "hashing", "uploading", "finishing"].includes(it.status));
  }

  private pump() {
    while (this.running < MAX_CONCURRENT) {
      const next = this.items.find((it) => it.status === "queued");
      if (!next) return;
      this.running++;
      this.patch(next.id, { status: "hashing", startedAt: Date.now() });
      void this.run(next.id).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private current(id: string): UploadItem | undefined {
    return this.items.find((it) => it.id === id);
  }

  private async run(id: string) {
    const item = this.current(id);
    if (!item) return;

    try {
      const sha = await this.hashes.hash(id, item.file, (hashed) => this.patch(id, { hashed }));
      if (this.current(id)?.status === "cancelled") return;

      this.patch(id, { status: "uploading", hashed: item.total });

      const pre = await api.presign({
        sha256: sha,
        size_bytes: item.file.size,
        name: item.name,
        folder_id: item.folderId,
      });

      // The server already holds this content: a file row is created against the
      // existing blob and nothing is transferred.
      if (pre.exists && pre.file) {
        this.finish(id, pre.file, true);
        return;
      }

      if (pre.put_url && !pre.use_direct) {
        try {
          await this.putToStorage(id, proxiedPutUrl(pre.put_url), item.file);
        } catch (err) {
          // The most likely cause is the R2 bucket having no CORS policy, which
          // a browser reports as an indistinguishable network error. Rather than
          // fail the upload, stream through the API instead — that path is
          // same-origin and needs no bucket configuration. It only works below
          // Cloudflare's proxy limit, so a large file still has to surface the
          // original error.
          if (item.file.size > DIRECT_UPLOAD_LIMIT) throw err;
          const viaApi = await this.directUpload(id, item);
          this.finish(id, viaApi.file, viaApi.deduped);
          return;
        }
        if (this.current(id)?.status === "cancelled") return;
        this.patch(id, { status: "finishing" });
        const res = await api.commitUpload({
          sha256: sha,
          size_bytes: item.file.size,
          name: item.name,
          folder_id: item.folderId,
        });
        this.finish(id, res.file, res.deduped);
        return;
      }

      // No presigning available (local disk backend, or the dev proxy is off):
      // stream through the API instead. Cloudflare caps that body at 100 MB.
      const res = await this.directUpload(id, item);
      this.finish(id, res.file, res.deduped);
    } catch (err) {
      if (this.current(id)?.status === "cancelled") return;
      this.patch(id, {
        status: "failed",
        error: err instanceof Error ? err.message : "Upload failed",
      });
    }
  }

  private finish(id: string, file: FileItem, deduped: boolean) {
    this.patch(id, { status: "done", result: file, deduped, sent: file.size_bytes });
    const item = this.current(id);
    if (item) for (const fn of this.completionListeners) fn(item);
  }

  /** Single PUT straight to object storage, with progress and cancellation. */
  private putToStorage(id: string, url: string, file: File): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      this.controllers.set(id, () => xhr.abort());
      let lastAt = Date.now();
      let lastSent = 0;

      xhr.upload.onprogress = (e) => {
        const now = Date.now();
        const dt = (now - lastAt) / 1000;
        // Smooth the rate a little: raw per-event deltas swing wildly.
        const instant = dt > 0 ? (e.loaded - lastSent) / dt : 0;
        const prev = this.current(id)?.rate ?? instant;
        if (dt > 0.4) {
          lastAt = now;
          lastSent = e.loaded;
          this.patch(id, { sent: e.loaded, rate: prev * 0.6 + instant * 0.4 });
        } else {
          this.patch(id, { sent: e.loaded });
        }
      };
      xhr.onload = () => {
        this.controllers.delete(id);
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(`Storage rejected the upload (${xhr.status})`));
      };
      xhr.onerror = () => {
        this.controllers.delete(id);
        reject(new Error("Network error during upload"));
      };
      xhr.onabort = () => {
        this.controllers.delete(id);
        resolve();
      };

      xhr.open("PUT", url, true);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.send(file);
    });
  }

  private async directUpload(id: string, item: UploadItem): Promise<{ file: FileItem; deduped: boolean }> {
    if (tokens.accessNearlyExpired && tokens.restorable) await refreshSession();
    const params = new URLSearchParams({ name: item.name });
    if (item.folderId) params.set("folder", item.folderId);

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      this.controllers.set(id, () => xhr.abort());
      xhr.upload.onprogress = (e) => this.patch(id, { sent: e.loaded });
      xhr.onload = () => {
        this.controllers.delete(id);
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText));
          } catch {
            reject(new Error("Malformed response from the server"));
          }
          return;
        }
        try {
          const body = JSON.parse(xhr.responseText);
          reject(new Error(body?.error?.message ?? `Upload failed (${xhr.status})`));
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => {
        this.controllers.delete(id);
        reject(new Error("Network error during upload"));
      };
      xhr.onabort = () => {
        this.controllers.delete(id);
        resolve({ file: {} as FileItem, deduped: false });
      };

      const fd = new FormData();
      fd.append("file", item.file, item.name);
      xhr.open("POST", `${BASE}/v1/uploads/direct?${params.toString()}`, true);
      xhr.setRequestHeader("Authorization", `Bearer ${tokens.access ?? ""}`);
      xhr.send(fd);
    });
  }
}

export const uploadQueue = new UploadQueue();

/** Overall progress across everything still in flight, for the collapsed bar. */
export function queueSummary(items: UploadItem[]) {
  const active = items.filter((it) => ["queued", "hashing", "uploading", "finishing"].includes(it.status));
  const done = items.filter((it) => it.status === "done");
  const failed = items.filter((it) => it.status === "failed");
  const total = active.reduce((n, it) => n + it.total, 0);
  const sent = active.reduce((n, it) => n + Math.max(it.sent, it.status === "hashing" ? 0 : 0), 0);
  const rate = active.reduce((n, it) => n + (it.rate ?? 0), 0);
  const remaining = total - sent;
  return {
    active,
    done,
    failed,
    total,
    sent,
    rate,
    pct: total > 0 ? Math.round((sent / total) * 100) : 0,
    etaSeconds: rate > 0 ? remaining / rate : Infinity,
  };
}
