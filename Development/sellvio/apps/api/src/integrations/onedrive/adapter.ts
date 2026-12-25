import type {
  StorageAdapter,
  UploadTarget,
} from "../_base/storage-adapter";

const AUTH_BASE = "https://login.microsoftonline.com/common/oauth2/v2.0";
const GRAPH = "https://graph.microsoft.com/v1.0";

/**
 * `Files.ReadWrite.AppFolder` confines Sellvio to its own app folder inside the
 * seller's OneDrive — the Microsoft equivalent of Google's `drive.file`, and
 * chosen for the same reason: this feature has no business seeing the rest of
 * someone's storage.
 *
 * `offline_access` is what makes a refresh token available at all.
 */
const SCOPES = [
  "Files.ReadWrite.AppFolder",
  "User.Read",
  "offline_access",
];

const clientId = () => process.env.ONEDRIVE_CLIENT_ID || "";
const clientSecret = () => process.env.ONEDRIVE_CLIENT_SECRET || "";

export const oneDriveAdapter: StorageAdapter = {
  provider: "onedrive",
  displayName: "OneDrive",
  scopes: SCOPES,

  getAuthUrl(redirectUri, state) {
    const params = new URLSearchParams({
      client_id: clientId(),
      redirect_uri: redirectUri,
      response_type: "code",
      response_mode: "query",
      scope: SCOPES.join(" "),
      state,
    });
    return `${AUTH_BASE}/authorize?${params}`;
  },

  async exchangeCode(code, redirectUri) {
    const res = await fetch(`${AUTH_BASE}/token`, {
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
      throw new Error(`Microsoft token exchange failed: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };
    if (!data.refresh_token) {
      throw new Error(
        "Microsoft did not return a refresh token. The app registration is missing the offline_access scope."
      );
    }

    const email = await oneDriveAdapter.getAccountEmail(data.access_token);
    return {
      refreshToken: data.refresh_token,
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
      accountEmail: email ?? undefined,
    };
  },

  async refreshAccessToken(creds) {
    const res = await fetch(`${AUTH_BASE}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: creds.refreshToken,
        client_id: clientId(),
        client_secret: clientSecret(),
        grant_type: "refresh_token",
        scope: SCOPES.join(" "),
      }),
    });
    if (!res.ok) {
      throw new Error(`Microsoft token refresh failed: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };
    return {
      ...creds,
      // Microsoft rotates refresh tokens; keeping the old one breaks the next
      // refresh silently, days later.
      refreshToken: data.refresh_token ?? creds.refreshToken,
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    };
  },

  async getAccountEmail(accessToken) {
    const res = await fetch(`${GRAPH}/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      mail?: string;
      userPrincipalName?: string;
    };
    return data.mail ?? data.userPrincipalName ?? null;
  },

  async createUpload(creds, args): Promise<UploadTarget> {
    if (!creds.accessToken) throw new Error("No access token");

    // Graph creates the folder chain implicitly from the path, so there is no
    // folder-walk here — unlike Drive, which needs each level created.
    const res = await fetch(
      `${GRAPH}/me/drive/special/approot:/${encodeURI(args.path)}:/createUploadSession`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          item: { "@microsoft.graph.conflictBehavior": "replace" },
        }),
      }
    );
    if (!res.ok) {
      throw new Error(`OneDrive upload session failed: ${await res.text()}`);
    }
    const data = (await res.json()) as { uploadUrl?: string };
    if (!data.uploadUrl) {
      throw new Error("OneDrive did not return an upload URL");
    }

    return {
      uploadUrl: data.uploadUrl,
      method: "PUT",
      headers: { "Content-Type": args.mimeType },
      path: args.path,
    };
  },

  async getPlaybackUrl(creds, fileId) {
    const res = await fetch(`${GRAPH}/me/drive/items/${fileId}`, {
      headers: { Authorization: `Bearer ${creds.accessToken}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      "@microsoft.graph.downloadUrl"?: string;
      webUrl?: string;
    };
    return data["@microsoft.graph.downloadUrl"] ?? data.webUrl ?? null;
  },

  async deleteFile(creds, fileId) {
    const res = await fetch(`${GRAPH}/me/drive/items/${fileId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${creds.accessToken}` },
    });
    return res.ok || res.status === 404;
  },
};
