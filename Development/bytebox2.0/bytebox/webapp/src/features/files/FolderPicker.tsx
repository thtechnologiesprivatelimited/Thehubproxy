import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Folder as FolderIcon, Home } from "lucide-react";
import { api } from "../../lib/api";
import { Spinner } from "../../components/ui";

/**
 * Picks a destination folder by walking down from the root.
 *
 * A flat tree would be nicer, but the API lists folders one level at a time
 * (GET /v1/folders?parent=) and there is no endpoint that returns the whole
 * hierarchy, so this navigates rather than expands.
 */
export function FolderPicker({
  onChange,
  excludeId,
}: {
  onChange: (id: string | null) => void;
  /** A folder cannot be moved into itself. */
  excludeId?: string;
}) {
  const [path, setPath] = useState<{ id: string | null; name: string }[]>([{ id: null, name: "My Files" }]);
  const currentId = path[path.length - 1].id;

  const { data: folders, isPending } = useQuery({
    queryKey: ["folders", currentId],
    queryFn: () => api.listFolders(currentId),
  });

  const visible = (folders ?? []).filter((f) => f.id !== excludeId);

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-0.5 text-[13px]">
        {path.map((crumb, i) => (
          <span key={crumb.id ?? "root"} className="flex items-center gap-0.5">
            {i > 0 && <ChevronRight size={13} className="text-text-faint" />}
            <button
              onClick={() => {
                const next = path.slice(0, i + 1);
                setPath(next);
                onChange(next[next.length - 1].id);
              }}
              className={`rounded px-1.5 py-0.5 hover:bg-surface-2 ${
                i === path.length - 1 ? "font-medium text-text" : "text-text-muted"
              }`}
            >
              {i === 0 ? <Home size={13} className="inline" /> : crumb.name}
            </button>
          </span>
        ))}
      </div>

      <div className="h-52 overflow-y-auto rounded-[10px] border border-border">
        {isPending ? (
          <div className="flex h-full items-center justify-center">
            <Spinner className="text-text-faint" />
          </div>
        ) : visible.length === 0 ? (
          <p className="flex h-full items-center justify-center px-4 text-center text-[13px] text-text-faint">
            No folders here. Files will go into this folder.
          </p>
        ) : (
          <ul>
            {visible.map((f) => (
              <li key={f.id}>
                <button
                  onClick={() => {
                    setPath([...path, { id: f.id, name: f.name }]);
                    onChange(f.id);
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-surface-2"
                >
                  <FolderIcon size={16} className="text-accent" fill="currentColor" fillOpacity={0.15} />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <ChevronRight size={14} className="text-text-faint" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="mt-2 text-[12px] text-text-muted">
        Destination: <span className="font-medium text-text">{path[path.length - 1].name}</span>
      </p>
    </div>
  );
}
