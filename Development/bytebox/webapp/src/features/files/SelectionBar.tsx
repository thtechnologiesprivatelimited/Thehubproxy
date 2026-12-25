import { Download, FolderInput, Trash2, X } from "lucide-react";
import { Button, IconButton } from "../../components/ui";
import { formatBytes } from "../../lib/format";
import type { FileItem } from "../../lib/types";
import { downloadFile } from "./download";

/**
 * Bulk actions for a multi-select.
 *
 * Downloads run one at a time because the API has no zip endpoint: a batch
 * download is genuinely N downloads, and the UI says so rather than implying a
 * single archive is coming.
 */
export function SelectionBar({
  files,
  onClear,
  onMove,
  onDelete,
}: {
  files: FileItem[];
  onClear: () => void;
  onMove: (files: FileItem[]) => void;
  onDelete: (files: FileItem[]) => void;
}) {
  if (!files.length) return null;
  const bytes = files.reduce((n, f) => n + f.size_bytes, 0);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center p-4 sm:bottom-4">
      <div className="rise pointer-events-auto flex w-full max-w-[560px] items-center gap-2 rounded-[14px] border border-border bg-surface px-3 py-2.5 shadow-lg">
        <IconButton label="Clear selection" onClick={onClear}>
          <X size={18} />
        </IconButton>
        <div className="min-w-0 flex-1">
          <p className="tnum truncate text-[13px] font-semibold">
            {files.length} selected
            <span className="ml-1.5 font-normal text-text-muted">{formatBytes(bytes)}</span>
          </p>
        </div>
        <Button
          variant="ghost"
          onClick={async () => {
            for (const f of files) await downloadFile(f);
          }}
        >
          <Download size={16} />
          <span className="hidden sm:inline">Download</span>
        </Button>
        <Button variant="ghost" onClick={() => onMove(files)}>
          <FolderInput size={16} />
          <span className="hidden sm:inline">Move</span>
        </Button>
        <Button variant="ghost" className="text-danger hover:bg-danger-soft" onClick={() => onDelete(files)}>
          <Trash2 size={16} />
          <span className="hidden sm:inline">Delete</span>
        </Button>
      </div>
    </div>
  );
}
