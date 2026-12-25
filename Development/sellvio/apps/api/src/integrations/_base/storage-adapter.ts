/**
 * Seller-owned cloud storage.
 *
 * Packing videos never touch our servers. The device uploads straight to the
 * seller's own Drive or OneDrive using a short-lived URL minted here, and we
 * keep only the file ID. That is what makes the feature free to run: no
 * storage, no egress, and no "temporary" buffering that quietly becomes
 * permanent.
 *
 * Every provider is asked for the narrowest possible scope — access to files
 * the app itself created, never the seller's whole drive. Beyond being the
 * right default, Google's broader Drive scopes drag an app into a CASA
 * security assessment that repeats annually and costs real money, for
 * capability this feature never uses.
 */

export type StorageProvider = "google_drive" | "onedrive";

export interface StorageCredentials {
  refreshToken: string;
  accessToken?: string;
  /** Epoch ms. */
  expiresAt?: number;
  accountEmail?: string;
  /** Provider-side folder the app writes into, created on first use. */
  rootFolderId?: string;
  [key: string]: string | number | undefined;
}

export interface UploadTarget {
  /** URL the *device* PUTs bytes to. Never proxied through us. */
  uploadUrl: string;
  /** Headers the device must send, if any. */
  headers?: Record<string, string>;
  /** Provider file ID, when known before upload; otherwise read from the response. */
  fileId?: string;
  /** Where this will land, for display. */
  path: string;
  method: "PUT" | "POST";
}

export interface StorageAdapter {
  readonly provider: StorageProvider;
  readonly displayName: string;

  /** Scopes requested at consent. Kept narrow deliberately. */
  readonly scopes: string[];

  /** Step 1 of OAuth: where to send the seller. */
  getAuthUrl(redirectUri: string, state: string): string;

  /** Step 2: swap the code for tokens. */
  exchangeCode(
    code: string,
    redirectUri: string
  ): Promise<StorageCredentials>;

  /** Refresh lazily, on use — never on a schedule across all tenants. */
  refreshAccessToken(creds: StorageCredentials): Promise<StorageCredentials>;

  /** Whose account this is, for the settings screen. */
  getAccountEmail(accessToken: string): Promise<string | null>;

  /**
   * Mint a resumable upload URL for one clip.
   * `path` follows SELLVIO/{date}/{order}_{marketplace}.mp4.
   */
  createUpload(
    creds: StorageCredentials,
    args: { path: string; mimeType: string; sizeBytes: number }
  ): Promise<UploadTarget>;

  /** A link the dashboard can play. Resolved on demand, never stored. */
  getPlaybackUrl(
    creds: StorageCredentials,
    fileId: string
  ): Promise<string | null>;

  /** Remove a clip once its claim window has closed. */
  deleteFile(creds: StorageCredentials, fileId: string): Promise<boolean>;
}

/**
 * SELLVIO/2026-08-20/ORD-1234_amazon.webm
 *
 * The extension follows whatever the device could actually record: Android
 * Chrome gives WebM, Safari gives MP4, and forcing one of them produces a file
 * that will not play.
 */
export function capturePath(args: {
  orderNumber: string;
  marketplace: string;
  capturedAt: Date;
  extension: string;
}): string {
  const date = args.capturedAt.toISOString().slice(0, 10);
  const safe = (v: string) => v.replace(/[^A-Za-z0-9_-]/g, "-");
  const ext = args.extension.replace(/[^a-z0-9]/gi, "").toLowerCase() || "webm";
  return `SELLVIO/${date}/${safe(args.orderNumber)}_${safe(args.marketplace)}.${ext}`;
}

/** True when the access token is missing or within a minute of expiring. */
export function needsRefresh(creds: StorageCredentials): boolean {
  if (!creds.accessToken) return true;
  if (!creds.expiresAt) return true;
  return creds.expiresAt - Date.now() < 60_000;
}
