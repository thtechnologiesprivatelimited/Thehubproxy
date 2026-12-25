import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import type { FileKind } from "../../lib/types";
import { buildBreakdown, type KindBucket } from "./breakdown";

export interface StorageView {
  buckets: KindBucket[];
  totalBytes: number;
  totalFiles: number;
  trashedBytes: number | null;
  /** True when the numbers were computed client-side from a capped listing. */
  truncated: boolean;
  /** Where the figures came from, so the UI can be honest about it. */
  source: "server" | "client";
  loading: boolean;
  error: unknown;
}

const ORDER: FileKind[] = ["video", "image", "doc", "audio", "archive", "app", "other"];

/**
 * The storage breakdown, preferring the server.
 *
 * GET /v1/me/storage is one GROUP BY and knows about the recycle bin, which a
 * client-side total cannot see at all. It is newer than some deployments though,
 * so a 404 falls back to totalling the full file listing, which is exact for any
 * realistic account and merely expensive.
 */
export function useStorageBreakdown(): StorageView {
  const server = useQuery({
    queryKey: ["me", "storage"],
    queryFn: api.storage,
    // A missing endpoint is an expected outcome here, not a transient failure.
    retry: false,
    staleTime: 60_000,
  });

  const serverMissing = !!server.error;

  const client = useQuery({
    queryKey: ["files", "all"],
    queryFn: () => api.allFiles(),
    enabled: serverMissing,
    staleTime: 120_000,
  });

  return useMemo<StorageView>(() => {
    if (server.data) {
      const rank = (k: FileKind) => {
        const i = ORDER.indexOf(k);
        return i === -1 ? ORDER.length : i;
      };
      const buckets = server.data.by_kind
        .filter((b) => b.files > 0)
        .map<KindBucket>((b) => ({ kind: b.kind, bytes: b.bytes, count: b.files }))
        .sort((a, b) => rank(a.kind) - rank(b.kind));

      return {
        buckets,
        totalBytes: server.data.total_bytes,
        totalFiles: server.data.total_files,
        trashedBytes: server.data.trashed_bytes ?? null,
        truncated: false,
        source: "server",
        loading: false,
        error: null,
      };
    }

    if (client.data) {
      const b = buildBreakdown(client.data);
      return {
        buckets: b.buckets,
        totalBytes: b.totalBytes,
        totalFiles: b.totalCount,
        trashedBytes: null,
        truncated: b.truncated,
        source: "client",
        loading: false,
        error: null,
      };
    }

    return {
      buckets: [],
      totalBytes: 0,
      totalFiles: 0,
      trashedBytes: null,
      truncated: false,
      source: serverMissing ? "client" : "server",
      loading: server.isPending || (serverMissing && client.isPending),
      error: serverMissing ? client.error : null,
    };
  }, [server.data, server.isPending, client.data, client.isPending, client.error, serverMissing]);
}
