import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, MoreVertical, Star } from "lucide-react";
import { FolderGlyph } from "../../components/FileIcon";
import { Thumb } from "../../components/Thumb";
import { Menu, Skeleton, type MenuItem } from "../../components/ui";
import { formatBytes, formatDate, kindLabel } from "../../lib/format";
import type { FileItem, Folder, SortKey, SortOrder, ViewMode } from "../../lib/types";

export interface FileListProps {
  files: FileItem[];
  folders?: Folder[];
  view: ViewMode;
  sort: SortKey;
  order: SortOrder;
  onSortChange?: (sort: SortKey, order: SortOrder) => void;
  selected: Set<string>;
  onSelectedChange: (next: Set<string>) => void;
  onOpenFolder?: (folder: Folder) => void;
  onPreview: (file: FileItem) => void;
  menuFor: (file: FileItem) => MenuItem[];
  folderMenuFor?: (folder: Folder) => MenuItem[];
  loading?: boolean;
  /** Rendered when there is nothing to show and loading has finished. */
  empty?: React.ReactNode;
}

/**
 * Sorting happens here, on the client.
 *
 * That matches the Android app, which also sorts locally, and it is correct
 * only because the API returns a whole folder in one response today. The moment
 * listings are paginated (see docs/WEB_APP_PLAN.md, R.2) sorting has to move to
 * the server, because a page of results cannot be ordered by a field the server
 * did not order by.
 */
export function sortFiles(files: FileItem[], sort: SortKey, order: SortOrder): FileItem[] {
  const dir = order === "asc" ? 1 : -1;
  return [...files].sort((a, b) => {
    switch (sort) {
      case "name":
        return dir * a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
      case "size":
        return dir * (a.size_bytes - b.size_bytes);
      case "created":
        return dir * (new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    }
  });
}

export function FileList(props: FileListProps) {
  const { files, folders = [], view, selected, onSelectedChange, loading, empty } = props;
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const lastIndex = useRef<number | null>(null);

  const ids = files.map((f) => f.id);

  const clickRow = useCallback(
    (index: number, e: React.MouseEvent) => {
      const id = ids[index];
      const next = new Set(selected);
      if (e.shiftKey && lastIndex.current !== null) {
        const [from, to] = [lastIndex.current, index].sort((a, b) => a - b);
        for (let i = from; i <= to; i++) next.add(ids[i]);
      } else if (e.metaKey || e.ctrlKey) {
        next.has(id) ? next.delete(id) : next.add(id);
        lastIndex.current = index;
      } else {
        return false; // A plain click opens rather than selects.
      }
      onSelectedChange(next);
      return true;
    },
    [ids, selected, onSelectedChange],
  );

  const toggle = (id: string, index: number) => {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    lastIndex.current = index;
    onSelectedChange(next);
  };

  // Select-all and clear, the two shortcuts every file manager has.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        onSelectedChange(new Set(ids));
      }
      if (e.key === "Escape" && selected.size) onSelectedChange(new Set());
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ids, selected, onSelectedChange]);

  const openMenu = (e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  if (loading) return view === "grid" ? <GridSkeleton /> : <ListSkeleton />;
  if (!files.length && !folders.length) return <>{empty}</>;

  return (
    <>
      {view === "list" ? (
        <ListView {...props} onRowClick={clickRow} onToggle={toggle} onMenu={openMenu} />
      ) : (
        <GridView {...props} onRowClick={clickRow} onToggle={toggle} onMenu={openMenu} />
      )}
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}

type InnerProps = FileListProps & {
  onRowClick: (index: number, e: React.MouseEvent) => boolean;
  onToggle: (id: string, index: number) => void;
  onMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
};

function ListView({
  files,
  folders = [],
  sort,
  order,
  onSortChange,
  selected,
  onOpenFolder,
  onPreview,
  menuFor,
  folderMenuFor,
  onRowClick,
  onToggle,
  onMenu,
}: InnerProps) {
  const header = (key: SortKey, label: string, className: string) => (
    <button
      onClick={() => onSortChange?.(key, sort === key && order === "asc" ? "desc" : "asc")}
      disabled={!onSortChange}
      className={`flex items-center gap-1 text-left text-[12px] font-medium uppercase tracking-wide text-text-faint hover:text-text-muted disabled:hover:text-text-faint ${className}`}
    >
      {label}
      {sort === key && (order === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
    </button>
  );

  return (
    <div className="min-w-0">
      <div className="hidden items-center gap-3 border-b border-border px-4 py-2 sm:flex">
        <span className="w-6" />
        {header("name", "Name", "min-w-0 flex-1")}
        {header("size", "Size", "w-24 justify-end")}
        <span className="hidden w-28 text-[12px] font-medium uppercase tracking-wide text-text-faint md:block">Type</span>
        {header("created", "Added", "w-36 hidden lg:flex")}
        <span className="w-9" />
      </div>

      <ul>
        {folders.map((folder) => (
          <li
            key={folder.id}
            onDoubleClick={() => onOpenFolder?.(folder)}
            onClick={() => onOpenFolder?.(folder)}
            onContextMenu={(e) => folderMenuFor && onMenu(e, folderMenuFor(folder))}
            className="flex cursor-pointer items-center gap-3 border-b border-border px-4 py-2.5 hover:bg-surface-2"
          >
            <span className="flex w-6 justify-center">
              <FolderGlyph size={20} />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{folder.name}</span>
            <span className="w-24 text-right text-[13px] text-text-faint">Folder</span>
            <span className="hidden w-28 text-[13px] text-text-muted md:block">Folder</span>
            <span className="hidden w-36 text-[13px] text-text-muted lg:block">{formatDate(folder.created_at)}</span>
            <span className="flex w-9 justify-center">
              {folderMenuFor && (
                <button
                  onClick={(e) => onMenu(e, folderMenuFor(folder))}
                  className="rounded p-1 text-text-faint hover:bg-surface-3 hover:text-text"
                  aria-label={`Actions for ${folder.name}`}
                >
                  <MoreVertical size={16} />
                </button>
              )}
            </span>
          </li>
        ))}

        {files.map((file, i) => {
          const isSelected = selected.has(file.id);
          return (
            <li
              key={file.id}
              onClick={(e) => {
                if (!onRowClick(i, e)) onPreview(file);
              }}
              onContextMenu={(e) => onMenu(e, menuFor(file))}
              className={`group flex cursor-pointer items-center gap-3 border-b border-border px-4 py-2.5 transition-colors ${
                isSelected ? "bg-accent-soft" : "hover:bg-surface-2"
              }`}
            >
              <span className="flex w-6 justify-center" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => onToggle(file.id, i)}
                  className={`h-4 w-4 cursor-pointer accent-[var(--color-accent)] ${
                    isSelected ? "" : "opacity-0 transition-opacity group-hover:opacity-100"
                  }`}
                  aria-label={`Select ${file.name}`}
                />
              </span>

              <Thumb file={file} size={34} />

              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-medium">{file.name}</span>
                  {file.starred && <Star size={13} className="shrink-0 text-warning" fill="currentColor" />}
                </span>
                {file.status !== "ready" && (
                  <span className="text-[12px] text-text-faint">
                    {file.status === "processing" ? "Processing" : file.status}
                  </span>
                )}
                <span className="tnum block text-[12px] text-text-muted sm:hidden">
                  {formatBytes(file.size_bytes)} · {formatDate(file.created_at)}
                </span>
              </span>

              <span className="tnum hidden w-24 text-right text-[13px] text-text-muted sm:block">
                {formatBytes(file.size_bytes)}
              </span>
              <span className="hidden w-28 text-[13px] text-text-muted md:block">{kindLabel[file.kind]}</span>
              <span className="hidden w-36 text-[13px] text-text-muted lg:block">{formatDate(file.created_at)}</span>

              <span className="flex w-9 justify-center">
                <button
                  onClick={(e) => onMenu(e, menuFor(file))}
                  className="rounded p-1 text-text-faint hover:bg-surface-3 hover:text-text"
                  aria-label={`Actions for ${file.name}`}
                >
                  <MoreVertical size={16} />
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function GridView({
  files,
  folders = [],
  selected,
  onOpenFolder,
  onPreview,
  menuFor,
  folderMenuFor,
  onRowClick,
  onToggle,
  onMenu,
}: InnerProps) {
  return (
    <div className="p-4">
      {folders.length > 0 && (
        <>
          <p className="mb-2 text-[12px] font-medium uppercase tracking-wide text-text-faint">Folders</p>
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {folders.map((folder) => (
              <button
                key={folder.id}
                onClick={() => onOpenFolder?.(folder)}
                onContextMenu={(e) => folderMenuFor && onMenu(e, folderMenuFor(folder))}
                className="flex items-center gap-2.5 rounded-[12px] border border-border bg-surface px-3 py-3 text-left transition-colors hover:bg-surface-2"
              >
                <FolderGlyph size={20} />
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{folder.name}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {files.length > 0 && folders.length > 0 && (
        <p className="mb-2 text-[12px] font-medium uppercase tracking-wide text-text-faint">Files</p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {files.map((file, i) => {
          const isSelected = selected.has(file.id);
          return (
            <div
              key={file.id}
              onClick={(e) => {
                if (!onRowClick(i, e)) onPreview(file);
              }}
              onContextMenu={(e) => onMenu(e, menuFor(file))}
              className={`group relative cursor-pointer overflow-hidden rounded-[12px] border bg-surface transition-colors ${
                isSelected ? "border-accent ring-2 ring-accent/20" : "border-border hover:border-border-strong"
              }`}
            >
              <div className="aspect-[4/3] w-full">
                <Thumb file={file} size={200} rounded="rounded-none" />
              </div>

              <div className="flex items-center gap-1.5 px-2.5 py-2">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1">
                    <span className="truncate text-[13px] font-medium">{file.name}</span>
                    {file.starred && <Star size={11} className="shrink-0 text-warning" fill="currentColor" />}
                  </span>
                  <span className="tnum block text-[11px] text-text-muted">{formatBytes(file.size_bytes)}</span>
                </span>
                <button
                  onClick={(e) => onMenu(e, menuFor(file))}
                  className="rounded p-0.5 text-text-faint hover:bg-surface-3 hover:text-text"
                  aria-label={`Actions for ${file.name}`}
                >
                  <MoreVertical size={15} />
                </button>
              </div>

              <span className="absolute left-2 top-2" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => onToggle(file.id, i)}
                  className={`h-4 w-4 cursor-pointer accent-[var(--color-accent)] ${
                    isSelected ? "" : "opacity-0 transition-opacity group-hover:opacity-100"
                  }`}
                  aria-label={`Select ${file.name}`}
                />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ListSkeleton() {
  return (
    <ul className="px-4">
      {Array.from({ length: 8 }).map((_, i) => (
        <li key={i} className="flex items-center gap-3 border-b border-border py-3">
          <Skeleton className="h-8 w-8 rounded-[9px]" />
          <Skeleton className="h-3.5 flex-1" style={{ maxWidth: `${40 + ((i * 13) % 40)}%` }} />
          <Skeleton className="hidden h-3 w-20 sm:block" />
          <Skeleton className="hidden h-3 w-24 lg:block" />
        </li>
      ))}
    </ul>
  );
}

function GridSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {Array.from({ length: 10 }).map((_, i) => (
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
