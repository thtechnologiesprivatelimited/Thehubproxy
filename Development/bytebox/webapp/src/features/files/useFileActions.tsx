import { useCallback, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, Download, FolderInput, Link2, Pencil, Star, StarOff, Trash2 } from "lucide-react";
import { api, ApiError, forgetResolved } from "../../lib/api";
import { useSession } from "../../lib/session";
import { Button, ConfirmDialog, Field, inputClass, Modal, toast, type MenuItem } from "../../components/ui";
import type { FileItem, Folder } from "../../lib/types";
import { FolderPicker } from "./FolderPicker";
import { ShareDialog } from "./ShareDialog";
import { downloadFile } from "./download";

type Target =
  | { type: "file"; file: FileItem }
  | { type: "folder"; folder: Folder }
  | { type: "files"; files: FileItem[] };

type DialogKind = "rename" | "move" | "delete" | "share" | null;

/**
 * Every mutation a file row can perform, plus the dialogs they need.
 *
 * All of them go through the same single-item endpoints the Android app uses.
 * Bulk actions are a loop over those, because the API has no batch mutation:
 * that is a deliberate mirror of the app rather than an oversight, and it means
 * a partial failure leaves the successful items done rather than rolling back.
 */
export function useFileActions() {
  const queryClient = useQueryClient();
  const { reload } = useSession();
  const [target, setTarget] = useState<Target | null>(null);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["files"] });
    void queryClient.invalidateQueries({ queryKey: ["folders"] });
    void queryClient.invalidateQueries({ queryKey: ["trash"] });
    void reload();
  }, [queryClient, reload]);

  const close = () => {
    setDialog(null);
    setTarget(null);
    setError(null);
    setBusy(false);
  };

  const open = (kind: DialogKind, t: Target) => {
    setTarget(t);
    setDialog(kind);
    setError(null);
    if (kind === "rename") setName(t.type === "file" ? t.file.name : t.type === "folder" ? t.folder.name : "");
    if (kind === "move") setMoveTo(null);
  };

  const star = async (file: FileItem) => {
    try {
      await api.star(file.id, !file.starred);
      toast.show(file.starred ? "Removed from starred" : "Added to starred");
      void queryClient.invalidateQueries({ queryKey: ["files"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update file");
    }
  };

  const copy = async (file: FileItem) => {
    try {
      await api.copy(file.id);
      toast.show("Copy created");
      refresh();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not copy");
    }
  };

  const runRename = async () => {
    if (!target) return;
    const trimmed = name.trim();
    if (!trimmed) return setError("Name cannot be empty");
    setBusy(true);
    setError(null);
    try {
      if (target.type === "file") await api.rename(target.file.id, trimmed);
      else if (target.type === "folder") await api.renameFolder(target.folder.id, trimmed);
      toast.show("Renamed");
      refresh();
      close();
    } catch (err) {
      // 409 file_exists is the common one and the message from the API already
      // explains it, so show it inline rather than as a toast that vanishes.
      setError(err instanceof ApiError ? err.message : "Could not rename");
      setBusy(false);
    }
  };

  const runMove = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      if (target.type === "file") await api.move(target.file.id, moveTo);
      else if (target.type === "folder") await api.moveFolder(target.folder.id, moveTo);
      else for (const f of target.files) await api.move(f.id, moveTo);
      toast.show("Moved");
      refresh();
      close();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not move");
      setBusy(false);
    }
  };

  const runDelete = async () => {
    if (!target) return;
    setBusy(true);
    try {
      if (target.type === "file") {
        await api.trashFile(target.file.id);
        forgetResolved(target.file.id);
      } else if (target.type === "folder") {
        await api.deleteFolder(target.folder.id);
      } else {
        for (const f of target.files) {
          await api.trashFile(f.id);
          forgetResolved(f.id);
        }
      }
      toast.show("Moved to recycle bin");
      refresh();
      close();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not delete");
      setBusy(false);
    }
  };

  const menuFor = useCallback((file: FileItem): MenuItem[] => {
    return [
      { label: "Download", icon: <Download size={15} />, onSelect: () => void downloadFile(file) },
      { label: "Share link", icon: <Link2 size={15} />, onSelect: () => open("share", { type: "file", file }) },
      {
        label: file.starred ? "Remove star" : "Star",
        icon: file.starred ? <StarOff size={15} /> : <Star size={15} />,
        onSelect: () => void star(file),
        separatorBefore: true,
      },
      { label: "Rename", icon: <Pencil size={15} />, onSelect: () => open("rename", { type: "file", file }) },
      { label: "Move to", icon: <FolderInput size={15} />, onSelect: () => open("move", { type: "file", file }) },
      { label: "Make a copy", icon: <Copy size={15} />, onSelect: () => void copy(file) },
      {
        label: "Delete",
        icon: <Trash2 size={15} />,
        onSelect: () => open("delete", { type: "file", file }),
        danger: true,
        separatorBefore: true,
      },
    ];
    // The helpers are stable for the lifetime of the hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const folderMenuFor = useCallback((folder: Folder): MenuItem[] => {
    return [
      { label: "Share link", icon: <Link2 size={15} />, onSelect: () => open("share", { type: "folder", folder }) },
      { label: "Rename", icon: <Pencil size={15} />, onSelect: () => open("rename", { type: "folder", folder }) },
      { label: "Move to", icon: <FolderInput size={15} />, onSelect: () => open("move", { type: "folder", folder }) },
      {
        label: "Delete",
        icon: <Trash2 size={15} />,
        onSelect: () => open("delete", { type: "folder", folder }),
        danger: true,
        separatorBefore: true,
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bulkMove = (files: FileItem[]) => open("move", { type: "files", files });
  const bulkDelete = (files: FileItem[]) => open("delete", { type: "files", files });

  const deleteBody = () => {
    if (!target) return "";
    if (target.type === "files") {
      return `${target.files.length} items will be moved to the recycle bin. You can restore them for 30 days.`;
    }
    if (target.type === "folder") {
      return `"${target.folder.name}" and everything inside it will be moved to the recycle bin.`;
    }
    return `"${target.file.name}" will be moved to the recycle bin. You can restore it for 30 days.`;
  };

  const dialogs: ReactNode = (
    <>
      <Modal
        open={dialog === "rename"}
        onClose={close}
        title="Rename"
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" onClick={runRename} loading={busy}>
              Rename
            </Button>
          </>
        }
      >
        <Field label="Name" error={error ?? undefined}>
          <input
            className={inputClass}
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && runRename()}
          />
        </Field>
      </Modal>

      <Modal
        open={dialog === "move"}
        onClose={close}
        title="Move to"
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" onClick={runMove} loading={busy}>
              Move here
            </Button>
          </>
        }
      >
        <FolderPicker onChange={setMoveTo} excludeId={target?.type === "folder" ? target.folder.id : undefined} />
        {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}
      </Modal>

      <ConfirmDialog
        open={dialog === "delete"}
        title="Move to recycle bin"
        body={deleteBody()}
        confirmLabel="Delete"
        onConfirm={runDelete}
        onClose={close}
        busy={busy}
      />

      {dialog === "share" && target && target.type !== "files" && (
        <ShareDialog
          fileId={target.type === "file" ? target.file.id : undefined}
          folderId={target.type === "folder" ? target.folder.id : undefined}
          name={target.type === "file" ? target.file.name : target.folder.name}
          onClose={close}
        />
      )}
    </>
  );

  return { menuFor, folderMenuFor, dialogs, star, copy, bulkMove, bulkDelete, download: downloadFile };
}
