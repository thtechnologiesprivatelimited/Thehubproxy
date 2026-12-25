import type {
  StorageAdapter,
  UploadTarget,
} from "../_base/storage-adapter";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const USERINFO = "https://www.googleapis.com/oauth2/v2/userinfo";

/**
 * `drive.file` grants access only to files this app creates — never the
 * seller's existing Drive.
 *
 * It is also the difference between a free integration and a recurring bill:
 * the broader `drive` scopes are "restricted" and force an annual CASA
 * security assessment. `drive.file` is non-sensitive, skips restricted-scope
 * verification entirely, and is all packing-proof storage needs.
 */
const SCOPES = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/userinfo.email",
];

const clientId = () => process.env.GOOGLE_DRIVE_CLIENT_ID || "";
const clientSecret = () => process.env.GOOGLE_DRIVE_CLIENT_SECRET || "";

async function ensureFolder(
  accessToken: string,
  name: string,
  parentId?: string
): Promise<string> {
  const q = [
    `name='${name.replace(/'/g, "\\'")}'`,
    "mimeType='application/vnd.google-apps.folder'",
    "trashed=false",
    parentId ? `'${parentId}' in parents` : null,
  ]
    .filter(Boolean)
    .join(" and ");

  const found = await fetch(
    `${DRIVE_FILES}?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (found.ok) {
    const data = (await found.json()) as { files?: Array<{ id: string }> };
    const existing = data.files?.[0]?.id;
    if (existing) return existing;
  }

  const created = await fetch(`${DRIVE_FILES}?fields=id`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name,
      mimeType: "application/vnd.google-apps.folder",
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  if (!created.ok) {
    throw new Error(`Drive folder create failed: ${await created.text()}`);
  }
  const data = (await created.json()) as { id: string };
  return data.id;
}

export const googleDriveAdapter: StorageAdapter = {
  provider: "google_drive",
  displayName: "Google Drive",
  scopes: SCOPES,

  getAuthUrl(redirectUri, state) {
    const params = new URLSearchParams({
      client_id: clientId(),
      redirect_uri: redirectUri,
      response_type: "code",
      scope: SCOPES.join(" "),
      // Both are required for Google to return a refresh token at all.
      access_type: "offline",
      prompt: "consent",
      state,
    });
    return `${AUTH_URL}?${params}`;
  },

  async exchangeCode(code, redirectUri) {
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId(),
        client_secret: clientSecret(),
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });
    if (!res.ok) {
      throw new Error(`Google token exchange failed: ${await res.text()}`);
    }

    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };
    if (!data.refresh_token) {
      throw new Error(
        "Google did not return a refresh token. Remove Sellvio from your Google account permissions and connect again."
      );
    }

    const email = await googleDriveAdapter.getAccountEmail(data.access_token);
    return {
      refreshToken: data.refresh_token,
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
      accountEmail: email ?? undefined,
    };
  },

  async refreshAccessToken(creds) {
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: creds.refreshToken,
        client_id: clientId(),
        client_secret: clientSecret(),
        grant_type: "refresh_token",
      }),
    });
    if (!res.ok) {
      throw new Error(`Google token refresh failed: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      access_token: string;
      expires_in: number;
    };
    return {
      ...creds,
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    };
  },

  async getAccountEmail(accessToken) {
    const res = await fetch(USERINFO, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { email?: string };
    return data.email ?? null;
  },

  async createUpload(creds, args): Promise<UploadTarget> {
    const accessToken = creds.accessToken;
    if (!accessToken) throw new Error("No access token");

    // SELLVIO/2026-08-20/ORD_amazon.mp4 -> nested folders, then the file.
    const segments = args.path.split("/");
    const fileName = segments.pop()!;
    let parentId = creds.rootFolderId;
    for (const segment of segments) {
      parentId = await ensureFolder(accessToken, segment, parentId);
    }

    const res = await fetch(`${DRIVE_UPLOAD}?uploadType=resumable&fields=id`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "X-Upload-Content-Type": args.mimeType,
        "X-Upload-Content-Length": String(args.sizeBytes),
      },
      body: JSON.stringify({
        name: fileName,
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`Drive upload init failed: ${await res.text()}`);
    }

    const uploadUrl = res.headers.get("location");
    if (!uploadUrl) throw new Error("Drive did not return an upload URL");

    return {
      uploadUrl,
      method: "PUT",
      headers: { "Content-Type": args.mimeType },
      path: args.path,
    };
  },

  async getPlaybackUrl(creds, fileId) {
    // Resolved on demand and never stored: a saved link outlives its
    // usefulness and leaks access.
    const res = await fetch(
      `${DRIVE_FILES}/${fileId}?fields=webContentLink,webViewLink`,
      { headers: { Authorization: `Bearer ${creds.accessToken}` } }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      webContentLink?: string;
      webViewLink?: string;
    };
    return data.webContentLink ?? data.webViewLink ?? null;
  },

  async deleteFile(creds, fileId) {
    const res = await fetch(`${DRIVE_FILES}/${fileId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${creds.accessToken}` },
    });
    // Already gone counts as deleted for retention purposes.
    return res.ok || res.status === 404;
  },
};
