/// <reference lib="webworker" />
import { Sha256 } from "../lib/sha256";

// Hashing a multi-gigabyte file takes seconds to minutes. Doing it on the main
// thread would freeze the page for the whole duration, so it happens here and
// reports progress as it goes.

export type HashRequest = { id: string; file: File };
export type HashResponse =
  | { id: string; type: "progress"; hashed: number; total: number }
  | { id: string; type: "done"; sha256: string }
  | { id: string; type: "error"; message: string };

const post = (msg: HashResponse) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);

self.onmessage = async (e: MessageEvent<HashRequest>) => {
  const { id, file } = e.data;
  try {
    const hasher = new Sha256();
    const total = file.size;
    let hashed = 0;
    let lastReport = 0;

    // Blob.stream() hands back chunks without us choosing a slice size, and
    // never materialises the whole file.
    const reader = file.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hasher.update(value);
      hashed += value.length;
      // Reporting every chunk would flood the message channel on a fast disk.
      if (hashed - lastReport > 4 * 1024 * 1024 || hashed === total) {
        lastReport = hashed;
        post({ id, type: "progress", hashed, total });
      }
    }
    post({ id, type: "done", sha256: hasher.hex() });
  } catch (err) {
    post({ id, type: "error", message: err instanceof Error ? err.message : "Could not read the file" });
  }
};
