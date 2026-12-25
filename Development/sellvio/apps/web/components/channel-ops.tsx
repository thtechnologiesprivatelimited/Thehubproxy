"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Loader2,
  Timer,
  Webhook,
} from "lucide-react";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";

type Channel = {
  id: string;
  type: string;
  name: string | null;
  status: string;
  slaHours: number | null;
  externalAccountId: string | null;
};

type Health = {
  channelId: string;
  type: string;
  status: "healthy" | "error";
  error?: string;
};

type Stale = { channelId?: string; id?: string; gapMinutes: number | null };

type Sweep = {
  last:
    | { at: string; ok: true; tookMs: number; channels: number; orders: number }
    | { at: string; ok: false; error: string }
    | null;
  running: boolean;
};

/**
 * Operational controls for connected channels.
 *
 * Each of these existed in the API with nothing to reach it: webhook URLs that
 * no seller could see (so real-time order sync stayed off), an SLA nobody could
 * set, and a health check that ran for no one. A channel card reading
 * "connected" only ever meant the credentials worked.
 */
function timeAgo(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 24 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
}

export function ChannelOps() {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [health, setHealth] = useState<Health[]>([]);
  const [stale, setStale] = useState<Stale[]>([]);
  const [sweep, setSweep] = useState<Sweep | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [slaDraft, setSlaDraft] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [list, h, m, sw] = await Promise.all([
        // channels.list takes no input and returns a bare array.
        apiCall("channels.list"),
        apiCall("channels.healthCheck").catch(() => null),
        apiCall("channels.missedOrders").catch(() => null),
        apiCall("channels.sweepStatus").catch(() => null),
      ]);
      const rows: Channel[] = (list?.data ?? list ?? []).filter(
        (c: Channel) => c.status === "connected"
      );
      setChannels(rows);
      setHealth(Array.isArray(h) ? h : []);
      setStale(Array.isArray(m) ? m : []);
      setSweep(sw ?? null);
    } catch {
      setChannels([]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const saveSla = async (channelId: string) => {
    const hours = Number(slaDraft[channelId]);
    if (!Number.isFinite(hours) || hours < 1 || hours > 720) {
      showToast("Enter a dispatch window between 1 and 720 hours", "error");
      return;
    }
    setBusy(channelId);
    try {
      await apiCall("channels.setSlaHours", {
        method: "POST",
        body: JSON.stringify({ channelId, hours }),
      });
      showToast("Dispatch window saved", "success");
      load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not save", "error");
    }
    setBusy(null);
  };

  const getWebhook = async (channelId: string) => {
    setBusy(channelId);
    try {
      const res = await apiCall("channels.webhookUrl", {
        method: "POST",
        body: JSON.stringify({ channelId }),
      });
      const url = res?.url;
      if (!url) throw new Error("No URL returned");
      try {
        await navigator.clipboard.writeText(url);
        showToast("Webhook URL copied — paste it in the channel's panel", "success");
      } catch {
        window.prompt("Copy this webhook URL:", url);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not get URL", "error");
    }
    setBusy(null);
  };

  if (loading) {
    return (
      <div className="mt-8 flex h-24 items-center justify-center rounded-xl border border-border">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (channels.length === 0) return null;

  const staleIds = new Set(
    stale.map((s) => s.channelId ?? s.id).filter(Boolean) as string[]
  );

  return (
    <div className="mt-8 rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-4 py-3">
        <Activity className="h-4 w-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold">Channel operations</h2>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {sweep?.running
            ? "Sync running now"
            : sweep?.last
              ? sweep.last.ok
                ? `Last sync ${timeAgo(sweep.last.at)} · ${sweep.last.channels} channel(s), ${sweep.last.orders} new order(s)`
                : `Last sync ${timeAgo(sweep.last.at)} failed: ${sweep.last.error}`
              : "No sync has run since the last restart"}
        </span>
      </div>

      <ul className="divide-y divide-border">
        {channels.map((ch) => {
          const h = health.find((x) => x.channelId === ch.id);
          const isStale = staleIds.has(ch.id);
          return (
            <li key={ch.id} className="px-4 py-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="text-[13px] font-semibold capitalize">
                  {ch.name || ch.type}
                </span>
                {ch.externalAccountId && (
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {ch.externalAccountId}
                  </span>
                )}

                {h?.status === "healthy" && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600">
                    <CheckCircle2 className="h-3 w-3" />
                    Reachable
                  </span>
                )}
                {h?.status === "error" && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-red-600">
                    <AlertTriangle className="h-3 w-3" />
                    {h.error || "Not reachable"}
                  </span>
                )}
                {isStale && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-amber-600">
                    <AlertTriangle className="h-3 w-3" />
                    No sync in over an hour
                  </span>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <Timer className="h-3.5 w-3.5 text-muted-foreground" />
                  <label className="text-[11px] text-muted-foreground">
                    Dispatch within
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    inputMode="numeric"
                    value={slaDraft[ch.id] ?? ch.slaHours ?? ""}
                    placeholder="24"
                    onChange={(e) =>
                      setSlaDraft((d) => ({ ...d, [ch.id]: e.target.value }))
                    }
                    className="h-8 w-20 rounded-md border border-input bg-background px-2 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring"
                  />
                  <span className="text-[11px] text-muted-foreground">hours</span>
                  <button
                    type="button"
                    onClick={() => saveSla(ch.id)}
                    disabled={busy === ch.id}
                    className="inline-flex h-8 items-center rounded-md border border-border px-2.5 text-[11px] font-semibold transition-colors hover:bg-muted disabled:opacity-50"
                  >
                    Save
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => getWebhook(ch.id)}
                  disabled={busy === ch.id}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[11px] font-semibold transition-colors hover:bg-muted disabled:opacity-50"
                >
                  {busy === ch.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Webhook className="h-3 w-3" />
                  )}
                  Webhook URL
                  <Copy className="h-3 w-3 opacity-60" />
                </button>
              </div>

              <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
                The dispatch window is what you promised this channel, not a
                rule they enforce here — orders past it show as overdue.
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
