"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Video,
  Loader2,
  Play,
  Star,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Clock,
} from "lucide-react";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";
import { formatNumber } from "@/lib/utils";

type CaptureVideo = {
  id: string;
  orderId: string;
  orderNumber: string | null;
  provider: string;
  providerPath: string;
  marketplace: string | null;
  capturedAt: string;
  sizeBytes: number | null;
  durationMs: number | null;
  isFlagged: boolean;
  deleteAfter: string | null;
  deletedAt: string | null;
  status: string;
};

type Summary = {
  stored: number;
  flagged: number;
  expiringSoon: number;
  deleted: number;
};

const FILTERS = [
  { value: "all", label: "All" },
  { value: "expiring", label: "Expiring soon" },
  { value: "kept", label: "Kept" },
  { value: "deleted", label: "Deleted" },
] as const;

const PROVIDER_LABEL: Record<string, string> = {
  google_drive: "Google Drive",
  onedrive: "OneDrive",
};

/**
 * How long is left before the retention pass removes this clip.
 * The seller needs to know *while they can still act*, not afterwards.
 */
function retention(video: CaptureVideo): {
  label: string;
  tone: "kept" | "gone" | "urgent" | "soon" | "fine" | "muted";
} {
  if (video.status === "deleted") return { label: "Deleted", tone: "gone" };
  if (video.isFlagged) return { label: "Kept — no expiry", tone: "kept" };
  if (video.status === "pending") return { label: "Uploading", tone: "muted" };
  if (video.status === "failed") return { label: "Upload failed", tone: "gone" };
  if (!video.deleteAfter) return { label: "—", tone: "muted" };

  const ms = new Date(video.deleteAfter).getTime() - Date.now();
  if (ms <= 0) return { label: "Due for deletion", tone: "urgent" };

  const days = Math.floor(ms / 86_400_000);
  if (days === 0) {
    const hours = Math.max(1, Math.floor(ms / 3_600_000));
    return { label: `${hours}h left`, tone: "urgent" };
  }
  return {
    label: `${days} day${days === 1 ? "" : "s"} left`,
    tone: days <= 2 ? "soon" : "fine",
  };
}

const TONE: Record<string, string> = {
  kept: "text-green-700 dark:text-green-500",
  gone: "text-muted-foreground line-through",
  urgent: "text-red-700 dark:text-red-500",
  soon: "text-amber-700 dark:text-amber-500",
  fine: "text-muted-foreground",
  muted: "text-muted-foreground",
};

function fileSize(bytes: number | null): string {
  if (!bytes) return "—";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function CapturePage() {
  const [videos, setVideos] = useState<CaptureVideo[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ page, pageSize: 20, filter }));
      const data = await apiCall<{
        videos: CaptureVideo[];
        totalPages: number;
      }>(`capture.list?${params}`);
      setVideos(data?.videos ?? []);
      setTotalPages(data?.totalPages ?? 1);
    } catch {
      showToast("Could not load packing videos", "error");
    } finally {
      setLoading(false);
    }
  }, [page, filter]);

  const loadSummary = useCallback(async () => {
    try {
      const data = await apiCall<Summary>("capture.summary");
      setSummary(data ?? null);
    } catch {
      // Counts are decoration; the table still works without them.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);
  useEffect(() => {
    setPage(1);
  }, [filter]);

  // Links are resolved when the seller asks to watch, never stored — a saved
  // provider link outlives its usefulness and leaks access.
  const play = async (video: CaptureVideo) => {
    setPlaying(video.id);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ captureId: video.id }));
      const data = await apiCall<{ url: string | null }>(
        `capture.playbackUrl?${params}`
      );
      if (data?.url) {
        window.open(data.url, "_blank", "noopener,noreferrer");
      } else {
        showToast("That video is no longer available in your storage", "error");
      }
    } catch {
      showToast("Could not open that video", "error");
    } finally {
      setPlaying("");
    }
  };

  const toggleKeep = async (video: CaptureVideo) => {
    try {
      await apiCall("capture.flag", {
        method: "POST",
        body: JSON.stringify({
          captureId: video.id,
          flagged: !video.isFlagged,
        }),
      });
      showToast(
        video.isFlagged
          ? "Back on the normal retention window"
          : "Kept — this video will not be deleted",
        "success"
      );
      await Promise.all([load(), loadSummary()]);
    } catch {
      showToast("Could not update that video", "error");
    }
  };

  const cards = [
    { label: "Stored", value: summary?.stored ?? 0 },
    { label: "Kept as evidence", value: summary?.flagged ?? 0 },
    { label: "Expiring in 2 days", value: summary?.expiringSoon ?? 0 },
    { label: "Deleted", value: summary?.deleted ?? 0 },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground">Packing videos</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Stored in your own cloud account. Videos are removed once the
          marketplace claim window closes, unless you keep them.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {cards.map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-border bg-card p-4"
          >
            <p className="text-xs text-muted-foreground">{card.label}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
              {formatNumber(card.value)}
            </p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            onClick={() => setFilter(f.value)}
            className={`h-8 rounded-lg px-3 text-xs font-medium transition-colors ${
              filter === f.value
                ? "bg-primary text-primary-foreground"
                : "border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : videos.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <Video className="h-5 w-5 text-muted-foreground" />
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">
                No packing videos yet
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Record one from an order to keep proof of what went into the
                parcel.
              </p>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border">
                  {["Order", "Channel", "Recorded", "Size", "Retention", ""].map(
                    (h) => (
                      <th
                        key={h}
                        className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground"
                      >
                        {h}
                      </th>
                    )
                  )}
                </tr>
              </thead>
              <tbody>
                {videos.map((video) => {
                  const state = retention(video);
                  const playable =
                    video.status === "stored" && !video.deletedAt;
                  return (
                    <tr
                      key={video.id}
                      className="border-b border-border last:border-0 transition-colors hover:bg-muted/50"
                    >
                      <td className="px-4 py-3">
                        <p className="font-mono text-xs font-medium text-foreground">
                          #{video.orderNumber ?? "—"}
                        </p>
                        <p className="mt-0.5 text-[10px] text-muted-foreground">
                          {PROVIDER_LABEL[video.provider] ?? video.provider}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-xs capitalize text-muted-foreground">
                        {video.marketplace ?? "—"}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums text-muted-foreground">
                        {new Date(video.capturedAt).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                        })}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums text-muted-foreground">
                        {fileSize(video.sizeBytes)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`flex items-center gap-1.5 text-xs font-medium ${TONE[state.tone]}`}
                        >
                          {state.tone === "kept" ? (
                            <Star className="h-3 w-3" />
                          ) : state.tone === "gone" ? (
                            <Trash2 className="h-3 w-3" />
                          ) : (
                            <Clock className="h-3 w-3" />
                          )}
                          {state.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-2">
                          {playable && (
                            <button
                              onClick={() => void play(video)}
                              disabled={playing === video.id}
                              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                            >
                              {playing === video.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Play className="h-3 w-3" />
                              )}
                              Watch
                            </button>
                          )}
                          {video.status !== "deleted" && (
                            <button
                              onClick={() => void toggleKeep(video)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                            >
                              <Star
                                className={`h-3 w-3 ${video.isFlagged ? "fill-current" : ""}`}
                              />
                              {video.isFlagged ? "Release" : "Keep"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border px-4 py-3">
            <p className="text-xs text-muted-foreground">
              Page {page} of {totalPages}
            </p>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="flex h-8 w-8 items-center justify-center rounded-md border border-border disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="flex h-8 w-8 items-center justify-center rounded-md border border-border disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
