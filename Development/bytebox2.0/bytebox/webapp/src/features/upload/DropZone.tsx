import { useEffect, useState } from "react";
import { UploadCloud } from "lucide-react";
import { uploadQueue } from "./queue";
import { useUploadTarget } from "./UploadTarget";

/**
 * Window-wide drag and drop.
 *
 * Dropping a folder is supported through the webkit entries API, which is the
 * only way a browser will walk a directory. The tree is flattened: the API has
 * no nested-path upload, so recreating the hierarchy would mean silently
 * creating folders the user never asked for. Files land in whatever folder is
 * currently open.
 */
export function DropZone() {
  const [over, setOver] = useState(false);
  const { current } = useUploadTarget();

  useEffect(() => {
    // dragenter/dragleave fire for every child element, so track depth rather
    // than toggling on each event, otherwise the overlay flickers constantly.
    let depth = 0;

    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = await collectFiles(e.dataTransfer);
      if (files.length) uploadQueue.add(files, current());
    };

    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [current]);

  if (!over) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-accent/10 p-6 backdrop-blur-[2px]">
      <div className="rise flex flex-col items-center gap-3 rounded-[18px] border-2 border-dashed border-accent bg-surface/95 px-12 py-10 shadow-xl">
        <UploadCloud size={40} className="text-accent" />
        <p className="text-[15px] font-semibold">Drop to upload</p>
        <p className="text-sm text-text-muted">Files land in the folder you have open</p>
      </div>
    </div>
  );
}

/** Walks a DataTransfer, descending into any dropped directories. */
async function collectFiles(dt: DataTransfer | null): Promise<File[]> {
  if (!dt) return [];
  const entries: FileSystemEntry[] = [];
  const plain: File[] = [];

  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
    else {
      const f = item.getAsFile();
      if (f) plain.push(f);
    }
  }
  if (!entries.length) return plain.length ? plain : Array.from(dt.files ?? []);

  const out: File[] = [];
  await Promise.all(entries.map((e) => walk(e, out)));
  return out;
}

function walk(entry: FileSystemEntry, out: File[]): Promise<void> {
  return new Promise((resolve) => {
    if (entry.isFile) {
      (entry as FileSystemFileEntry).file(
        (f) => {
          out.push(f);
          resolve();
        },
        () => resolve(),
      );
      return;
    }
    if (!entry.isDirectory) return resolve();

    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const children: FileSystemEntry[] = [];
    // readEntries returns at most 100 at a time and must be called until empty.
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (!batch.length) {
            Promise.all(children.map((c) => walk(c, out))).then(() => resolve());
            return;
          }
          children.push(...batch);
          readBatch();
        },
        () => resolve(),
      );
    };
    readBatch();
  });
}
