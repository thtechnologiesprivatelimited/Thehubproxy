import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FolderPlus, Home, LayoutGrid, List, SlidersHorizontal, UploadCloud } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { Button, EmptyState, ErrorState, Field, IconButton, inputClass, Menu, Modal, toast } from "../../components/ui";
import { kindLabel } from "../../lib/format";
import type { FileItem, FileKind, Folder, SortKey, SortOrder, ViewMode } from "../../lib/types";
import { UploadButton } from "../upload/UploadButton";
import { useUploadTarget } from "../upload/UploadTarget";
import { FileList, sortFiles } from "./FileList";
import { SelectionBar } from "./SelectionBar";
import { useFileActions } from "./useFileActions";
import { PreviewOverlay } from "../preview/PreviewOverlay";

type Crumb = { id: string | null; name: string };

const KIND_FILTERS: (FileKind | "all")[] = ["all", "image", "video", "doc", "audio", "archive", "app", "other"];

export function FilesPage() {
  const { folderId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { setFolderId } = useUploadTarget();

  const [view, setView] = useState<ViewMode>(() => (localStorage.getItem("bytebox.view") as ViewMode) ?? "list");
  const [sort, setSort] = useState<SortKey>("created");
  const [order, setOrder] = useState<SortOrder>("desc");
  const [kind, setKind] = useState<FileKind | "all">("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<FileItem | null>(null);
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null);
  const [newFolder, setNewFolder] = useState(false);

  const actions = useFileActions();
  const current = folderId ?? null;

  // Breadcrumbs ride along in router state. The API has no "path to folder"
  // endpoint and no way to fetch a folder by id, so a trail built while
  // navigating is the only accurate source. A direct link to a folder shows a
  // single generic crumb rather than a wrong one.
  const trail: Crumb[] = (location.state as { trail?: Crumb[] } | null)?.trail ?? [];

  useEffect(() => setFolderId(current), [current, setFolderId]);
  useEffect(() => setSelected(new Set()), [current]);
  useEffect(() => localStorage.setItem("bytebox.view", view), [view]);

  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["files", "listing", current],
    queryFn: () => api.listFiles(current),
  });

  const files = useMemo(() => {
    const all = data?.files ?? [];
    const filtered = kind === "all" ? all : all.filter((f) => f.kind === kind);
    return sortFiles(filtered, sort, order);
  }, [data, kind, sort, order]);

  const folders = data?.folders ?? [];
  const selectedFiles = files.filter((f) => selected.has(f.id));

  const openFolder = (folder: Folder) => {
    const nextTrail = [...trail, { id: folder.id, name: folder.name }];
    navigate(`/files/f/${folder.id}`, { state: { trail: nextTrail } });
  };

  const goToCrumb = (index: number) => {
    if (index < 0) return navigate("/files", { state: { trail: [] } });
    const crumb = trail[index];
    navigate(`/files/f/${crumb.id}`, { state: { trail: trail.slice(0, index + 1) } });
  };

  return (
    <div className="pb-24">
      <div className="sticky top-0 z-20 border-b border-border bg-bg/95 px-4 py-3 backdrop-blur sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <nav className="flex min-w-0 flex-1 items-center gap-0.5 text-sm">
            <button
              onClick={() => goToCrumb(-1)}
              className="flex items-center gap-1.5 rounded px-1.5 py-1 font-medium text-text-muted hover:bg-surface-2 hover:text-text"
            >
              <Home size={15} />
              <span className={trail.length ? "hidden sm:inline" : ""}>My Files</span>
            </button>
            {trail.map((crumb, i) => (
              <span key={crumb.id ?? i} className="flex min-w-0 items-center gap-0.5">
                <ChevronRight size={14} className="shrink-0 text-text-faint" />
                <button
                  onClick={() => goToCrumb(i)}
                  className={`truncate rounded px-1.5 py-1 hover:bg-surface-2 ${
                    i === trail.length - 1 ? "font-medium text-text" : "text-text-muted"
                  }`}
                >
                  {crumb.name}
                </button>
              </span>
            ))}
            {!trail.length && current && (
              <span className="flex items-center gap-0.5">
                <ChevronRight size={14} className="text-text-faint" />
                <span className="px-1.5 py-1 font-medium">Folder</span>
              </span>
            )}
          </nav>

          <div className="flex items-center gap-1">
            <Button variant="secondary" onClick={() => setNewFolder(true)}>
              <FolderPlus size={16} />
              <span className="hidden sm:inline">New folder</span>
            </Button>
            <IconButton
              label="Sort"
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setSortMenu({ x: r.right - 190, y: r.bottom + 6 });
              }}
            >
              <SlidersHorizontal size={18} />
            </IconButton>
            <IconButton
              label={view === "list" ? "Grid view" : "List view"}
              onClick={() => setView(view === "list" ? "grid" : "list")}
            >
              {view === "list" ? <LayoutGrid size={18} /> : <List size={18} />}
            </IconButton>
          </div>
        </div>

        <div className="-mx-1 mt-2.5 flex gap-1.5 overflow-x-auto pb-0.5">
          {KIND_FILTERS.map((k) => (
            <button
              key={k}
              onClick={() => setKind(k)}
              className={`shrink-0 rounded-full px-3 py-1 text-[13px] transition-colors ${
                kind === k
                  ? "bg-accent text-white"
                  : "bg-surface text-text-muted ring-1 ring-border hover:bg-surface-2 hover:text-text"
              }`}
            >
              {k === "all" ? "All" : `${kindLabel[k]}s`}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <ErrorState message="Could not load your files." onRetry={() => void refetch()} />
      ) : (
        <FileList
          files={files}
          folders={kind === "all" ? folders : []}
          view={view}
          sort={sort}
          order={order}
          onSortChange={(s, o) => {
            setSort(s);
            setOrder(o);
          }}
          selected={selected}
          onSelectedChange={setSelected}
          onOpenFolder={openFolder}
          onPreview={setPreview}
          menuFor={actions.menuFor}
          folderMenuFor={actions.folderMenuFor}
          loading={isPending}
          empty={
            <EmptyState
              icon={<UploadCloud size={38} />}
              title={kind === "all" ? "This folder is empty" : `No ${kindLabel[kind as FileKind].toLowerCase()}s here`}
              body={
                kind === "all"
                  ? "Drag files anywhere on this page, or use the upload button."
                  : "Try a different filter, or upload something."
              }
              action={<UploadButton folderId={current} />}
            />
          }
        />
      )}

      <SelectionBar
        files={selectedFiles}
        onClear={() => setSelected(new Set())}
        onMove={(f) => {
          actions.bulkMove(f);
          setSelected(new Set());
        }}
        onDelete={(f) => {
          actions.bulkDelete(f);
          setSelected(new Set());
        }}
      />

      {preview && (
        <PreviewOverlay
          file={preview}
          files={files}
          onNavigate={setPreview}
          onClose={() => setPreview(null)}
          menuFor={actions.menuFor}
        />
      )}

      {sortMenu && (
        <Menu
          x={sortMenu.x}
          y={sortMenu.y}
          items={[
            { label: "Name", onSelect: () => setSort("name") },
            { label: "Size", onSelect: () => setSort("size") },
            { label: "Date added", onSelect: () => setSort("created") },
            {
              label: order === "asc" ? "Descending" : "Ascending",
              onSelect: () => setOrder(order === "asc" ? "desc" : "asc"),
              separatorBefore: true,
            },
          ]}
          onClose={() => setSortMenu(null)}
        />
      )}

      <NewFolderDialog
        open={newFolder}
        parentId={current}
        onClose={() => setNewFolder(false)}
        onCreated={() => void queryClient.invalidateQueries({ queryKey: ["files"] })}
      />

      {actions.dialogs}
    </div>
  );
}

function NewFolderDialog({
  open,
  parentId,
  onClose,
  onCreated,
}: {
  open: boolean;
  parentId: string | null;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);

  const create = async () => {
    if (!name.trim()) return setError("Folder name is required");
    setBusy(true);
    setError(null);
    try {
      await api.createFolder(name.trim(), parentId);
      toast.show("Folder created");
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the folder");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New folder"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={create} loading={busy}>
            Create
          </Button>
        </>
      }
    >
      <Field label="Folder name" error={error ?? undefined}>
        <input
          className={inputClass}
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
          placeholder="Untitled folder"
        />
      </Field>
    </Modal>
  );
}
