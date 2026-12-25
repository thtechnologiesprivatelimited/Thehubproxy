import { ALL_FILES_LIMIT } from "./limits";
import { tokens } from "./tokens";
import type {
  AppNotification,
  AuthResult,
  CreateShareInput,
  DuplicateReport,
  FileItem,
  Folder,
  Listing,
  Plan,
  ResolvedUrl,
  SearchParams,
  SessionInfo,
  ShareSummary,
  ShareView,
  StorageSummary,
  User,
} from "./types";

// Empty in development: requests go to the vite dev server, which proxies /v1
// to the real API. That keeps every browser request same-origin, so CORS never
// enters the picture and production config stays untouched.
export const BASE = import.meta.env.VITE_API_BASE ?? "";

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** Thrown when a session cannot be restored. Callers redirect to /login. */
export class SessionExpired extends ApiError {
  constructor() {
    super(401, "session_expired", "Your session has expired. Please sign in again.");
    this.name = "SessionExpired";
  }
}

const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
};

async function parseError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  };
  return new ApiError(
    res.status,
    body.error?.code ?? "error",
    body.error?.message ?? res.statusText ?? "Something went wrong.",
  );
}

// ── Refresh, single-flighted ────────────────────────────────────────────────
// Several queries can 401 at once on a stale access token. Without this guard
// each one would post its own refresh, and since the server ROTATES refresh
// tokens (the presented one is revoked immediately) the second request would
// arrive with a token that no longer exists and sign the user out.
let refreshing: Promise<boolean> | null = null;

function doRefresh(): Promise<boolean> {
  const rt = tokens.refresh;
  if (!rt) return Promise.resolve(false);
  return fetch(`${BASE}/v1/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: rt }),
  })
    .then(async (res) => {
      if (!res.ok) {
        tokens.clear();
        return false;
      }
      const auth = (await res.json()) as AuthResult;
      tokens.set(auth.access_token, auth.refresh_token, auth.expires_in);
      return true;
    })
    .catch(() => false);
}

export function refreshSession(): Promise<boolean> {
  refreshing ??= doRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  /** Skip the bearer header and the refresh dance (used by the auth calls). */
  anonymous?: boolean;
  /** Internal: prevents an infinite refresh loop. */
  retried?: boolean;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { body, anonymous, retried, headers: extraHeaders, ...init } = opts;
  const headers = new Headers(extraHeaders);

  if (!anonymous) {
    // Refresh proactively when the access token is about to expire, so the
    // common case never pays for a 401 round-trip.
    if (tokens.accessNearlyExpired && tokens.restorable) await refreshSession();
    const token = tokens.access;
    if (token) headers.set("Authorization", `Bearer ${token}`);
  }

  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    payload = JSON.stringify(body);
  }

  const res = await fetch(`${BASE}${path}`, { ...init, headers, body: payload });

  if (res.status === 401 && !anonymous && !retried) {
    if (await refreshSession()) {
      return request<T>(path, { ...opts, retried: true });
    }
    tokens.clear();
    throw new SessionExpired();
  }
  if (res.status === 204) return undefined as T;
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

// ── Presigned URL resolution ────────────────────────────────────────────────
// A browser cannot put an Authorization header on a navigation, an <img src> or
// a <video src>. So anything that serves bytes is fetched in two steps: ask the
// API to resolve the file to a short-lived presigned R2 URL, then hand that URL
// to the browser. `?resolve=1` returns JSON rather than a 302 by design, because
// R2 rejects a presigned request that also carries a bearer token.
//
// Presigned GETs are valid for 6 hours (downloadPresignTTL in media_handlers.go).
// Cache well inside that so a grid of thumbnails is not N round-trips per scroll.
const RESOLVE_TTL_MS = 4 * 60 * 60 * 1000;
const resolveCache = new Map<string, { url: string; at: number }>();

export type MediaVariant = "content" | "stream" | "poster" | "thumb";

/**
 * Returns a directly-fetchable URL for a file's bytes, or null when the backend
 * cannot presign (local disk storage) and the caller must fall back to streaming
 * through the API with a bearer token.
 */
export async function resolveMedia(fileId: string, variant: MediaVariant = "content"): Promise<string | null> {
  const key = `${fileId}:${variant}`;
  const hit = resolveCache.get(key);
  if (hit && Date.now() - hit.at < RESOLVE_TTL_MS) return hit.url;

  const res = await request<ResolvedUrl>(`/v1/files/${fileId}/${variant}?resolve=1`);
  if (res.direct && res.url) {
    resolveCache.set(key, { url: res.url, at: Date.now() });
    return res.url;
  }
  return null;
}

export function forgetResolved(fileId: string) {
  for (const variant of ["content", "stream", "poster"]) {
    resolveCache.delete(`${fileId}:${variant}`);
  }
}

/**
 * Fetches bytes through the API with auth, for the cases where a presigned URL
 * is unavailable or unusable (small text previews, local-disk backends). Returns
 * an object URL the caller must revoke.
 */
export async function fetchAsObjectUrl(fileId: string, variant: MediaVariant = "content"): Promise<string> {
  if (tokens.accessNearlyExpired && tokens.restorable) await refreshSession();
  const res = await fetch(`${BASE}/v1/files/${fileId}/${variant}`, {
    headers: { Authorization: `Bearer ${tokens.access ?? ""}` },
  });
  if (!res.ok) throw await parseError(res);
  return URL.createObjectURL(await res.blob());
}

/** Reads the first [limit] bytes of a file as text, for the text/code preview. */
export async function fetchTextPreview(fileId: string, limit = 512 * 1024): Promise<string> {
  if (tokens.accessNearlyExpired && tokens.restorable) await refreshSession();
  const res = await fetch(`${BASE}/v1/files/${fileId}/content`, {
    headers: {
      Authorization: `Bearer ${tokens.access ?? ""}`,
      Range: `bytes=0-${limit - 1}`,
    },
  });
  if (!res.ok && res.status !== 206) throw await parseError(res);
  return await res.text();
}

// ── The API surface the web app uses ────────────────────────────────────────
// Deliberately storage-only. Chat, channels, stories, market and wallet
// endpoints exist on this API and are not represented here on purpose.
export const api = {
  // Auth
  register: (body: { email: string; password: string; display_name?: string; referral_code?: string }) =>
    request<AuthResult>("/v1/auth/register", { method: "POST", body, anonymous: true }),

  login: (email: string, password: string) =>
    request<AuthResult>("/v1/auth/login", { method: "POST", body: { email, password }, anonymous: true }),

  msg91Verify: (accessToken: string) =>
    request<AuthResult>("/v1/auth/msg91/verify", {
      method: "POST",
      body: { access_token: accessToken },
      anonymous: true,
    }),

  otpRequest: (phone: string) =>
    request<{ sent: boolean }>("/v1/auth/otp/request", { method: "POST", body: { phone }, anonymous: true }),

  otpVerify: (phone: string, code: string) =>
    request<AuthResult>("/v1/auth/otp/verify", { method: "POST", body: { phone, code }, anonymous: true }),

  logout: () =>
    request<void>("/v1/auth/logout", {
      method: "POST",
      body: { refresh_token: tokens.refresh ?? "" },
      anonymous: true,
    }),

  // Account
  me: () => request<User>("/v1/me"),

  /**
   * Server-computed storage breakdown. Newer than some deployments, so callers
   * must be ready for a 404 and fall back to totalling a file listing
   * themselves.
   */
  storage: () => request<StorageSummary>("/v1/me/storage"),
  updateMe: (body: { display_name?: string; username?: string; bio?: string; avatar_url?: string }) =>
    request<User>("/v1/me", { method: "PATCH", body }),
  changePassword: (current_password: string, new_password: string) =>
    request<void>("/v1/me/password", { method: "POST", body: { current_password, new_password } }),
  verifyEmail: (code: string) => request<User>("/v1/me/email/verify", { method: "POST", body: { code } }),
  resendEmailCode: () => request<void>("/v1/me/email/resend", { method: "POST" }),
  checkUsername: (u: string) =>
    request<{ available: boolean; valid: boolean; reason?: string }>(`/v1/users/check-username${qs({ u })}`),
  uploadAvatar: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return request<User>("/v1/me/avatar", { method: "POST", body: fd });
  },
  removeAvatar: () => request<User>("/v1/me/avatar/remove", { method: "POST" }),
  sessions: () => request<{ sessions: SessionInfo[] }>("/v1/me/sessions").then((r) => r.sessions),
  revokeSession: (id: string) => request<void>(`/v1/me/sessions/${id}`, { method: "DELETE" }),
  revokeAllSessions: () => request<void>("/v1/me/sessions/revoke_all", { method: "POST" }),
  deleteAccount: () => request<void>("/v1/me", { method: "DELETE" }),

  // Browsing
  listFiles: (folderId?: string | null) =>
    request<Listing>(`/v1/files${qs({ folder: folderId ?? undefined })}`),
  recentFiles: (limit = 50) =>
    request<{ files: FileItem[] }>(`/v1/files/recent${qs({ limit })}`).then((r) => r.files),

  /**
   * Every live file the caller owns, newest first.
   *
   * There is no "list everything" endpoint, but /v1/files/recent is
   * `SELECT * FROM files WHERE owner_id = $1 AND deleted_at IS NULL ORDER BY
   * created_at DESC LIMIT $2` and its limit is an unclamped query parameter, so
   * a large enough limit IS the whole library. That is what makes an exact
   * storage breakdown possible without a new endpoint.
   *
   * The cost is real: this downloads one row per file. Callers should cache it
   * and check whether the result came back at exactly [limit], which means the
   * library is larger than we asked for and any total computed from it is a
   * floor rather than the truth.
   */
  allFiles: (limit = ALL_FILES_LIMIT) =>
    request<{ files: FileItem[] }>(`/v1/files/recent${qs({ limit })}`).then((r) => r.files),
  starredFiles: () => request<{ files: FileItem[] }>("/v1/files/starred").then((r) => r.files),
  vaultFiles: (limit = 500) =>
    request<{ files: FileItem[] }>(`/v1/files/media${qs({ limit })}`).then((r) => r.files),
  getFile: (id: string) => request<FileItem>(`/v1/files/${id}`),
  search: (p: SearchParams) =>
    request<{ files: FileItem[] }>(
      `/v1/files/search${qs({
        q: p.q,
        kind: p.kind,
        from: p.from,
        to: p.to,
        min_size: p.min_size,
        max_size: p.max_size,
      })}`,
    ).then((r) => r.files),
  duplicates: () => request<DuplicateReport>("/v1/files/duplicates"),

  // File operations
  rename: (id: string, name: string) => request<FileItem>(`/v1/files/${id}`, { method: "PATCH", body: { name } }),
  move: (id: string, folderId: string | null) =>
    request<FileItem>(`/v1/files/${id}`, {
      method: "PATCH",
      body: folderId ? { folder_id: folderId } : { to_root: true },
    }),
  copy: (id: string) => request<FileItem>(`/v1/files/${id}/copy`, { method: "POST" }),
  star: (id: string, starred: boolean) =>
    request<{ starred: boolean }>(`/v1/files/${id}/star`, { method: "PATCH", body: { starred } }),
  trashFile: (id: string) => request<void>(`/v1/files/${id}`, { method: "DELETE" }),
  deleteForever: (id: string) => request<void>(`/v1/files/${id}?permanent=1`, { method: "DELETE" }),
  restoreFile: (id: string) => request<void>(`/v1/files/${id}/restore`, { method: "POST" }),
  removeFromBackup: (id: string) => request<void>(`/v1/files/${id}/backup`, { method: "DELETE" }),

  // Folders
  listFolders: (parentId?: string | null) =>
    request<{ folders: Folder[] }>(`/v1/folders${qs({ parent: parentId ?? undefined })}`).then((r) => r.folders),
  createFolder: (name: string, parent_id?: string | null) =>
    request<Folder>("/v1/folders", { method: "POST", body: { name, parent_id: parent_id ?? null } }),
  renameFolder: (id: string, name: string) =>
    request<Folder>(`/v1/folders/${id}`, { method: "PATCH", body: { name } }),
  moveFolder: (id: string, parentId: string | null) =>
    request<Folder>(`/v1/folders/${id}`, {
      method: "PATCH",
      body: parentId ? { parent_id: parentId } : { to_root: true },
    }),
  deleteFolder: (id: string) => request<void>(`/v1/folders/${id}`, { method: "DELETE" }),
  restoreFolder: (id: string) => request<void>(`/v1/folders/${id}/restore`, { method: "POST" }),

  // Recycle bin
  trash: () => request<{ files: FileItem[]; folders: Folder[] }>("/v1/files/trash"),
  emptyTrash: () => request<{ purged: number }>("/v1/files/trash/empty", { method: "POST" }),

  // Sharing
  /**
   * The public share landing. Anonymous on purpose: the endpoint needs no
   * session, and sending a bearer would make a signed-out visitor's first view
   * attempt a pointless token refresh.
   *
   * Viewing increments the owner's view_count server-side, so do not call this
   * speculatively.
   */
  getShare: (token: string) => request<ShareView>(`/v1/shares/${token}`, { anonymous: true }),

  /**
   * "Save to my ByteBox": the growth loop. Copies a shared file into the
   * caller's account by bumping the blob refcount, so no bytes move, but the
   * logical size is charged against their quota.
   *
   * File shares only. GetShareView inner-joins `files`, so a folder share has no
   * row to resolve and this returns 404 for one.
   */
  saveShare: (token: string, password?: string) =>
    request<{ saved: boolean; file: FileItem }>(`/v1/shares/${token}/save`, {
      method: "POST",
      body: { password: password ?? "" },
    }),

  listShares: () => request<{ shares: ShareSummary[] }>("/v1/shares").then((r) => r.shares),
  createShare: (body: CreateShareInput) =>
    request<{ token: string; url: string }>("/v1/shares", { method: "POST", body }),
  revokeShare: (token: string) => request<void>(`/v1/shares/${token}`, { method: "DELETE" }),

  // Notifications
  notifications: (limit = 50) =>
    request<{ notifications: AppNotification[]; unread: number }>(`/v1/notifications${qs({ limit })}`),
  unreadCount: () => request<{ unread: number }>("/v1/notifications/unread").then((r) => r.unread),
  markNotificationRead: (id: string) => request<void>(`/v1/notifications/${id}/read`, { method: "PATCH" }),
  markAllNotificationsRead: () => request<void>("/v1/notifications/read_all", { method: "POST" }),
  deleteNotification: (id: string) => request<void>(`/v1/notifications/${id}`, { method: "DELETE" }),
  clearNotifications: () => request<void>("/v1/notifications", { method: "DELETE" }),

  // Meta
  plans: () => request<{ plans: Plan[] }>("/v1/plans").then((r) => r.plans),

  // Uploads
  presign: (body: { sha256: string; size_bytes: number; name: string; folder_id?: string | null }) =>
    request<{
      exists?: boolean;
      instant?: boolean;
      file?: FileItem;
      upload_required?: boolean;
      use_direct?: boolean;
      put_url?: string;
      key?: string;
    }>("/v1/uploads/presign", { method: "POST", body }),

  commitUpload: (body: { sha256: string; size_bytes: number; name: string; folder_id?: string | null }) =>
    request<{ file: FileItem; deduped: boolean }>("/v1/uploads/commit", { method: "POST", body }),
};

export { request };
