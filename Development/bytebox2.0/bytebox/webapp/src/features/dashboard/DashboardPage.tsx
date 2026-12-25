import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Clock, Copy, Eye, HardDrive, Link2, Star, UploadCloud } from "lucide-react";
import { api } from "../../lib/api";
import { EmptyState, Skeleton } from "../../components/ui";
import { Thumb } from "../../components/Thumb";
import { formatBytes, formatDate } from "../../lib/format";
import { useSession } from "../../lib/session";
import type { FileItem } from "../../lib/types";
import { UploadButton } from "../upload/UploadButton";
import { useFileActions } from "../files/useFileActions";
import { PreviewOverlay } from "../preview/PreviewOverlay";

export function DashboardPage() {
  const { user } = useSession();
  const actions = useFileActions();
  const [preview, setPreview] = useState<FileItem | null>(null);

  const recent = useQuery({ queryKey: ["files", "recent"], queryFn: () => api.recentFiles(12) });
  const starred = useQuery({ queryKey: ["files", "starred"], queryFn: api.starredFiles });
  const shares = useQuery({ queryKey: ["shares"], queryFn: api.listShares });
  const dupes = useQuery({ queryKey: ["files", "duplicates"], queryFn: api.duplicates });

  const used = user?.used_bytes ?? 0;
  const quota = user?.quota_bytes ?? 0;
  const unlimited = quota < 0;
  const pct = unlimited || quota === 0 ? 0 : Math.min(100, (used / quota) * 100);

  const totalViews = (shares.data ?? []).reduce((n, s) => n + s.view_count, 0);
  const totalSaves = (shares.data ?? []).reduce((n, s) => n + s.save_count, 0);

  const greeting = user?.display_name?.trim() || user?.username || "there";

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[19px] font-semibold">Hi {greeting}</h1>
          <p className="text-[13px] text-text-muted">Here is what is in your ByteBox</p>
        </div>
        <UploadButton folderId={null} />
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Link
          to="/storage"
          className="group rounded-[14px] border border-border bg-surface p-4 transition-colors hover:border-border-strong"
        >
          <div className="flex items-center gap-2 text-text-muted">
            <HardDrive size={15} />
            <span className="text-[13px] font-medium">Storage</span>
            <ArrowRight size={14} className="ml-auto text-text-faint transition-transform group-hover:translate-x-0.5" />
          </div>
          <p className="tnum mt-2 text-[19px] font-semibold">{formatBytes(used)}</p>
          <p className="tnum text-[12px] text-text-muted">
            of {unlimited ? "Unlimited" : formatBytes(quota)}
            {!unlimited && ` · ${formatBytes(Math.max(0, quota - used))} left`}
          </p>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div
              className="h-full rounded-full"
              style={{
                width: `${unlimited ? 3 : Math.max(pct, used > 0 ? 1.5 : 0)}%`,
                background: pct > 90 ? "var(--color-danger)" : "var(--color-accent)",
              }}
            />
          </div>
        </Link>

        <Link
          to="/shared"
          className="group rounded-[14px] border border-border bg-surface p-4 transition-colors hover:border-border-strong"
        >
          <div className="flex items-center gap-2 text-text-muted">
            <Link2 size={15} />
            <span className="text-[13px] font-medium">Shared links</span>
            <ArrowRight size={14} className="ml-auto text-text-faint transition-transform group-hover:translate-x-0.5" />
          </div>
          {shares.isPending ? (
            <Skeleton className="mt-3 h-6 w-1/2" />
          ) : (
            <>
              <p className="tnum mt-2 text-[19px] font-semibold">{shares.data?.length ?? 0}</p>
              <p className="tnum flex items-center gap-3 text-[12px] text-text-muted">
                <span className="flex items-center gap-1">
                  <Eye size={12} />
                  {totalViews} views
                </span>
                <span>{totalSaves} saves</span>
              </p>
            </>
          )}
        </Link>

        <Link
          to="/storage"
          className="group rounded-[14px] border border-border bg-surface p-4 transition-colors hover:border-border-strong"
        >
          <div className="flex items-center gap-2 text-text-muted">
            <Copy size={15} />
            <span className="text-[13px] font-medium">Reclaimable</span>
            <ArrowRight size={14} className="ml-auto text-text-faint transition-transform group-hover:translate-x-0.5" />
          </div>
          {dupes.isPending ? (
            <Skeleton className="mt-3 h-6 w-1/2" />
          ) : (
            <>
              <p className="tnum mt-2 text-[19px] font-semibold">{formatBytes(dupes.data?.reclaimable_bytes ?? 0)}</p>
              <p className="text-[12px] text-text-muted">
                {dupes.data?.groups.length
                  ? `${dupes.data.groups.length} duplicate ${dupes.data.groups.length === 1 ? "set" : "sets"}`
                  : "No duplicates"}
              </p>
            </>
          )}
        </Link>
      </div>

      <Section title="Recent" icon={<Clock size={15} />} to="/recent">
        {recent.isPending ? (
          <StripSkeleton />
        ) : !recent.data?.length ? (
          <EmptyState
            icon={<UploadCloud size={32} />}
            title="No files yet"
            body="Drag a file anywhere on this page to upload it."
            action={<UploadButton folderId={null} />}
          />
        ) : (
          <Strip files={recent.data} onPreview={setPreview} />
        )}
      </Section>

      {!!starred.data?.length && (
        <Section title="Starred" icon={<Star size={15} />} to="/starred">
          <Strip files={starred.data} onPreview={setPreview} />
        </Section>
      )}

      {preview && (
        <PreviewOverlay
          file={preview}
          files={recent.data ?? []}
          onNavigate={setPreview}
          onClose={() => setPreview(null)}
          menuFor={actions.menuFor}
        />
      )}
      {actions.dialogs}
    </div>
  );
}

function Section({
  title,
  icon,
  to,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  to: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-6">
      <div className="mb-2.5 flex items-center gap-2">
        <span className="text-text-faint">{icon}</span>
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <Link to={to} className="ml-auto text-[13px] font-medium text-accent hover:underline">
          See all
        </Link>
      </div>
      {children}
    </section>
  );
}

function Strip({ files, onPreview }: { files: FileItem[]; onPreview: (f: FileItem) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
      {files.slice(0, 12).map((file) => (
        <button
          key={file.id}
          onClick={() => onPreview(file)}
          className="overflow-hidden rounded-[12px] border border-border bg-surface text-left transition-colors hover:border-border-strong"
        >
          <div className="aspect-[4/3] w-full">
            <Thumb file={file} size={160} rounded="rounded-none" />
          </div>
          <div className="px-2.5 py-2">
            <p className="truncate text-[13px] font-medium">{file.name}</p>
            <p className="tnum truncate text-[11px] text-text-muted">
              {formatBytes(file.size_bytes)} · {formatDate(file.created_at)}
            </p>
          </div>
        </button>
      ))}
    </div>
  );
}

function StripSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="overflow-hidden rounded-[12px] border border-border">
          <Skeleton className="aspect-[4/3] w-full rounded-none" />
          <div className="p-2.5">
            <Skeleton className="h-3 w-3/4" />
          </div>
        </div>
      ))}
    </div>
  );
}
