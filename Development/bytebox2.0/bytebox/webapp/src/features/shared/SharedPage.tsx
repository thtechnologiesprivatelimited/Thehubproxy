import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Download, Eye, Link2, Link2Off, Save } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { ConfirmDialog, EmptyState, ErrorState, IconButton, Skeleton, toast } from "../../components/ui";
import { FileBadge } from "../../components/FileIcon";
import { formatBytes, formatDate } from "../../lib/format";
import type { ShareSummary } from "../../lib/types";

/**
 * Share links the user owns.
 *
 * The counts here are real: shares.view_count, save_count and download_count are
 * maintained server-side on every public open and every save. Nothing on this
 * page is estimated.
 */
export function SharedPage() {
  const queryClient = useQueryClient();
  const [revoking, setRevoking] = useState<ShareSummary | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const { data, isPending, error, refetch } = useQuery({ queryKey: ["shares"], queryFn: api.listShares });

  const revoke = useMutation({
    mutationFn: (token: string) => api.revokeShare(token),
    onSuccess: () => {
      toast.show("Link revoked");
      setRevoking(null);
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not revoke the link"),
  });

  const copy = async (share: ShareSummary) => {
    try {
      await navigator.clipboard.writeText(share.url);
      setCopied(share.token);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error("Could not copy the link");
    }
  };

  return (
    <div>
      <div className="border-b border-border px-4 py-3.5 sm:px-5">
        <h1 className="text-[17px] font-semibold">Shared links</h1>
        <p className="text-[13px] text-text-muted">Links you have created, and how they are performing</p>
      </div>

      {error ? (
        <ErrorState message="Could not load your shares." onRetry={() => void refetch()} />
      ) : isPending ? (
        <ul className="px-4 sm:px-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className="flex items-center gap-3 border-b border-border py-4">
              <Skeleton className="h-10 w-10 rounded-[9px]" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-1/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </li>
          ))}
        </ul>
      ) : !data?.length ? (
        <EmptyState
          icon={<Link2 size={36} />}
          title="You have not shared anything yet"
          body="Create a link from any file to share it with someone. You will see views and saves here."
        />
      ) : (
        <ul>
          {data.map((share) => (
            <li key={share.token} className="flex items-start gap-3 border-b border-border px-4 py-3.5 sm:px-5">
              <FileBadge kind={share.file_kind ?? "other"} size={40} />

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{share.file_name ?? "Shared folder"}</p>
                <p className="tnum mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-text-muted">
                  {share.file_size != null && <span>{formatBytes(share.file_size)}</span>}
                  <span className="flex items-center gap-1">
                    <Eye size={12} />
                    {share.view_count}
                  </span>
                  <span className="flex items-center gap-1">
                    <Save size={12} />
                    {share.save_count}
                  </span>
                  <span className="flex items-center gap-1">
                    <Download size={12} />
                    {share.download_count}
                    {share.max_downloads ? ` / ${share.max_downloads}` : ""}
                  </span>
                  <span className="capitalize">{share.permission}</span>
                  {share.expires_at && <span>Expires {formatDate(share.expires_at)}</span>}
                </p>
                <p className="mt-1 truncate font-mono text-[11px] text-text-faint">{share.url}</p>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <IconButton label="Copy link" onClick={() => void copy(share)}>
                  {copied === share.token ? <Check size={16} className="text-success" /> : <Copy size={16} />}
                </IconButton>
                <IconButton
                  label="Revoke link"
                  onClick={() => setRevoking(share)}
                  className="hover:bg-danger-soft hover:text-danger"
                >
                  <Link2Off size={16} />
                </IconButton>
              </div>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={!!revoking}
        title="Revoke this link"
        body={`Anyone holding this link will stop being able to open "${revoking?.file_name ?? "this item"}". This cannot be undone, but you can always create a new link.`}
        confirmLabel="Revoke"
        onConfirm={() => revoking && revoke.mutate(revoking.token)}
        onClose={() => setRevoking(null)}
        busy={revoke.isPending}
      />
    </div>
  );
}
