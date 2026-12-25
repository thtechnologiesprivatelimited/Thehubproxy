"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";

type SyncLog = {
  id: string;
  channel: string;
  productId: string | null;
  orderId: string | null;
  errorMessage: string | null;
  createdAt: string;
};

/**
 * Recent sync failures.
 *
 * A channel showing "connected" only means the credentials work. Individual
 * pushes fail on their own — a listing rejected for a missing attribute, a
 * price update refused — and until now nothing said so. The seller believed
 * every product was live on every channel because no screen ever disagreed.
 */
export function SyncFailures() {
  const [rows, setRows] = useState<SyncLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({ json: { page: 1, pageSize: 10, status: "failed" } })
      );
      const data = await apiCall(`sync.logs?${params}`);
      setRows(data?.json?.data ?? []);
    } catch {
      setRows([]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const retry = async (id: string) => {
    setRetryingId(id);
    try {
      await apiCall("sync.retry", {
        method: "POST",
        body: JSON.stringify({ syncLogId: id }),
      });
      showToast("Sent again", "success");
      load();
    } catch (e) {
      // Order syncs cannot be replayed; the API explains why rather than
      // pretending the retry worked.
      showToast(e instanceof Error ? e.message : "Retry failed", "error");
    }
    setRetryingId(null);
  };

  if (loading) {
    return (
      <div className="mt-8 flex h-24 items-center justify-center rounded-xl border border-border">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (rows.length === 0) return null;

  return (
    <div className="mt-8 rounded-xl border border-amber-200 bg-amber-50/50">
      <div className="flex items-center gap-2 border-b border-amber-200 px-4 py-3">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        <h2 className="text-sm font-semibold text-amber-900">
          {rows.length} sync {rows.length === 1 ? "failure" : "failures"}
        </h2>
        <span className="text-xs text-amber-700">
          These did not reach the channel
        </span>
      </div>
      <ul className="divide-y divide-amber-200">
        {rows.map((row) => (
          <li
            key={row.id}
            className="flex items-start justify-between gap-4 px-4 py-3"
          >
            <div className="min-w-0">
              <p className="text-xs font-semibold capitalize text-amber-900">
                {row.channel}
                <span className="ml-2 font-normal text-amber-700">
                  {new Date(row.createdAt).toLocaleString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </p>
              <p className="mt-1 break-words text-xs text-amber-800">
                {row.errorMessage || "No reason given by the channel"}
              </p>
            </div>
            {row.productId && (
              <button
                type="button"
                onClick={() => retry(row.id)}
                disabled={retryingId === row.id}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-amber-300 bg-white px-2 text-[10px] font-semibold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-50"
              >
                {retryingId === row.id ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                Retry
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
