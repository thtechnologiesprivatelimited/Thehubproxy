"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { IndianRupee, Loader2, Video } from "lucide-react";
import { apiCall } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";

type Row = {
  id: string;
  orderId: string;
  orderNumber: string;
  channel: string;
  reason: string;
  refunded: number;
  reimbursed: number;
  goodsBack: boolean;
  ageDays: number;
  evidenceCount: number;
  claimable: boolean;
};

/**
 * Money the marketplace took for a return whose goods never came back.
 *
 * The deduction and the missing stock lived on separate screens, so the loss
 * was invisible. This puts them together — it reports the gap, it does not
 * file anything: claims go through each marketplace's own portal.
 */
export function ReturnRecovery() {
  const [rows, setRows] = useState<Row[]>([]);
  const [exposure, setExposure] = useState(0);
  const [pending, setPending] = useState(0);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      p.set("input", JSON.stringify({ days: 90 }));
      const data = await apiCall(`returns.reconciliation?${p}`);
      setRows(data?.claimable ?? []);
      setExposure(data?.exposure ?? 0);
      setPending(data?.pending ?? 0);
    } catch {
      setRows([]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <div className="mb-6 flex h-20 items-center justify-center rounded-xl border border-border">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (rows.length === 0) return null;

  return (
    <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50/50 dark:border-amber-500/30 dark:bg-amber-500/5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-200 px-4 py-3 dark:border-amber-500/30">
        <IndianRupee className="h-4 w-4 text-amber-600" />
        <h2 className="text-sm font-semibold text-amber-900 dark:text-amber-400">
          {formatCurrency(exposure)} deducted for returns that never came back
        </h2>
        <span className="text-xs text-amber-700 dark:text-amber-500">
          {rows.length} return{rows.length === 1 ? "" : "s"}, last 90 days
          {pending > 0 && ` · ${pending} more still within the 14-day wait`}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="border-b border-amber-200 dark:border-amber-500/30">
              {["Order", "Channel", "Reason", "Age"].map((h) => (
                <th
                  key={h}
                  className="px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-amber-700 dark:text-amber-500"
                >
                  {h}
                </th>
              ))}
              <th className="px-4 py-2 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-amber-700 dark:text-amber-500">
                Deducted
              </th>
              <th className="px-4 py-2 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-amber-700 dark:text-amber-500">
                Evidence
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-amber-200 dark:divide-amber-500/30">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-2">
                  <Link
                    href={`/orders/${r.orderId}`}
                    className="text-[13px] font-medium text-amber-900 hover:underline dark:text-amber-400"
                  >
                    {r.orderNumber}
                  </Link>
                </td>
                <td className="px-4 py-2 text-[13px] capitalize text-amber-800 dark:text-amber-500">
                  {r.channel}
                </td>
                <td className="px-4 py-2 text-[13px] text-amber-800 dark:text-amber-500">
                  {r.reason.replace(/_/g, " ")}
                </td>
                <td className="px-4 py-2 text-xs tabular-nums text-amber-700 dark:text-amber-500">
                  {r.ageDays}d
                </td>
                <td className="px-4 py-2 text-right text-[13px] font-semibold tabular-nums text-amber-900 dark:text-amber-400">
                  {formatCurrency(r.refunded)}
                </td>
                <td className="px-4 py-2 text-right">
                  {r.evidenceCount > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-500">
                      <Video className="h-3 w-3" />
                      {r.evidenceCount}
                    </span>
                  ) : (
                    <span className="text-[11px] text-amber-700/70 dark:text-amber-500/70">
                      none
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="border-t border-amber-200 px-4 py-2 text-[10px] leading-relaxed text-amber-700 dark:border-amber-500/30 dark:text-amber-500">
        Raise these in the channel&apos;s own portal — Sellvio cannot file
        claims, and each marketplace runs its own deadline. Rows with a packing
        video attached are the ones worth arguing.
      </p>
    </div>
  );
}
