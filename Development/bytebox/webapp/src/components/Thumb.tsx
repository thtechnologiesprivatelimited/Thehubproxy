import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { resolveMedia } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { FileItem } from "../lib/types";
import { FileBadge } from "./FileIcon";

/**
 * A file thumbnail.
 *
 * Preferred source is GET /v1/files/{id}/thumb, which serves a video's poster
 * or builds and caches an image thumbnail on first request. One small JPEG for
 * any file that can have one.
 *
 * That endpoint is newer than some deployments, so a 404 falls back to what
 * worked before: the poster for video, and for images the ORIGINAL bytes, which
 * are only worth downloading for a grid tile. At 34px in a list row, pulling a
 * 4 MB photo to draw an icon is indefensible, so list rows show the type badge
 * instead until the thumbnail endpoint is available.
 *
 * Nothing resolves until the tile is near the viewport, because every resolve is
 * an API round-trip and a folder of 200 files would otherwise fire 200 requests
 * on mount. Resolved URLs are cached for four hours, so scrolling back is free.
 */
export function Thumb({ file, size = 36, rounded = "rounded-[9px]" }: { file: FileItem; size?: number; rounded?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const isTile = size > 60;
  const isImage = file.kind === "image";
  const isVideo = file.kind === "video";
  // Worth asking about at all: an image always, a video only once the worker has
  // produced its poster.
  const wantsThumb = isImage || (isVideo && file.has_poster);

  useEffect(() => {
    if (!wantsThumb || url || failed) return;
    const el = ref.current;
    if (!el) return;

    let cancelled = false;

    const load = async () => {
      try {
        const thumb = await resolveMedia(file.id, "thumb");
        if (cancelled) return;
        if (thumb) return setUrl(thumb);
      } catch {
        // Endpoint missing or the file has no thumbnail. Fall through.
        if (cancelled) return;
      }

      // Legacy path.
      const fallback = isVideo ? "poster" : isTile ? "content" : null;
      if (!fallback) return setFailed(true);
      try {
        const u = await resolveMedia(file.id, fallback);
        if (!cancelled) u ? setUrl(u) : setFailed(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        void load();
      },
      { rootMargin: "200px" },
    );
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [file.id, wantsThumb, isVideo, isTile, url, failed]);

  return (
    <div ref={ref} className="relative shrink-0" style={{ width: isTile ? "100%" : size, height: size }}>
      {url ? (
        <>
          <img
            src={url}
            alt=""
            loading="lazy"
            onError={() => setFailed(true)}
            className={`h-full w-full object-cover ${rounded} bg-surface-2`}
          />
          {isVideo && (
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="flex items-center justify-center rounded-full bg-black/45 p-1.5">
                <Play size={isTile ? 16 : 10} className="text-white" fill="currentColor" />
              </span>
            </span>
          )}
          {isVideo && file.duration_s > 0 && isTile && (
            <span className="tnum absolute bottom-1.5 right-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white">
              {formatDuration(file.duration_s)}
            </span>
          )}
        </>
      ) : (
        <div className={`flex h-full w-full items-center justify-center ${rounded} bg-surface-2`}>
          <FileBadge kind={file.kind} size={isTile ? 44 : size} />
        </div>
      )}
    </div>
  );
}
