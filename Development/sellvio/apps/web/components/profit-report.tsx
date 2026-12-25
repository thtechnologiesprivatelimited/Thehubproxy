"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, AlertTriangle, TrendingUp, Wand2 } from "lucide-react";
import { apiCall } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";
import { showToast } from "@/lib/toast";

type Profit = {
  revenue: number;
  cogs: number;
  grossProfit: number;
  grossMargin: number;
  fees: number;
  feesByKind: Array<{ kind: string; amount: number }>;
  netProfit: number;
  netMargin: number;
  orders: number;
  costCoverage: number;
  itemsMissingCost: number;
  returnedCogs: number;
  returnedOrders: number;
};

const RANGES = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "12 months" },
];

const KIND_LABEL: Record<string, string> = {
  commission: "Commission",
  shipping: "Shipping",
  tax_withheld: "TDS / TCS",
  tax: "Tax",
  penalty: "Penalties",
  other: "Unidentified",
};

export function ProfitReport() {
  const [days, setDays] = useState(30);
  const [backfilling, setBackfilling] = useState(false);
  const [data, setData] = useState<Profit | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const to = new Date();
      const from = new Date(to.getTime() - days * 86_400_000);
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({ from: from.toISOString(), to: to.toISOString() })
      );
      setData(await apiCall<Profit>(`analytics.profit?${params}`));
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [days]);

  const backfill = async () => {
    setBackfilling(true);
    try {
      const res = await apiCall("analytics.backfillCosts", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const filled = res?.json?.filled ?? 0;
      const stillMissing = res?.json?.stillMissing ?? 0;
      showToast(
        filled
          ? `Estimated cost for ${filled} line item(s)` +
              (stillMissing
                ? `. ${stillMissing} still have none — set a cost price on those products.`
                : "")
          : "Nothing to fill — those products have no cost price set either",
        "success"
      );
      load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Backfill failed", "error");
    }
    setBackfilling(false);
  };

  useEffect(() => {
    void load();
  }, [load]);

  const rows = data
    ? [
        { label: "Revenue", value: data.revenue, note: `${data.orders} delivered orders` },
        { label: "Cost of goods", value: -data.cogs, note: "What the stock cost you" },
        { label: "Gross profit", value: data.grossProfit, note: `${data.grossMargin}% margin`, strong: true },
        { label: "Marketplace and shipping fees", value: -data.fees, note: "From settlement reports" },
        { label: "Net profit", value: data.netProfit, note: `${data.netMargin}% margin`, strong: true },
      ]
    : [];

  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
            Profit
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Based on delivered orders. An order that came back never earned
            anything, so it is not counted as revenue.
          </p>
        </div>
        <div className="flex gap-1">
          {RANGES.map((r) => (
            <button
              key={r.days}
              onClick={() => setDays(r.days)}
              className={`h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors ${
                days === r.days
                  ? "bg-primary text-primary-foreground"
                  : "border border-border text-muted-foreground hover:bg-muted"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Working it out...
        </div>
      ) : !data ? (
        <p className="py-10 text-sm text-muted-foreground">
          Could not load the profit report.
        </p>
      ) : (
        <>
          <div className="mt-5 space-y-2">
            {rows.map((r) => (
              <div
                key={r.label}
                className={`flex items-baseline justify-between gap-4 ${
                  r.strong ? "border-t border-border pt-2" : ""
                }`}
              >
                <div>
                  <p className={`text-sm ${r.strong ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                    {r.label}
                  </p>
                  <p className="text-[10px] text-muted-foreground">{r.note}</p>
                </div>
                <span
                  className={`tabular-nums ${
                    r.strong ? "text-base font-semibold" : "text-sm"
                  } ${r.value < 0 ? "text-muted-foreground" : "text-foreground"}`}
                >
                  {r.value < 0 ? "−" : ""}
                  {formatCurrency(Math.abs(r.value))}
                </span>
              </div>
            ))}
          </div>

          {data.feesByKind.length > 0 && (
            <div className="mt-4 rounded-lg border border-border p-3">
              <p className="mb-2 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Where the fees went
              </p>
              {data.feesByKind.map((f) => (
                <div key={f.kind} className="flex justify-between text-xs">
                  <span className="text-muted-foreground">
                    {KIND_LABEL[f.kind] ?? f.kind}
                  </span>
                  <span className="tabular-nums text-foreground">
                    {formatCurrency(f.amount)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {data.returnedOrders > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              Separately, {formatCurrency(data.returnedCogs)} of stock came back
              across {data.returnedOrders} order
              {data.returnedOrders === 1 ? "" : "s"} in this period. That is a
              loss, not a cost of sale, so it is not in the figures above.
            </p>
          )}

          {data.costCoverage < 100 && (
            <div className="mt-4 rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
              <div className="flex gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <p className="text-xs text-amber-700 dark:text-amber-500">
                  Cost is known for {data.costCoverage}% of what you sold
                  {data.itemsMissingCost > 0 &&
                    ` (${data.itemsMissingCost} line items have none)`}
                  . Items with no cost count as free, so the profit above is
                  higher than the truth — not lower.
                </p>
              </div>
              <button
                type="button"
                onClick={backfill}
                disabled={backfilling}
                className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-md border border-amber-500/40 bg-background px-3 text-[11px] font-semibold text-amber-800 transition-colors hover:bg-amber-500/10 disabled:opacity-50 dark:text-amber-400"
              >
                {backfilling ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Wand2 className="h-3 w-3" />
                )}
                Fill from today&apos;s cost prices
              </button>
              <p className="mt-1.5 text-[10px] text-amber-700/80 dark:text-amber-500/80">
                Uses each product&apos;s current cost price for past orders. An
                estimate — accurate only if your costs have not moved.
              </p>
            </div>
          )}

          <p className="mt-4 border-t border-border pt-3 text-[10px] leading-relaxed text-muted-foreground">
            Net profit here is net of marketplace and shipping costs only. Ad
            spend, packaging, staff and rent are not included, so this is not
            your take-home.
          </p>
        </>
      )}
    </div>
  );
}
