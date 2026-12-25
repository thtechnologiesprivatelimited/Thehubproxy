import { ALL_FILES_LIMIT } from "../../lib/limits";
import type { FileItem, FileKind } from "../../lib/types";

export interface KindBucket {
  kind: FileKind;
  bytes: number;
  count: number;
}

export interface Breakdown {
  buckets: KindBucket[];
  /** Sum of the buckets. Compare against users.used_bytes, not a substitute for it. */
  totalBytes: number;
  totalCount: number;
  largest: FileItem[];
  /** True when the listing hit the request limit, so these figures are a floor. */
  truncated: boolean;
}

const ORDER: FileKind[] = ["video", "image", "doc", "audio", "archive", "app", "other"];

/**
 * Aggregates a complete file listing into per-type totals.
 *
 * `kind` is stamped by the server at upload time (detectKind in
 * uploads_handlers.go), so these buckets are the same classification the app
 * and the API use. Nothing is inferred from the filename here.
 */
export function buildBreakdown(files: FileItem[]): Breakdown {
  const byKind = new Map<FileKind, KindBucket>();
  let totalBytes = 0;

  for (const f of files) {
    const bucket = byKind.get(f.kind) ?? { kind: f.kind, bytes: 0, count: 0 };
    bucket.bytes += f.size_bytes;
    bucket.count += 1;
    byKind.set(f.kind, bucket);
    totalBytes += f.size_bytes;
  }

  const buckets = ORDER.map((k) => byKind.get(k)).filter((b): b is KindBucket => !!b && b.count > 0);

  const largest = [...files].sort((a, b) => b.size_bytes - a.size_bytes).slice(0, 8);

  return {
    buckets,
    totalBytes,
    totalCount: files.length,
    largest,
    truncated: files.length >= ALL_FILES_LIMIT,
  };
}

export const kindPlural: Record<FileKind, string> = {
  video: "Videos",
  image: "Images",
  doc: "Documents",
  audio: "Audio",
  archive: "Archives",
  app: "Apps and installers",
  other: "Other",
};
