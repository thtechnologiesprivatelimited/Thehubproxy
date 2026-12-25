// Response shapes, transcribed from the Go handlers rather than guessed.
// `fileJSON` and `folderJSON` live in api/internal/httpapi/files_handlers.go;
// `userJSON` and `planJSON` in me_handlers.go. Keep them in sync by hand: the
// API has no generated client, and inventing a field here would be a lie the
// UI then renders.

export type FileKind = "image" | "video" | "audio" | "doc" | "archive" | "app" | "other";
export type FileStatus = "uploading" | "processing" | "ready" | "failed";

export interface FileItem {
  id: string;
  name: string;
  folder_id: string | null;
  blob_sha256: string | null;
  size_bytes: number;
  kind: FileKind;
  status: FileStatus;
  starred: boolean;
  duration_s: number;
  has_poster: boolean;
  has_stream: boolean;
  has_subtitle: boolean;
  created_at: string;
  updated_at: string;
  backed_up_at: string | null;
}

export interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
}

export interface Listing {
  folder_id: string | null;
  folders: Folder[];
  files: FileItem[];
}

export interface User {
  id: string;
  email: string | null;
  phone: string | null;
  username: string | null;
  username_is_auto: boolean;
  display_name: string;
  avatar_url: string | null;
  bio: string | null;
  plan: string;
  /** Negative means unlimited. */
  quota_bytes: number;
  used_bytes: number;
  email_verified: boolean;
  phone_verified: boolean;
  created_at: string;
  /** Only present on GET /v1/me. */
  backup_bytes?: number;
}

export interface Plan {
  id: string;
  name: string;
  quota_bytes: number;
  max_file_bytes: number;
  speed_unthrottled: boolean;
  price_inr: number;
  features: Record<string, unknown>;
}

export interface AuthResult {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: User;
}

export interface ShareSummary {
  token: string;
  permission: "view" | "download";
  expires_at: string | null;
  view_count: number;
  save_count: number;
  download_count: number;
  max_downloads: number | null;
  url: string;
  file_name: string | null;
  file_kind: FileKind | null;
  file_size: number | null;
}

export interface CreateShareInput {
  file_id?: string;
  folder_id?: string;
  permission?: "view" | "download";
  password?: string;
  expires_days?: number;
  max_downloads?: number | null;
}

/** A file as it appears inside a public share response (a trimmed FileItem). */
export interface SharedFile {
  id: string;
  name: string;
  size_bytes: number;
  kind: FileKind;
  status: FileStatus;
}

/**
 * GET /v1/shares/{token}, the public share landing payload.
 *
 * A share targets EITHER a file or a folder, never both. `preview_url`,
 * `poster_url` and `stream_url` are only populated for video, and `stream_url`
 * only when the link has no password, matching exactly what handleShareStream
 * will actually serve.
 */
export interface ShareView {
  token: string;
  permission: "view" | "download";
  has_password: boolean;
  owner_name: string;
  preview_seconds: number;
  preview_url: string;
  poster_url: string;
  stream_url?: string;
  file?: SharedFile;
  folder?: {
    id: string;
    name: string;
    subfolders: { id: string; name: string }[];
    files: SharedFile[];
  };
}

/**
 * GET /v1/me/storage: the server-side answer to "what is using my space".
 *
 * `used_bytes` stays the authoritative figure. The per-kind totals cover LIVE
 * files only, so they normally sum to less than used_bytes, with the difference
 * sitting in `trashed_bytes` (deleted but not yet purged, still charged).
 */
export interface StorageSummary {
  used_bytes: number;
  quota_bytes: number;
  total_bytes: number;
  total_files: number;
  by_kind: { kind: FileKind; bytes: number; files: number }[];
  trashed_bytes?: number;
  trashed_files?: number;
  backup_bytes?: number;
}

export interface DuplicateGroup {
  blob_sha256: string;
  size_bytes: number;
  copies: number;
}

export interface DuplicateReport {
  groups: DuplicateGroup[];
  reclaimable_bytes: number;
}

export interface AppNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  read: boolean;
  created_at: string;
}

export interface SessionInfo {
  id: string;
  user_agent: string | null;
  created_at: string;
  expires_at: string;
}

/** GET /v1/files/{id}/content?resolve=1 and friends. */
export interface ResolvedUrl {
  url?: string;
  direct: boolean;
}

export interface SearchParams {
  q?: string;
  kind?: FileKind | "";
  from?: string;
  to?: string;
  min_size?: number;
  max_size?: number;
}

export type SortKey = "name" | "size" | "created";
export type SortOrder = "asc" | "desc";
export type ViewMode = "list" | "grid";
