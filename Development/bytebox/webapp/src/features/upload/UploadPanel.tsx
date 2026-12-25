import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, ChevronDown, ChevronUp, RotateCw, X, Zap } from "lucide-react";
import { FileBadge } from "../../components/FileIcon";
import { IconButton, Spinner } from "../../components/ui";
import { formatBytes, formatEta, formatRate, kindFromName } from "../../lib/format";
import { queueSummary, uploadQueue, type UploadItem } from "./queue";

export function UploadPanel() {
  const items = useSyncExternalStore(uploadQueue.subscribe, uploadQueue.getSnapshot);
  const [collapsed, setCollapsed] = useState(false);
  const summary = queueSummary(items);
  const busy = summary.active.length > 0;

  // Closing the tab mid-transfer loses the upload: the queue is in memory and
  // the PUT cannot resume. Warn rather than silently dropping it.
  useEffect(() => {
    if (!busy) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [busy]);

  if (!items.length) return null;

  const title = busy
    ? `Uploading ${summary.active.length} ${summary.active.length === 1 ? "file" : "files"}`
    : summary.failed.length
      ? `${summary.failed.length} failed`
      : `${summary.done.length} uploaded`;

  return (
    <div className="fixed bottom-0 right-0 z-40 w-full sm:bottom-5 sm:right-5 sm:w-[380px]">
      <div className="overflow-hidden rounded-t-[14px] border border-border bg-surface shadow-xl sm:rounded-[14px]">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold">{title}</p>
            {busy && (
              <p className="tnum truncate text-[12px] text-text-muted">
                {formatBytes(summary.sent)} of {formatBytes(summary.total)}
                {summary.rate > 0 && ` · ${formatRate(summary.rate)}`}
                {isFinite(summary.etaSeconds) && summary.etaSeconds > 1 && ` · ${formatEta(summary.etaSeconds)}`}
              </p>
            )}
          </div>
          <IconButton label={collapsed ? "Expand" : "Collapse"} onClick={() => setCollapsed((c) => !c)}>
            {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </IconButton>
          <IconButton label="Clear finished" onClick={() => uploadQueue.clearFinished()}>
            <X size={16} />
          </IconButton>
        </div>

        {busy && (
          <div className="h-0.5 bg-surface-2">
            <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${summary.pct}%` }} />
          </div>
        )}

        {!collapsed && (
          <ul className="max-h-[46vh] overflow-y-auto">
            {items.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Row({ item }: { item: UploadItem }) {
  const pct =
    item.status === "hashing"
      ? item.total > 0
        ? (item.hashed / item.total) * 100
        : 0
      : item.total > 0
        ? (item.sent / item.total) * 100
        : 0;

  const detail = () => {
    switch (item.status) {
      case "queued":
        return "Waiting";
      case "hashing":
        return `Checking ${Math.round(pct)}%`;
      case "uploading":
        return `${formatBytes(item.sent)} of ${formatBytes(item.total)}${item.rate ? ` · ${formatRate(item.rate)}` : ""}`;
      case "finishing":
        return "Finishing";
      case "done":
        return item.deduped ? "Already in ByteBox" : formatBytes(item.total);
      case "failed":
        return item.error ?? "Failed";
      case "cancelled":
        return "Cancelled";
    }
  };

  const inFlight = ["queued", "hashing", "uploading", "finishing"].includes(item.status);

  return (
    <li className="flex items-center gap-3 border-b border-border px-4 py-2.5 last:border-b-0">
      <FileBadge kind={kindFromName(item.name)} size={32} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium">{item.name}</p>
        <p
          className={`tnum truncate text-[12px] ${item.status === "failed" ? "text-danger" : "text-text-muted"}`}
        >
          {detail()}
        </p>
        {inFlight && (
          <div className="mt-1.5 h-1 overflow-hidden rounded bg-surface-2">
            <div
              className={`h-full transition-[width] duration-200 ${item.status === "hashing" ? "bg-text-faint" : "bg-accent"}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        )}
      </div>
      <div className="shrink-0">
        {item.status === "done" ? (
          item.deduped ? (
            <Zap size={16} className="text-warning" />
          ) : (
            <Check size={16} className="text-success" />
          )
        ) : item.status === "failed" ? (
          <IconButton label="Retry" onClick={() => uploadQueue.retry(item.id)}>
            <RotateCw size={15} />
          </IconButton>
        ) : item.status === "cancelled" ? (
          <IconButton label="Remove" onClick={() => uploadQueue.remove(item.id)}>
            <X size={15} />
          </IconButton>
        ) : (
          <div className="flex items-center gap-1">
            {item.status === "finishing" && <Spinner className="text-text-faint" />}
            <IconButton label="Cancel" onClick={() => uploadQueue.cancel(item.id)}>
              <X size={15} />
            </IconButton>
          </div>
        )}
      </div>
    </li>
  );
}
