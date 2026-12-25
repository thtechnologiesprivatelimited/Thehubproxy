import {
  Archive,
  File as FileGeneric,
  FileText,
  Folder as FolderIcon,
  Image as ImageIcon,
  Music,
  Package,
  Video,
} from "lucide-react";
import { kindColor } from "../lib/format";
import type { FileKind } from "../lib/types";

const icons = {
  image: ImageIcon,
  video: Video,
  audio: Music,
  doc: FileText,
  archive: Archive,
  app: Package,
  other: FileGeneric,
} as const;

export function FileIcon({ kind, size = 18 }: { kind: FileKind; size?: number }) {
  const Icon = icons[kind] ?? FileGeneric;
  return <Icon size={size} style={{ color: kindColor[kind] }} />;
}

export function FolderGlyph({ size = 18 }: { size?: number }) {
  return <FolderIcon size={size} className="text-accent" fill="currentColor" fillOpacity={0.15} />;
}

/** A tinted square behind the icon, for grid tiles and list rows. */
export function FileBadge({ kind, size = 36 }: { kind: FileKind; size?: number }) {
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-[9px]"
      style={{ width: size, height: size, background: `color-mix(in srgb, ${kindColor[kind]} 12%, transparent)` }}
    >
      <FileIcon kind={kind} size={Math.round(size * 0.5)} />
    </span>
  );
}
