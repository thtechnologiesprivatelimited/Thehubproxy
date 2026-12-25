import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Copy, HardDrive, Info, ShieldCheck, Trash2 } from "lucide-react";
import { api } from "../../lib/api";
import { Button, EmptyState, ErrorState, Skeleton } from "../../components/ui";
import { FileIcon } from "../../components/FileIcon";
import { Thumb } from "../../components/Thumb";
import { formatBytes, formatDate, kindColor } from "../../lib/format";
import { useSession } from "../../lib/session";
import type { FileItem } from "../../lib/types";
import { useFileActions } from "../files/useFileActions";
import { PreviewOverlay } from "../preview/PreviewOverlay";
import { kindPlural } from "./breakdown";
import { useStorageBreakdown } from "./useStorage";

/**
 * Storage.
 *
 * Used, quota and remaining come from GET /v1/me, which is authoritative:
 * used_bytes is maintained server-side on every commit and purge.
 *
 * The breakdown prefers GET /v1/me/storage (one GROUP BY, and the only source
 * that can see recycle-bin bytes) and falls back to totalling the full file
 * listing where that endpoint is not deployed yet.
 */
export function StoragePage() {
  const { user } = useSession();
  const [preview, setPreview] = useState<FileItem | null>(null);
  const [wantLargest, setWantLargest] = useState(false);
  const actions = useFileActions();

  const storage = useStorageBreakdown();
  const dupes = useQuery({ queryKey: ["files", "duplicates"], queryFn: api.duplicates });
  const { data: plans } = useQuery({ queryKey: ["plans"], queryFn: api.plans });

  // Largest files needs every row, because nothing on the API can sort by size.
  // When the breakdown already came from a client-side total the rows are
  // cached, so show it immediately; otherwise make it an explicit ask rather
  // than silently downloading the whole library behind a fast page.
  const haveRows = storage.source === "client";
  const largest = useQuery({
    queryKey: ["files", "all"],
    queryFn: () => api.allFiles(),
    enabled: haveRows || wantLargest,
    staleTime: 120_000,
  });

  const largestFiles = useMemo(
    () => [...(largest.data ?? [])].sort((a, b) => b.size_bytes - a.size_bytes).slice(0, 8),
    [largest.data],
  );

  const used = user?.used_bytes ?? 0;
  const quota = user?.quota_bytes ?? 0;
  const unlimited = quota < 0;
  const remaining = unlimited ? -1 : Math.max(0, quota - used);
  const pct = unlimited || quota === 0 ? 0 : Math.min(100, (used / quota) * 100);
  const plan = plans?.find((p) => p.id === user?.plan);

  return (
    <div className="mx-auto max-w-3xl px-4 py-5 sm:px-5">
      <h1 className="text-[17px] font-semibold">Storage</h1>
      <p className="text-[13px] text-text-muted">What you are using, and what is taking up the room</p>

      {/* ── Totals ─────────────────────────────────────────────────────── */}
      <section className="mt-4 rounded-[14px] border border-border bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="tnum text-[22px] font-semibold">
            {formatBytes(used)}
            <span className="ml-1.5 text-[15px] font-normal text-text-muted">
              of {unlimited ? "Unlimited" : formatBytes(quota)}
            </span>
          </p>
          {!unlimited && <p className="tnum text-[13px] text-text-muted">{formatBytes(remaining)} remaining</p>}
        </div>

        {/* One bar, segmented by type, so the totals and the breakdown are the
            same object rather than two competing charts. */}
        <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-surface-2">
          {storage.buckets.length && storage.totalBytes > 0
            ? storage.buckets.map((b) => {
                const share = unlimited
                  ? b.bytes / storage.totalBytes
                  : b.bytes / Math.max(quota, storage.totalBytes);
                return (
                  <div
                    key={b.kind}
                    title={`${kindPlural[b.kind]}: ${formatBytes(b.bytes)}`}
                    style={{ width: `${Math.max(share * 100, 0.4)}%`, background: kindColor[b.kind] }}
                    className="h-full first:rounded-l-full"
                  />
                );
              })
            : (
              <div
                className="h-full rounded-full"
                style={{
                  width: `${unlimited ? 3 : Math.max(pct, used > 0 ? 1.5 : 0)}%`,
                  background: pct > 90 ? "var(--color-danger)" : "var(--color-accent)",
                }}
              />
            )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-4 text-[13px]">
          <span className="flex items-center gap-1.5 text-text-muted">
            <HardDrive size={14} />
            Plan <span className="font-medium capitalize text-text">{plan?.name ?? user?.plan}</span>
          </span>
          {!storage.loading && (
            <span className="text-text-muted">
              Files <span className="tnum font-medium text-text">{storage.totalFiles.toLocaleString()}</span>
            </span>
          )}
          {storage.trashedBytes != null && storage.trashedBytes > 0 && (
            <Link to="/trash" className="flex items-center gap-1.5 text-text-muted hover:text-text">
              <Trash2 size={14} />
              In recycle bin <span className="tnum font-medium text-text">{formatBytes(storage.trashedBytes)}</span>
            </Link>
          )}
          {user?.backup_bytes != null && (
            <span className="flex items-center gap-1.5 text-text-muted">
              <ShieldCheck size={14} />
              Backup vault <span className="tnum font-medium text-text">{formatBytes(user.backup_bytes)}</span>
            </span>
          )}
          {plan && plan.max_file_bytes > 0 && (
            <span className="text-text-muted">
              Max file <span className="tnum font-medium text-text">{formatBytes(plan.max_file_bytes)}</span>
            </span>
          )}
        </div>
      </section>

      {/* ── By type ────────────────────────────────────────────────────── */}
      <section className="mt-4 rounded-[14px] border border-border bg-surface p-5">
        <h2 className="text-[15px] font-semibold">What is using your space</h2>

        {storage.loading ? (
          <div className="mt-4 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3">
                <Skeleton className="h-8 w-8 rounded-[9px]" />
                <Skeleton className="h-3.5 flex-1" />
                <Skeleton className="h-3.5 w-16" />
              </div>
            ))}
          </div>
        ) : storage.error ? (
          <ErrorState message="Could not work out your storage breakdown." />
        ) : !storage.buckets.length ? (
          <EmptyState title="Nothing stored yet" body="Upload a file and it will show up here, sorted by type." />
        ) : (
          <>
            <ul className="mt-4 space-y-1">
              {storage.buckets.map((b) => {
                const share = storage.totalBytes > 0 ? (b.bytes / storage.totalBytes) * 100 : 0;
                return (
                  <li key={b.kind}>
                    {/* Clicking a type opens exactly the files behind the number,
                        so the two views can never disagree. */}
                    <Link
                      to={`/type/${b.kind}`}
                      className="group flex items-center gap-3 rounded-[10px] px-2 py-2 transition-colors hover:bg-surface-2"
                    >
                      <span
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px]"
                        style={{ background: `color-mix(in srgb, ${kindColor[b.kind]} 12%, transparent)` }}
                      >
                        <FileIcon kind={b.kind} size={17} />
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1 truncate text-[14px] font-medium">
                            {kindPlural[b.kind]}
                            <ChevronRight
                              size={14}
                              className="shrink-0 text-text-faint transition-transform group-hover:translate-x-0.5"
                            />
                          </span>
                          <span className="tnum shrink-0 text-[14px] font-medium">{formatBytes(b.bytes)}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                            <div
                              className="h-full rounded-full"
                              style={{ width: `${Math.max(share, 0.6)}%`, background: kindColor[b.kind] }}
                            />
                          </div>
                          <span className="tnum w-28 shrink-0 text-right text-[12px] text-text-muted">
                            {b.count.toLocaleString()} {b.count === 1 ? "file" : "files"} ·{" "}
                            {share.toFixed(share < 1 ? 1 : 0)}%
                          </span>
                        </div>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>

            {storage.truncated && (
              <p className="mt-3 rounded-[10px] bg-warning-soft px-3 py-2 text-[12px] text-warning">
                You have more files than this page can total in one request, so these figures are a minimum. The
                headline usage above is still exact.
              </p>
            )}

            {/* used_bytes charges for trashed files too, so a gap between these
                totals and the headline is information rather than an error. */}
            {!storage.truncated && Math.abs(storage.totalBytes - used) > 1024 && (
              <p className="mt-3 text-[12px] leading-relaxed text-text-faint">
                These add up to {formatBytes(storage.totalBytes)}, against {formatBytes(used)} charged to your quota.
                {storage.trashedBytes != null
                  ? ` ${formatBytes(storage.trashedBytes)} of the difference is sitting in the recycle bin, which still counts until it is emptied.`
                  : " The difference is content in the recycle bin or the backup vault, which still counts until it is purged."}
              </p>
            )}
          </>
        )}
      </section>

      {/* ── Largest files ──────────────────────────────────────────────── */}
      <section className="mt-4 rounded-[14px] border border-border bg-surface p-5">
        <h2 className="text-[15px] font-semibold">Largest files</h2>
        <p className="text-[13px] text-text-muted">The quickest way to free up room</p>

        {!haveRows && !wantLargest ? (
          <div className="mt-3">
            <Button variant="secondary" onClick={() => setWantLargest(true)}>
              Show largest files
            </Button>
            <p className="mt-2 text-[12px] text-text-faint">
              Nothing on the API can sort by size, so this reads your full file list. One request, then it is cached.
            </p>
          </div>
        ) : largest.isPending ? (
          <div className="mt-3 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3">
                <Skeleton className="h-8 w-8 rounded-[9px]" />
                <Skeleton className="h-3.5 flex-1" />
                <Skeleton className="h-3.5 w-14" />
              </div>
            ))}
          </div>
        ) : largest.error ? (
          <ErrorState message="Could not load your files." onRetry={() => void largest.refetch()} />
        ) : !largestFiles.length ? (
          <p className="mt-2 text-sm text-text-muted">Nothing stored yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {largestFiles.map((file) => (
              <li key={file.id}>
                <button
                  onClick={() => setPreview(file)}
                  className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-surface-2"
                >
                  <Thumb file={file} size={34} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{file.name}</span>
                    <span className="tnum block text-[12px] text-text-muted">
                      {kindPlural[file.kind]} · added {formatDate(file.created_at)}
                    </span>
                  </span>
                  <span className="tnum shrink-0 text-[13px] font-medium">{formatBytes(file.size_bytes)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── Duplicates ─────────────────────────────────────────────────── */}
      <section className="mt-4 rounded-[14px] border border-border bg-surface p-5">
        <div className="flex items-center gap-2">
          <Copy size={16} className="text-warning" />
          <h2 className="text-[15px] font-semibold">Duplicates</h2>
        </div>

        {dupes.isPending ? (
          <Skeleton className="mt-3 h-4 w-2/3" />
        ) : !dupes.data?.groups.length ? (
          <p className="mt-2 text-sm text-text-muted">No duplicate files. Nothing to reclaim.</p>
        ) : (
          <>
            <p className="mt-2 text-sm text-text-muted">
              You have <span className="font-medium text-text">{dupes.data.groups.length}</span>{" "}
              {dupes.data.groups.length === 1 ? "set" : "sets"} of identical files. Removing the extra copies would free{" "}
              <span className="tnum font-medium text-text">{formatBytes(dupes.data.reclaimable_bytes)}</span>.
            </p>
            <p className="mt-2 text-[12px] leading-relaxed text-text-faint">
              ByteBox stores one physical copy of identical content, but every copy still counts against your quota,
              which is why deleting the extras gives space back. The API reports the totals but not which files are in
              each set, so they cannot be cleaned up from here yet.
            </p>
          </>
        )}
      </section>

      {storage.source === "client" && !storage.loading && (
        <section className="mt-4 flex gap-3 rounded-[14px] border border-border bg-surface-2 p-4">
          <Info size={16} className="mt-0.5 shrink-0 text-text-faint" />
          <p className="text-[12px] leading-relaxed text-text-muted">
            This breakdown was computed from your full file list, because{" "}
            <code className="rounded bg-surface px-1 py-0.5 font-mono">GET /v1/me/storage</code> is not available on
            this API yet. It is exact, but it costs one row per file to load, and it cannot see the recycle bin.
          </p>
        </section>
      )}

      {preview && (
        <PreviewOverlay
          file={preview}
          files={largestFiles}
          onNavigate={setPreview}
          onClose={() => setPreview(null)}
          menuFor={actions.menuFor}
        />
      )}
      {actions.dialogs}
    </div>
  );
}
