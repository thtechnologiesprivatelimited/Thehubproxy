import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Trash2, X } from "lucide-react";
import { api, ApiError, forgetResolved } from "../../lib/api";
import { Button, ConfirmDialog, EmptyState, ErrorState, IconButton, Skeleton, toast } from "../../components/ui";
import { FileBadge, FolderGlyph } from "../../components/FileIcon";
import { formatBytes, formatDate } from "../../lib/format";
import { useSession } from "../../lib/session";

export function TrashPage() {
  const queryClient = useQueryClient();
  const { reload } = useSession();
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const [emptying, setEmptying] = useState(false);

  const { data, isPending, error, refetch } = useQuery({ queryKey: ["trash"], queryFn: api.trash });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["trash"] });
    void queryClient.invalidateQueries({ queryKey: ["files"] });
    void reload();
  };

  const restoreFile = useMutation({
    mutationFn: (id: string) => api.restoreFile(id),
    onSuccess: () => {
      toast.show("Restored");
      refresh();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not restore"),
  });

  const restoreFolder = useMutation({
    mutationFn: (id: string) => api.restoreFolder(id),
    onSuccess: () => {
      toast.show("Folder restored");
      refresh();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not restore"),
  });

  const deleteForever = useMutation({
    mutationFn: (id: string) => api.deleteForever(id),
    onSuccess: (_r, id) => {
      forgetResolved(id);
      toast.show("Deleted forever");
      setPurge(null);
      refresh();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not delete"),
  });

  const emptyTrash = useMutation({
    mutationFn: () => api.emptyTrash(),
    onSuccess: (res) => {
      toast.show(`Recycle bin emptied${res?.purged ? ` (${res.purged} items)` : ""}`);
      setEmptying(false);
      refresh();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not empty the recycle bin"),
  });

  const isEmpty = !data?.files.length && !data?.folders.length;

  return (
    <div>
      <div className="flex items-center gap-2 border-b border-border px-4 py-3.5 sm:px-5">
        <div className="min-w-0 flex-1">
          <h1 className="text-[17px] font-semibold">Recycle bin</h1>
          <p className="text-[13px] text-text-muted">Items here are deleted automatically after 30 days</p>
        </div>
        {!isEmpty && (
          <Button variant="ghost" className="text-danger hover:bg-danger-soft" onClick={() => setEmptying(true)}>
            <Trash2 size={16} />
            Empty
          </Button>
        )}
      </div>

      {error ? (
        <ErrorState message="Could not load the recycle bin." onRetry={() => void refetch()} />
      ) : isPending ? (
        <ul className="px-4 sm:px-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className="flex items-center gap-3 border-b border-border py-3.5">
              <Skeleton className="h-9 w-9 rounded-[9px]" />
              <Skeleton className="h-3.5 flex-1" />
            </li>
          ))}
        </ul>
      ) : isEmpty ? (
        <EmptyState icon={<Trash2 size={36} />} title="Recycle bin is empty" body="Deleted files and folders land here." />
      ) : (
        <ul>
          {data.folders.map((folder) => (
            <li key={folder.id} className="flex items-center gap-3 border-b border-border px-4 py-3 sm:px-5">
              <span className="flex h-9 w-9 items-center justify-center rounded-[9px] bg-surface-2">
                <FolderGlyph size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{folder.name}</p>
                <p className="text-[12px] text-text-muted">Folder</p>
              </div>
              <IconButton label="Restore" onClick={() => restoreFolder.mutate(folder.id)}>
                <RotateCcw size={16} />
              </IconButton>
            </li>
          ))}

          {data.files.map((file) => (
            <li key={file.id} className="flex items-center gap-3 border-b border-border px-4 py-3 sm:px-5">
              <FileBadge kind={file.kind} size={36} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{file.name}</p>
                <p className="tnum text-[12px] text-text-muted">
                  {formatBytes(file.size_bytes)} · added {formatDate(file.created_at)}
                </p>
              </div>
              <IconButton label="Restore" onClick={() => restoreFile.mutate(file.id)}>
                <RotateCcw size={16} />
              </IconButton>
              <IconButton
                label="Delete forever"
                onClick={() => setPurge({ id: file.id, name: file.name })}
                className="hover:bg-danger-soft hover:text-danger"
              >
                <X size={16} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={!!purge}
        title="Delete forever"
        body={`"${purge?.name}" will be permanently deleted and the space it uses will be freed. This cannot be undone.`}
        confirmLabel="Delete forever"
        onConfirm={() => purge && deleteForever.mutate(purge.id)}
        onClose={() => setPurge(null)}
        busy={deleteForever.isPending}
      />

      <ConfirmDialog
        open={emptying}
        title="Empty recycle bin"
        body="Everything in the recycle bin will be permanently deleted and the space it uses will be freed. This cannot be undone."
        confirmLabel="Empty recycle bin"
        onConfirm={() => emptyTrash.mutate()}
        onClose={() => setEmptying(false)}
        busy={emptyTrash.isPending}
      />
    </div>
  );
}
