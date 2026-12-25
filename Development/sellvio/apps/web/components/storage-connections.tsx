"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Loader2,
  HardDrive,
  CheckCircle2,
  AlertTriangle,
  Star,
} from "lucide-react";
import { apiCall, getApiUrl } from "@/lib/api";
import { showToast } from "@/lib/toast";

type Connection = {
  id: string;
  provider: string;
  accountEmail: string | null;
  isDefault: boolean;
  status: string;
  lastError: string | null;
  connectedAt: string;
};

type Available = {
  provider: string;
  displayName: string;
  configured: boolean;
  scopes: string[];
};

/**
 * Packing videos are stored in the seller's own cloud account, never ours.
 * This screen is where they attach one.
 */
export function StorageConnections() {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [available, setAvailable] = useState<Available[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await apiCall<{
        connections: Connection[];
        available: Available[];
      }>("storage.list");
      setConnections(data?.connections ?? []);
      setAvailable(data?.available ?? []);
    } catch {
      showToast("Could not load storage connections", "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();

    // The OAuth round trip comes back here with a query flag.
    const params = new URLSearchParams(window.location.search);
    const result = params.get("storage");
    if (result === "connected") showToast("Storage connected", "success");
    else if (result === "cancelled") showToast("Connection cancelled", "info");
    else if (result === "failed") showToast("Could not connect storage", "error");
    if (result) {
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [load]);

  const connect = (provider: string) => {
    // Through the web-origin proxy: the session cookie lives here, not on the
    // API host.
    window.location.href = `${getApiUrl()}/api/integrations/storage/${provider}/auth`;
  };

  const act = async (
    path: "storage.setDefault" | "storage.disconnect",
    provider: string,
    okMessage: string
  ) => {
    setBusy(provider);
    try {
      await apiCall(path, {
        method: "POST",
        body: JSON.stringify({ provider }),
      });
      showToast(okMessage, "success");
      await load();
    } catch {
      showToast("That did not work", "error");
    } finally {
      setBusy("");
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading storage...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-foreground">
          Packing video storage
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Packing videos are saved to your own cloud account, not ours. Sellvio
          only stores a link. We ask for access to the files we create and
          nothing else in your drive.
        </p>
      </div>

      <div className="space-y-3">
        {available.map((provider) => {
          const conn = connections.find((c) => c.provider === provider.provider);
          const isBusy = busy === provider.provider;

          return (
            <div
              key={provider.provider}
              className="rounded-lg border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                    <HardDrive className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium text-foreground">
                        {provider.displayName}
                      </p>
                      {conn?.isDefault && (
                        <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                          <Star className="h-2.5 w-2.5" />
                          Default
                        </span>
                      )}
                    </div>

                    {conn ? (
                      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                        {conn.status === "connected" ? (
                          <CheckCircle2 className="h-3 w-3 text-green-600" />
                        ) : (
                          <AlertTriangle className="h-3 w-3 text-amber-600" />
                        )}
                        {conn.accountEmail ?? "Connected"}
                        {conn.status !== "connected" &&
                          " — reconnect needed"}
                      </p>
                    ) : provider.configured ? (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Not connected
                      </p>
                    ) : (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Not available yet
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {conn && !conn.isDefault && (
                    <button
                      disabled={isBusy}
                      onClick={() =>
                        act(
                          "storage.setDefault",
                          provider.provider,
                          `${provider.displayName} is now the default`
                        )
                      }
                      className="h-8 rounded-md border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                    >
                      Make default
                    </button>
                  )}
                  {conn ? (
                    <button
                      disabled={isBusy}
                      onClick={() =>
                        act(
                          "storage.disconnect",
                          provider.provider,
                          `${provider.displayName} disconnected`
                        )
                      }
                      className="h-8 rounded-md border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        "Disconnect"
                      )}
                    </button>
                  ) : (
                    <button
                      disabled={!provider.configured}
                      onClick={() => connect(provider.provider)}
                      title={
                        provider.configured
                          ? undefined
                          : "This provider is not set up on Sellvio yet"
                      }
                      className="h-8 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Connect
                    </button>
                  )}
                </div>
              </div>

              {conn?.lastError && (
                <p className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] text-amber-700 dark:text-amber-500">
                  {conn.lastError}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {connections.length === 0 && (
        <p className="text-xs text-muted-foreground">
          Disconnecting later never deletes videos already in your account —
          they are your files, in your drive.
        </p>
      )}
    </div>
  );
}
