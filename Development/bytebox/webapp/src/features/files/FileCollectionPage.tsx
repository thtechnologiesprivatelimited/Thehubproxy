import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { LayoutGrid, List } from "lucide-react";
import { EmptyState, ErrorState, IconButton } from "../../components/ui";
import type { FileItem, SortKey, SortOrder, ViewMode } from "../../lib/types";
import { FileList, sortFiles } from "./FileList";
import { SelectionBar } from "./SelectionBar";
import { useFileActions } from "./useFileActions";
import { PreviewOverlay } from "../preview/PreviewOverlay";

/**
 * A flat list of files with no folder structure: recent, starred, or everything
 * of one type. Everything except the query and the copy is shared, so the three
 * views cannot drift apart in behaviour.
 */
export function FileCollectionPage({
  title,
  subtitle,
  emptyIcon,
  emptyTitle,
  emptyBody,
  queryKey,
  fetch,
  filter,
  defaultSort = "created",
  defaultOrder = "desc",
  headerExtra,
}: {
  title: string;
  subtitle: string;
  emptyIcon: ReactNode;
  emptyTitle: string;
  emptyBody: string;
  queryKey: unknown[];
  fetch: () => Promise<FileItem[]>;
  /**
   * Narrowing applied AFTER the query, so several views can share one cache
   * entry. The per-type pages all read the same full listing the storage page
   * totals, which is why their numbers agree and why switching type costs no
   * extra request.
   */
  filter?: (file: FileItem) => boolean;
  defaultSort?: SortKey;
  defaultOrder?: SortOrder;
  headerExtra?: ReactNode;
}) {
  const [view, setView] = useState<ViewMode>(() => (localStorage.getItem("bytebox.view") as ViewMode) ?? "list");
  const [sort, setSort] = useState<SortKey>(defaultSort);
  const [order, setOrder] = useState<SortOrder>(defaultOrder);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<FileItem | null>(null);
  const actions = useFileActions();

  const { data, isPending, error, refetch } = useQuery({ queryKey, queryFn: fetch });

  const files = useMemo(() => {
    const scoped = filter ? (data ?? []).filter(filter) : (data ?? []);
    return sortFiles(scoped, sort, order);
  }, [data, filter, sort, order]);
  const selectedFiles = files.filter((f) => selected.has(f.id));

  return (
    <div className="pb-24">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3.5 sm:px-5">
        <div className="min-w-0 flex-1">
          <h1 className="text-[17px] font-semibold">{title}</h1>
          <p className="text-[13px] text-text-muted">{subtitle}</p>
        </div>
        {headerExtra}
        <IconButton
          label={view === "list" ? "Grid view" : "List view"}
          onClick={() => {
            const next = view === "list" ? "grid" : "list";
            setView(next);
            localStorage.setItem("bytebox.view", next);
          }}
        >
          {view === "list" ? <LayoutGrid size={18} /> : <List size={18} />}
        </IconButton>
      </div>

      {error ? (
        <ErrorState message={`Could not load ${title.toLowerCase()}.`} onRetry={() => void refetch()} />
      ) : (
        <FileList
          files={files}
          view={view}
          sort={sort}
          order={order}
          onSortChange={(s, o) => {
            setSort(s);
            setOrder(o);
          }}
          selected={selected}
          onSelectedChange={setSelected}
          onPreview={setPreview}
          menuFor={actions.menuFor}
          loading={isPending}
          empty={<EmptyState icon={emptyIcon} title={emptyTitle} body={emptyBody} />}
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

      {actions.dialogs}
    </div>
  );
}
