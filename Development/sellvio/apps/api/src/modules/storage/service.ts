import { and, eq } from "drizzle-orm";
import { storageConnections } from "@repo/db/schema";
import type { Database } from "@repo/db";
import { encryptCredentials, decryptCredentials } from "../../lib/encryption";
import {
  needsRefresh,
  type StorageAdapter,
  type StorageCredentials,
  type StorageProvider,
} from "../../integrations/_base/storage-adapter";

export const PROVIDERS: StorageProvider[] = ["google_drive", "onedrive"];

export async function getAdapter(
  provider: string
): Promise<StorageAdapter | null> {
  switch (provider) {
    case "google_drive": {
      const { googleDriveAdapter } = await import(
        "../../integrations/google-drive/adapter"
      );
      return googleDriveAdapter;
    }
    case "onedrive": {
      const { oneDriveAdapter } = await import(
        "../../integrations/onedrive/adapter"
      );
      return oneDriveAdapter;
    }
    default:
      return null;
  }
}

/** Whether a provider is configured on this deployment at all. */
export function isProviderConfigured(provider: StorageProvider): boolean {
  if (provider === "google_drive") {
    return Boolean(
      process.env.GOOGLE_DRIVE_CLIENT_ID && process.env.GOOGLE_DRIVE_CLIENT_SECRET
    );
  }
  return Boolean(
    process.env.ONEDRIVE_CLIENT_ID && process.env.ONEDRIVE_CLIENT_SECRET
  );
}

export type ResolvedConnection = {
  id: string;
  provider: StorageProvider;
  adapter: StorageAdapter;
  credentials: StorageCredentials;
};

/**
 * Load a usable connection for a tenant, refreshing the access token if it is
 * stale.
 *
 * Refresh happens lazily, here, on the way to doing actual work — never as a
 * scheduled sweep across every tenant, which would turn a free integration
 * into constant background API traffic for accounts nobody is using.
 */
export async function resolveConnection(
  db: Database,
  tenantId: string,
  provider?: StorageProvider
): Promise<ResolvedConnection | null> {
  const rows = await db
    .select()
    .from(storageConnections)
    .where(
      and(
        eq(storageConnections.tenantId, tenantId),
        eq(storageConnections.status, "connected")
      )
    );
  if (rows.length === 0) return null;

  const row =
    (provider && rows.find((r) => r.provider === provider)) ||
    rows.find((r) => r.isDefault) ||
    rows[0];
  if (!row) return null;

  const adapter = await getAdapter(row.provider);
  if (!adapter) return null;

  let credentials = decryptCredentials(
    row.credentials as Record<string, string>
  ) as unknown as StorageCredentials;

  if (needsRefresh(credentials)) {
    try {
      credentials = await adapter.refreshAccessToken(credentials);
      await db
        .update(storageConnections)
        .set({
          credentials: encryptCredentials(
            credentials as unknown as Record<string, string>
          ),
          status: "connected",
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(storageConnections.id, row.id));
    } catch (err) {
      // A revoked token is a state the seller has to fix, so record it
      // rather than failing silently on every future upload.
      await db
        .update(storageConnections)
        .set({
          status: "error",
          lastError: err instanceof Error ? err.message : "Token refresh failed",
          updatedAt: new Date(),
        })
        .where(eq(storageConnections.id, row.id));
      return null;
    }
  }

  return {
    id: row.id,
    provider: row.provider as StorageProvider,
    adapter,
    credentials,
  };
}

/** Persist a freshly authorised connection. First one connected becomes default. */
export async function saveConnection(
  db: Database,
  tenantId: string,
  provider: StorageProvider,
  credentials: StorageCredentials
): Promise<void> {
  const existing = await db
    .select({ id: storageConnections.id })
    .from(storageConnections)
    .where(eq(storageConnections.tenantId, tenantId));

  const encrypted = encryptCredentials(
    credentials as unknown as Record<string, string>
  );

  const current = await db
    .select({ id: storageConnections.id })
    .from(storageConnections)
    .where(
      and(
        eq(storageConnections.tenantId, tenantId),
        eq(storageConnections.provider, provider)
      )
    )
    .limit(1);

  if (current[0]) {
    await db
      .update(storageConnections)
      .set({
        credentials: encrypted,
        accountEmail: credentials.accountEmail ?? null,
        status: "connected",
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(storageConnections.id, current[0].id));
    return;
  }

  await db.insert(storageConnections).values({
    tenantId,
    provider,
    credentials: encrypted,
    accountEmail: credentials.accountEmail ?? null,
    isDefault: existing.length === 0,
    status: "connected",
  });
}
