import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Search, SearchX } from "lucide-react";
import { api } from "../../lib/api";
import { EmptyState, ErrorState, inputClass } from "../../components/ui";
import { kindLabel } from "../../lib/format";
import type { FileItem, FileKind, SortKey, SortOrder } from "../../lib/types";
import { FileList, sortFiles } from "../files/FileList";
import { SelectionBar } from "../files/SelectionBar";
import { useFileActions } from "../files/useFileActions";
import { PreviewOverlay } from "../preview/PreviewOverlay";

const KINDS: FileKind[] = ["image", "video", "doc", "audio", "archive", "app", "other"];

const DATE_PRESETS = [
  { key: "today", label: "Today", days: 1 },
  { key: "week", label: "This week", days: 7 },
  { key: "month", label: "This month", days: 30 },
] as const;

const LARGE_BYTES = 100 * 1024 * 1024;

/** The API caps a search at 200 rows and offers no offset, so say so plainly. */
const RESULT_CAP = 200;

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [kind, setKind] = useState<FileKind | null>(null);
  const [datePreset, setDatePreset] = useState<string | null>(null);
  const [large, setLarge] = useState(false);
  const [sort, setSort] = useState<SortKey>("created");
  const [order, setOrder] = useState<SortOrder>("desc");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<FileItem | null>(null);
  const actions = useFileActions();

  const from = useMemo(() => {
    const preset = DATE_PRESETS.find((p) => p.key === datePreset);
    if (!preset) return undefined;
    const d = new Date();
    d.setDate(d.getDate() - preset.days);
    return d.toISOString();
  }, [datePreset]);

  const enabled = q.trim().length > 0 || !!kind || !!from || large;

  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["files", "search", q, kind, from, large],
    queryFn: () => api.search({ q, kind: kind ?? "", from, min_size: large ? LARGE_BYTES : undefined }),
    enabled,
  });

  const files = useMemo(() => sortFiles(data ?? [], sort, order), [data, sort, order]);
  const selectedFiles = files.filter((f) => selected.has(f.id));
  const chip = (active: boolean) =>
    `shrink-0 rounded-full px-3 py-1 text-[13px] transition-colors ${
      active ? "bg-accent text-white" : "bg-surface text-text-muted ring-1 ring-border hover:bg-surface-2 hover:text-text"
    }`;

  return (
    <div className="pb-24">
      <div className="border-b border-border px-4 py-3.5 sm:px-5">
        <div className="relative">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-faint" />
          <input
            className={`${inputClass} pl-9`}
            value={q}
            autoFocus
            onChange={(e) => setParams(e.target.value ? { q: e.target.value } : {}, { replace: true })}
            placeholder="Search your files"
          />
        </div>

        <div className="-mx-1 mt-2.5 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
          {KINDS.map((k) => (
            <button key={k} onClick={() => setKind(kind === k ? null : k)} className={chip(kind === k)}>
              {kindLabel[k]}s
            </button>
          ))}
          <span className="mx-1 w-px shrink-0 bg-border" />
          {DATE_PRESETS.map((p) => (
            <button
              key={p.key}
              onClick={() => setDatePreset(datePreset === p.key ? null : p.key)}
              className={chip(datePreset === p.key)}
            >
              {p.label}
            </button>
          ))}
          <button onClick={() => setLarge(!large)} className={chip(large)}>
            Large
          </button>
        </div>
      </div>

      {!enabled ? (
        <EmptyState
          icon={<Search size={36} />}
          title="Search your files"
          body="Type a name, or pick a filter to browse by type, date or size."
        />
      ) : error ? (
        <ErrorState message="Search failed." onRetry={() => void refetch()} />
      ) : (
        <>
          {files.length >= RESULT_CAP && (
            <p className="border-b border-border bg-warning-soft px-4 py-2 text-[12px] text-warning sm:px-5">
              Showing the first {RESULT_CAP} matches. Narrow the search to see more, the API does not paginate results
              yet.
            </p>
          )}
          <FileList
            files={files}
            view="list"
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
            empty={
              <EmptyState
                icon={<SearchX size={36} />}
                title="No files match your filters"
                body="Try a different word, or clear a filter."
              />
            }
          />
        </>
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
