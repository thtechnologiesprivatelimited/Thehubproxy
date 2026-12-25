"use client";

import { useCallback, useEffect, useState } from "react";
import { ClipboardList, Loader2, Printer, RefreshCw } from "lucide-react";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";

type PickItem = {
  sku: string | null;
  name: string;
  productId: string | null;
  quantity: number;
  orderCount: number;
};

export default function PickListPage() {
  const [items, setItems] = useState<PickItem[]>([]);
  const [orderCount, setOrderCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiCall("orders.pickList");
      setItems(data?.items ?? []);
      setOrderCount(data?.orderCount ?? 0);
    } catch {
      showToast("Could not load the pick list", "error");
      setItems([]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Ticking off is per-session and deliberately not saved: it tracks one walk
  // of the shelves, not the order's state. Marking an order packed happens on
  // the order itself.
  const toggle = (key: string) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const totalUnits = items.reduce((sum, i) => sum + i.quantity, 0);

  return (
    <div className="p-6">
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { background: #fff; }
        }
      `}</style>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <ClipboardList className="h-5 w-5" />
            Pick list
          </h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {orderCount} order{orderCount === 1 ? "" : "s"} waiting ·{" "}
            {totalUnits} unit{totalUnits === 1 ? "" : "s"} to pull ·{" "}
            {items.length} SKU{items.length === 1 ? "" : "s"}
          </p>
        </div>

        <div className="no-print flex items-center gap-2">
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-[13px] font-medium transition-colors hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </button>
        </div>
      </div>

      {loading ? (
        <div className="mt-8 flex h-40 items-center justify-center rounded-xl border border-border">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : items.length === 0 ? (
        <div className="mt-8 rounded-xl border border-border py-16 text-center">
          <ClipboardList className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium">Nothing to pick</p>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Confirmed orders show up here. Orders the channel has not confirmed
            yet are left out on purpose.
          </p>
        </div>
      ) : (
        <div className="mt-6 overflow-hidden rounded-xl border border-border">
          <table className="w-full">
            <thead className="border-b border-border bg-muted/40">
              <tr>
                <th className="no-print w-12 px-4 py-3" />
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  SKU
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Product
                </th>
                <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Pick
                </th>
                <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Orders
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((item, idx) => {
                const key = `${item.sku ?? ""}|${item.name}|${idx}`;
                const done = picked.has(key);
                return (
                  <tr
                    key={key}
                    className={done ? "bg-muted/40 text-muted-foreground" : ""}
                  >
                    <td className="no-print px-4 py-3">
                      <input
                        type="checkbox"
                        checked={done}
                        onChange={() => toggle(key)}
                        className="h-4 w-4 cursor-pointer rounded border-input"
                      />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {item.sku || "—"}
                    </td>
                    <td
                      className={`px-4 py-3 text-[13px] ${done ? "line-through" : ""}`}
                    >
                      {item.name}
                    </td>
                    <td className="px-4 py-3 text-right text-base font-bold tabular-nums">
                      {item.quantity}
                    </td>
                    <td className="px-4 py-3 text-right text-xs tabular-nums text-muted-foreground">
                      {item.orderCount}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
        Totals cover confirmed, processing and label-printed orders. Ticks are
        for this walk only and are not saved.
      </p>
    </div>
  );
}
