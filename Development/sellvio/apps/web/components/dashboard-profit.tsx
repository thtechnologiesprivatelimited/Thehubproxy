"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Loader2 } from "lucide-react";
import { apiCall } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";

type Profit = {
  revenue: number;
  cogs: number;
  fees: number;
  netProfit: number;
  netMargin: number;
  costCoverage: number;
};

/**
 * Last 30 days of profit, on the first screen.
 *
 * The full report lives on Analytics, but "what did I actually make" is the
 * question a seller opens the app with — putting it two clicks away meant it
 * mostly went unasked.
 */
export function DashboardProfit() {
  const [data, setData] = useState<Profit | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const to = new Date();
      const from = new Date(to.getTime() - 30 * 86_400_000);
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({ from: from.toISOString(), to: to.toISOString() })
      );
      setData(await apiCall<Profit>(`analytics.profit?${params}`));
    } catch {
      setData(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <div className="mt-4 flex h-24 items-center justify-center rounded-lg border border-border bg-card">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!data || data.revenue === 0) return null;

  const negative = data.netProfit < 0;

  return (
    <div className="mt-4 rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-[13px] font-semibold">Profit — last 30 days</h2>
        <Link
          href="/analytics"
          className="flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline"
        >
          Full report
          <ArrowRight className="h-3 w-3" />
        </Link>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div>
          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Revenue
          </div>
          <div className="mt-1 text-lg font-bold tabular-nums tracking-[-0.5px]">
            {formatCurrency(data.revenue)}
          </div>
        </div>
        <div>
          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Cost of goods
          </div>
          <div className="mt-1 text-lg font-bold tabular-nums tracking-[-0.5px]">
            {formatCurrency(data.cogs)}
          </div>
        </div>
        <div>
          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Channel fees
          </div>
          <div className="mt-1 text-lg font-bold tabular-nums tracking-[-0.5px]">
            {formatCurrency(data.fees)}
          </div>
        </div>
        <div>
          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Net profit
          </div>
          <div
            className={`mt-1 text-lg font-bold tabular-nums tracking-[-0.5px] ${
              negative ? "text-red-600" : "text-emerald-600"
            }`}
          >
            {formatCurrency(data.netProfit)}
            <span className="ml-1.5 text-[11px] font-medium text-muted-foreground">
              {data.netMargin}%
            </span>
          </div>
        </div>
      </div>

      {data.costCoverage < 100 && (
        <p className="mt-3 border-t border-border pt-2 text-[10px] text-amber-700 dark:text-amber-500">
          Cost is known for {data.costCoverage}% of what you sold, so net profit
          here reads higher than it really is.
        </p>
      )}
    </div>
  );
}
