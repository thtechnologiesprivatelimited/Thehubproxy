"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ShieldAlert,
  Loader2,
  Truck,
  Phone,
  EyeOff,
  Ban,
  Check,
} from "lucide-react";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";
import { formatCurrency } from "@/lib/utils";

type Row = {
  check: {
    id: string;
    orderId: string;
    riskLevel: "low" | "medium" | "high";
    riskScore: number;
    riskReasons: string | null;
    sellerAction: string | null;
    sellerNote: string | null;
    reviewedAt: string | null;
  };
  orderNumber: string;
  customerName: string;
  totalAmount: string;
  orderChannel: string;
  orderStatus: string;
};

/**
 * Marketplaces fix the payment method and penalise seller cancellation, so on
 * those orders the only real levers are to ship, to call the buyer first, or
 * to cancel in the marketplace's own panel. Sellvio records which — it never
 * cancels anything itself.
 */
const OWN_STORE = new Set(["shopify", "woocommerce", "offline", "custom"]);

const ACTIONS = [
  { key: "shipping", label: "Shipping it", icon: Truck },
  { key: "verified_by_phone", label: "Called the buyer", icon: Phone },
  { key: "dismissed", label: "Not a concern", icon: EyeOff },
  { key: "cancelled_on_channel", label: "Cancelled on the channel", icon: Ban },
] as const;

const RISK = {
  high: { label: "High", cls: "bg-red-500/10 text-red-700 dark:text-red-400" },
  medium: { label: "Medium", cls: "bg-amber-500/10 text-amber-700 dark:text-amber-500" },
  low: { label: "Low", cls: "bg-muted text-muted-foreground" },
};

export default function CodPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [outstanding, setOutstanding] = useState(true);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({
          page: 1,
          pageSize: 50,
          ...(outstanding ? { pendingReview: true } : {}),
        })
      );
      const data = await apiCall<{ data?: Row[] } | Row[]>(
        `cod.fraudChecks?${params}`
      );
      setRows(Array.isArray(data) ? data : (data?.data ?? []));
    } catch {
      showToast("Could not load COD flags", "error");
    } finally {
      setLoading(false);
    }
  }, [outstanding]);

  useEffect(() => {
    void load();
  }, [load]);

  const record = async (checkId: string, action: string) => {
    setBusy(checkId);
    try {
      await apiCall("cod.recordAction", {
        method: "POST",
        body: JSON.stringify({ checkId, action }),
      });
      showToast("Noted", "success");
      await load();
    } catch {
      showToast("Could not save that", "error");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground">COD risk</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Cash on delivery orders worth a second look, based on what these
          buyers, pincodes and couriers have done with your own orders before.
          Sellvio flags them and records what you decided — it never cancels
          anything.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {[
          { v: true, label: "Needs a decision" },
          { v: false, label: "All flagged orders" },
        ].map((f) => (
          <button
            key={String(f.v)}
            onClick={() => setOutstanding(f.v)}
            className={`h-8 rounded-lg px-3 text-xs font-medium transition-colors ${
              outstanding === f.v
                ? "bg-primary text-primary-foreground"
                : "border border-border bg-card text-muted-foreground hover:bg-muted"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <ShieldAlert className="h-5 w-5 text-muted-foreground" />
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">
                Nothing flagged
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                COD orders are scored as they arrive. Anything unusual will
                appear here.
              </p>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {rows.map((r) => {
              const risk = RISK[r.check.riskLevel] ?? RISK.low;
              const isOwnStore = OWN_STORE.has(r.orderChannel);
              return (
                <div key={r.check.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-medium text-foreground">
                          #{r.orderNumber}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${risk.cls}`}
                        >
                          {risk.label} · {r.check.riskScore}
                        </span>
                        <span className="text-[11px] capitalize text-muted-foreground">
                          {r.orderChannel}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {r.customerName} · {formatCurrency(Number(r.totalAmount))}
                      </p>
                      {r.check.riskReasons && (
                        <p className="mt-1.5 text-xs text-foreground">
                          {r.check.riskReasons}
                        </p>
                      )}
                    </div>

                    {r.check.sellerAction ? (
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Check className="h-3.5 w-3.5 text-green-600" />
                        {ACTIONS.find((a) => a.key === r.check.sellerAction)
                          ?.label ?? r.check.sellerAction}
                      </span>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {ACTIONS.map((a) => {
                          // Cancelling is the marketplace's own action, taken
                          // in their panel — offering it here would imply
                          // Sellvio can do it, and it cannot.
                          if (a.key === "cancelled_on_channel" && isOwnStore)
                            return null;
                          const Icon = a.icon;
                          return (
                            <button
                              key={a.key}
                              disabled={busy === r.check.id}
                              onClick={() => void record(r.check.id, a.key)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                            >
                              <Icon className="h-3 w-3" />
                              {a.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {!r.check.sellerAction && !isOwnStore && (
                    <p className="mt-2 text-[11px] text-muted-foreground">
                      This is a marketplace order — the payment method is fixed
                      and cancelling counts against your seller metrics. Cancel
                      in their panel if you decide to, then note it here.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
