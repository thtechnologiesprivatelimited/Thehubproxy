import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Download, FileQuestion, Info, MoreVertical, X } from "lucide-react";
import { fetchAsObjectUrl, fetchTextPreview, resolveMedia } from "../../lib/api";
import { formatBytes, formatDate, isPdf, isTextPreviewable, kindLabel } from "../../lib/format";
import { Button, IconButton, Menu, Spinner, type MenuItem } from "../../components/ui";
import type { FileItem } from "../../lib/types";
import { downloadFile } from "../files/download";

// PDFs and text are fetched through the API rather than from a presigned URL.
// The API only signs an `inline` Content-Disposition for image, video and audio
// (handleFileContent), so a presigned PDF URL in an iframe would download the
// file instead of rendering it. Fetching with auth and building a blob URL
// sidesteps that, at the cost of holding the file in memory, so it is capped.
const INLINE_FETCH_LIMIT = 32 * 1024 * 1024;

export function PreviewOverlay({
  file,
  files,
  onNavigate,
  onClose,
  menuFor,
}: {
  file: FileItem;
  files: FileItem[];
  onNavigate: (file: FileItem) => void;
  onClose: () => void;
  menuFor: (file: FileItem) => MenuItem[];
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [details, setDetails] = useState(false);

  const index = files.findIndex((f) => f.id === file.id);
  const prev = index > 0 ? files[index - 1] : null;
  const next = index >= 0 && index < files.length - 1 ? files[index + 1] : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && prev) onNavigate(prev);
      if (e.key === "ArrowRight" && next) onNavigate(next);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, onNavigate, prev, next]);

  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col bg-[#101318]">
      <header className="flex items-center gap-2 px-3 py-2.5 text-white sm:px-4">
        <IconButton label="Close" onClick={onClose} className="text-white/70 hover:bg-white/10 hover:text-white">
          <X size={20} />
        </IconButton>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{file.name}</p>
          <p className="tnum truncate text-[12px] text-white/50">
            {kindLabel[file.kind]} · {formatBytes(file.size_bytes)}
          </p>
        </div>
        <IconButton
          label="Details"
          onClick={() => setDetails((d) => !d)}
          className={`text-white/70 hover:bg-white/10 hover:text-white ${details ? "bg-white/10 text-white" : ""}`}
        >
          <Info size={19} />
        </IconButton>
        <IconButton
          label="Download"
          onClick={() => void downloadFile(file)}
          className="text-white/70 hover:bg-white/10 hover:text-white"
        >
          <Download size={19} />
        </IconButton>
        <IconButton
          label="More actions"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMenu({ x: r.right - 200, y: r.bottom + 6 });
          }}
          className="text-white/70 hover:bg-white/10 hover:text-white"
        >
          <MoreVertical size={19} />
        </IconButton>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 items-center justify-center p-3 sm:p-6">
          {prev && (
            <button
              onClick={() => onNavigate(prev)}
              aria-label="Previous"
              className="absolute left-2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/40 text-white/80 hover:bg-black/60 hover:text-white"
            >
              <ChevronLeft size={22} />
            </button>
          )}
          <Viewer file={file} />
          {next && (
            <button
              onClick={() => onNavigate(next)}
              aria-label="Next"
              className="absolute right-2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/40 text-white/80 hover:bg-black/60 hover:text-white"
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>

        {details && <DetailsPanel file={file} />}
      </div>

      {menu && <Menu x={menu.x} y={menu.y} items={menuFor(file)} onClose={() => setMenu(null)} />}
    </div>,
    document.body,
  );
}

function Viewer({ file }: { file: FileItem }) {
  const [state, setState] = useState<
    { kind: "loading" } | { kind: "media"; url: string } | { kind: "text"; body: string } | { kind: "unsupported"; reason?: string }
  >({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setState({ kind: "loading" });

    (async () => {
      try {
        if (file.kind === "image" || file.kind === "video" || file.kind === "audio") {
          // Videos prefer the transcoded playback copy, which is the 720p mp4
          // the worker produces; the original may be a codec the browser cannot
          // decode at all.
          const variant = file.kind === "video" && file.has_stream ? "stream" : "content";
          const url = await resolveMedia(file.id, variant);
          if (cancelled) return;
          if (url) return setState({ kind: "media", url });
          objectUrl = await fetchAsObjectUrl(file.id, variant);
          if (!cancelled) setState({ kind: "media", url: objectUrl });
          return;
        }

        if (isPdf(file.name)) {
          if (file.size_bytes > INLINE_FETCH_LIMIT) {
            return setState({ kind: "unsupported", reason: "This PDF is too large to preview here." });
          }
          objectUrl = await fetchAsObjectUrl(file.id, "content");
          if (!cancelled) setState({ kind: "media", url: objectUrl });
          return;
        }

        if (isTextPreviewable(file.name)) {
          const body = await fetchTextPreview(file.id);
          if (!cancelled) setState({ kind: "text", body });
          return;
        }

        setState({ kind: "unsupported" });
      } catch {
        if (!cancelled) setState({ kind: "unsupported", reason: "This file could not be opened." });
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  if (state.kind === "loading") {
    return (
      <div className="flex flex-col items-center gap-3 text-white/60">
        <Spinner />
        <p className="text-sm">Loading preview</p>
      </div>
    );
  }

  if (state.kind === "unsupported") {
    return (
      <div className="flex flex-col items-center gap-4 text-center">
        <FileQuestion size={44} className="text-white/40" />
        <div>
          <p className="text-[15px] font-medium text-white">Preview unavailable</p>
          <p className="mt-1 text-sm text-white/50">
            {state.reason ?? `ByteBox cannot show ${kindLabel[file.kind].toLowerCase()} files in the browser yet.`}
          </p>
        </div>
        <Button variant="primary" onClick={() => void downloadFile(file)}>
          <Download size={16} />
          Download
        </Button>
      </div>
    );
  }

  if (state.kind === "text") {
    return (
      <pre className="h-full w-full overflow-auto rounded-[12px] bg-[#16191f] p-4 text-[13px] leading-relaxed text-white/85">
        <code>{state.body}</code>
      </pre>
    );
  }

  if (file.kind === "image") {
    return <img src={state.url} alt={file.name} className="max-h-full max-w-full object-contain" />;
  }

  if (file.kind === "video") {
    return (
      <video src={state.url} controls autoPlay playsInline className="max-h-full max-w-full rounded-[10px]">
        Your browser cannot play this video.
      </video>
    );
  }

  if (file.kind === "audio") {
    return (
      <div className="w-full max-w-md rounded-[14px] bg-white/5 p-6">
        <p className="mb-4 truncate text-center text-sm text-white/80">{file.name}</p>
        <audio src={state.url} controls autoPlay className="w-full" />
      </div>
    );
  }

  // PDF.
  return <iframe src={state.url} title={file.name} className="h-full w-full rounded-[10px] bg-white" />;
}

function DetailsPanel({ file }: { file: FileItem }) {
  const rows: [string, string][] = [
    ["Type", kindLabel[file.kind]],
    ["Size", formatBytes(file.size_bytes)],
    ["Added", formatDate(file.created_at)],
    ["Modified", formatDate(file.updated_at)],
    ["Status", file.status],
  ];
  if (file.duration_s > 0) rows.splice(2, 0, ["Duration", `${Math.round(file.duration_s)}s`]);
  if (file.backed_up_at) rows.push(["Backed up", formatDate(file.backed_up_at)]);

  return (
    <aside className="hidden w-[300px] shrink-0 overflow-y-auto border-l border-white/10 bg-[#16191f] p-5 text-white lg:block">
      <h3 className="mb-4 text-sm font-semibold">File details</h3>
      <dl className="space-y-3">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3">
            <dt className="text-[13px] text-white/45">{k}</dt>
            <dd className="tnum truncate text-[13px]">{v}</dd>
          </div>
        ))}
      </dl>

      <p className="mt-5 border-t border-white/10 pt-4 text-[12px] leading-relaxed text-white/35">
        View and download counts are not recorded per file yet. See the web plan for the activity work that would
        add them.
      </p>
    </aside>
  );
}
