import type { FileKind } from "./types";

/** Binary units, matching how the API states quotas (1 TiB = 1099511627776). */
export function formatBytes(bytes: number, decimals?: number): string {
  if (bytes < 0) return "Unlimited";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  const dp = decimals ?? (i === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2);
  return `${value.toFixed(dp)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  if (!seconds || seconds < 1) return "";
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (sameDay) return `Today, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  if (d.toDateString() === yesterday.toDateString()) {
    return `Yesterday, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export function formatRelative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(iso);
}

/** Bytes per second to something readable. */
export function formatRate(bytesPerSecond: number): string {
  if (!isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "";
  return `${formatBytes(bytesPerSecond, 1)}/s`;
}

export function formatEta(seconds: number): string {
  if (!isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)}s left`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m left`;
  return `${Math.floor(m / 60)}h ${m % 60}m left`;
}

/**
 * Mirrors detectKind in api/internal/httpapi/uploads_handlers.go. The server is
 * authoritative and stamps `kind` on the file row; this is only used to preview
 * an icon for a file that has not been created yet (an item in the upload queue).
 */
export function kindFromName(name: string): FileKind {
  const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
  if ([".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".3gp"].includes(ext)) return "video";
  if ([".jpg", ".jpeg", ".png", ".gif", ".heic", ".heif", ".webp", ".bmp", ".tiff"].includes(ext)) return "image";
  if ([".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg"].includes(ext)) return "audio";
  if ([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv"].includes(ext)) return "doc";
  if ([".zip", ".rar", ".7z", ".tar", ".gz"].includes(ext)) return "archive";
  if ([".apk", ".exe", ".ipa", ".dmg", ".msi", ".deb", ".appimage"].includes(ext)) return "app";
  return "other";
}

export const kindLabel: Record<FileKind, string> = {
  image: "Image",
  video: "Video",
  audio: "Audio",
  doc: "Document",
  archive: "Archive",
  app: "App",
  other: "File",
};

export const kindColor: Record<FileKind, string> = {
  image: "var(--color-kind-image)",
  video: "var(--color-kind-video)",
  audio: "var(--color-kind-audio)",
  doc: "var(--color-kind-doc)",
  archive: "var(--color-kind-archive)",
  app: "var(--color-kind-app)",
  other: "var(--color-kind-other)",
};

export function extensionOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toUpperCase() : "";
}

/** Text-ish files we are willing to render inline in the preview. */
export function isTextPreviewable(name: string): boolean {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return [
    "txt", "md", "csv", "json", "xml", "yaml", "yml", "log", "ini", "conf", "env",
    "js", "ts", "tsx", "jsx", "css", "html", "go", "py", "rb", "rs", "java", "kt",
    "c", "h", "cpp", "sh", "sql", "dart", "toml",
  ].includes(ext);
}

export function isPdf(name: string): boolean {
  return name.toLowerCase().endsWith(".pdf");
}
