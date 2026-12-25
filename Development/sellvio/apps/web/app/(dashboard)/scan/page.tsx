"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ScanLine,
  PackagePlus,
  IndianRupee,
  Loader2,
  Trash2,
  Minus,
  Plus,
  AlertTriangle,
  Check,
} from "lucide-react";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";
import { formatCurrency } from "@/lib/utils";
import { CameraScanner } from "@/components/camera-scanner";

type Mode = "receive" | "sell" | "count";

type Line = {
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
  onHand: number | null;
};

type Warehouse = { id: string; name: string };

type VarianceLine = {
  productId: string;
  sku: string;
  name: string;
  expected: number;
  counted: number;
  difference: number;
};

/**
 * The two modes must never be mistaken for each other. Receiving adds stock,
 * selling removes it and takes money — confusing them at a busy counter is how
 * a seller's numbers get quietly destroyed, so each mode owns the whole screen.
 */
const MODES: Record<
  Mode,
  { label: string; hint: string; accent: string; ring: string; verb: string }
> = {
  receive: {
    label: "Receiving",
    hint: "Scan items arriving into stock",
    accent: "bg-emerald-600 text-white",
    ring: "ring-emerald-500/30 border-emerald-500/40",
    verb: "Add to stock",
  },
  sell: {
    label: "Counter sale",
    hint: "Scan items a customer is buying now",
    accent: "bg-indigo-600 text-white",
    ring: "ring-indigo-500/30 border-indigo-500/40",
    verb: "Complete sale",
  },
  count: {
    label: "Stocktake",
    hint: "Count what is physically on the shelf",
    accent: "bg-amber-600 text-white",
    ring: "ring-amber-500/30 border-amber-500/40",
    verb: "Check the count",
  },
};

export default function ScanPage() {
  const [mode, setMode] = useState<Mode>("receive");
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [buffer, setBuffer] = useState("");
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [payment, setPayment] = useState<"cash" | "upi" | "card" | "other">("cash");
  const [customerName, setCustomerName] = useState("");
  const [variance, setVariance] = useState<VarianceLine[] | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiCall<{ warehouses?: Warehouse[] } | Warehouse[]>(
          "warehouses.list"
        );
        const list = Array.isArray(data) ? data : (data?.warehouses ?? []);
        setWarehouses(list);
        if (list[0]) setWarehouseId(list[0].id);
      } catch {
        showToast("Could not load warehouses", "error");
      }
    })();
  }, []);

  // The scanner types into whatever has focus, so the field must never lose it.
  const keepFocus = useCallback(() => inputRef.current?.focus(), []);
  useEffect(() => {
    keepFocus();
    const t = setInterval(keepFocus, 1500);
    return () => clearInterval(t);
  }, [keepFocus, mode]);

  const addCode = useCallback(
    async (code: string) => {
      const trimmed = code.trim();
      if (!trimmed) return;
      setBusy(true);
      setUnknown(null);
      try {
        const params = new URLSearchParams();
        params.set("input", JSON.stringify({ code: trimmed, warehouseId }));
        const res = await apiCall<
          | { found: false; code: string }
          | {
              found: true;
              product: { id: string; sku: string; name: string; price: string };
              onHand: number | null;
            }
        >(`inventory.scanLookup?${params}`);

        if (!res?.found) {
          setUnknown(trimmed);
          return;
        }

        setLines((prev) => {
          const i = prev.findIndex((l) => l.productId === res.product.id);
          if (i >= 0) {
            // Scanning the same item again means one more of it, never an error.
            const next = [...prev];
            next[i] = { ...next[i]!, quantity: next[i]!.quantity + 1 };
            return next;
          }
          return [
            {
              productId: res.product.id,
              sku: res.product.sku,
              name: res.product.name,
              quantity: 1,
              unitPrice: Number(res.product.price ?? 0),
              onHand: res.onHand,
            },
            ...prev,
          ];
        });
      } catch {
        showToast("Lookup failed", "error");
      } finally {
        setBusy(false);
        setBuffer("");
        keepFocus();
      }
    },
    [warehouseId, keepFocus]
  );

  const setQty = (productId: string, delta: number) =>
    setLines((prev) =>
      prev
        .map((l) =>
          l.productId === productId
            ? { ...l, quantity: Math.max(0, l.quantity + delta) }
            : l
        )
        .filter((l) => l.quantity > 0)
    );

  const totalUnits = lines.reduce((t, l) => t + l.quantity, 0);
  const totalValue = lines.reduce((t, l) => t + l.quantity * l.unitPrice, 0);

  const commit = async () => {
    if (lines.length === 0 || !warehouseId) return;
    setBusy(true);
    try {
      if (mode === "receive") {
        const res = await apiCall<{ totalUnits: number; sessionId: string }>(
          "inventory.receiveScan",
          {
            method: "POST",
            body: JSON.stringify({
              warehouseId,
              lines: lines.map((l) => ({
                productId: l.productId,
                quantity: l.quantity,
              })),
            }),
          }
        );
        showToast(`Added ${res?.totalUnits ?? totalUnits} units to stock`, "success");
      } else if (mode === "count") {
        // Never write from a count without showing what it disagrees with —
        // the difference is the whole reason for counting.
        const params = new URLSearchParams();
        params.set(
          "input",
          JSON.stringify({
            warehouseId,
            lines: lines.map((l) => ({ productId: l.productId, counted: l.quantity })),
          })
        );
        const res = await apiCall<{ lines: VarianceLine[] }>(
          `inventory.stocktakeVariance?${params}`
        );
        setVariance(res?.lines ?? []);
        return;
      } else {
        const res = await apiCall<{
          orderNumber: string;
          total: number;
          stockWarnings: string[];
        }>("orders.createOffline", {
          method: "POST",
          body: JSON.stringify({
            warehouseId,
            paymentMethod: payment,
            customerName: customerName.trim() || undefined,
            lines: lines.map((l) => ({
              productId: l.productId,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
            })),
          }),
        });
        showToast(`Sale ${res?.orderNumber} recorded`, "success");
        (res?.stockWarnings ?? []).forEach((w) => showToast(w, "info"));
        setCustomerName("");
      }
      setLines([]);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Could not save that",
        "error"
      );
    } finally {
      setBusy(false);
      keepFocus();
    }
  };

  const m = MODES[mode];

  return (
    <div className="space-y-6" onClick={keepFocus}>
      <div>
        <h1 className="text-xl font-semibold text-foreground">Scan</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Plug in a barcode scanner and start scanning. It types like a keyboard,
          so nothing needs setting up. You can also type a barcode or SKU and
          press Enter.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(MODES) as Mode[]).map((k) => (
          <button
            key={k}
            onClick={() => {
              if (lines.length > 0) {
                showToast("Finish or clear the current list first", "info");
                return;
              }
              setMode(k);
            }}
            className={`h-9 rounded-lg px-4 text-sm font-medium transition-colors ${
              mode === k
                ? MODES[k].accent
                : "border border-border bg-card text-muted-foreground hover:bg-muted"
            }`}
          >
            {MODES[k].label}
          </button>
        ))}
        <span className="ml-1 text-xs text-muted-foreground">{m.hint}</span>
      </div>

      <div className={`rounded-xl border bg-card p-5 ring-4 ${m.ring}`}>
        <div className="flex flex-wrap items-end gap-4">
          <div className="min-w-[12rem] flex-1">
            <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
              Location
            </label>
            <select
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              {warehouses.length === 0 && <option value="">No warehouses</option>}
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-[16rem] flex-[2]">
            <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
              Scan or type a code
            </label>
            <div className="relative">
              <ScanLine className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                ref={inputRef}
                value={buffer}
                onChange={(e) => setBuffer(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void addCode(buffer);
                  }
                }}
                onBlur={() => setTimeout(keepFocus, 50)}
                placeholder="Ready to scan"
                autoFocus
                className="h-10 w-full rounded-md border border-input bg-background pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </div>

          {mode === "sell" && (
            <>
              <div className="min-w-[9rem]">
                <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Payment
                </label>
                <select
                  value={payment}
                  onChange={(e) => setPayment(e.target.value as typeof payment)}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="min-w-[11rem]">
                <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Customer (optional)
                </label>
                <input
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Walk-in"
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                />
              </div>
            </>
          )}
        </div>

        <div className="mt-4 border-t border-border pt-4">
          <CameraScanner onCode={(code) => void addCode(code)} />
        </div>

        {unknown && (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span className="text-xs text-amber-700 dark:text-amber-500">
              Nothing matches <span className="font-mono">{unknown}</span>. Add
              it to a product from the Products page, then scan again.
            </span>
            <button
              onClick={() => setUnknown(null)}
              className="ml-auto text-xs font-medium text-amber-700 underline dark:text-amber-500"
            >
              Dismiss
            </button>
          </div>
        )}
      </div>

      {variance && (
        <div className="rounded-xl border border-border bg-card">
          <div className="border-b border-border p-4">
            <h2 className="text-sm font-semibold text-foreground">
              What the count disagrees with
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Only the products you scanned are listed. Nothing else is touched,
              so a partial count cannot empty your shelves.
            </p>
          </div>

          <div className="divide-y divide-border">
            {variance.map((v) => (
              <div key={v.productId} className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-foreground">{v.name}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {v.sku}
                  </p>
                </div>
                <span className="tabular-nums text-xs text-muted-foreground">
                  system {v.expected}
                </span>
                <span className="tabular-nums text-xs text-muted-foreground">
                  counted {v.counted}
                </span>
                <span
                  className={`w-14 text-right tabular-nums text-sm font-semibold ${
                    v.difference === 0
                      ? "text-muted-foreground"
                      : v.difference > 0
                        ? "text-emerald-600"
                        : "text-red-600"
                  }`}
                >
                  {v.difference > 0 ? "+" : ""}
                  {v.difference}
                </span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-border p-3">
            <span className="text-xs text-muted-foreground">
              {variance.filter((v) => v.difference !== 0).length} product(s)
              differ from the system
            </span>
            <span className="flex-1" />
            <button
              onClick={() => setVariance(null)}
              className="h-9 rounded-md border border-border px-4 text-sm font-medium text-muted-foreground hover:bg-muted"
            >
              Keep counting
            </button>
            <button
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await apiCall<{ adjusted: number; net: number }>(
                    "inventory.applyStocktake",
                    {
                      method: "POST",
                      body: JSON.stringify({
                        warehouseId,
                        lines: variance.map((v) => ({
                          productId: v.productId,
                          counted: v.counted,
                        })),
                      }),
                    }
                  );
                  showToast(
                    `Corrected ${res?.adjusted ?? 0} product(s)`,
                    "success"
                  );
                  setVariance(null);
                  setLines([]);
                } catch {
                  showToast("Could not apply the count", "error");
                } finally {
                  setBusy(false);
                }
              }}
              disabled={busy}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-amber-600 px-4 text-sm font-medium text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Apply these corrections
            </button>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-border bg-card">
        {lines.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-14 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              {mode === "receive" ? (
                <PackagePlus className="h-5 w-5 text-muted-foreground" />
              ) : (
                <IndianRupee className="h-5 w-5 text-muted-foreground" />
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              {mode === "receive"
                ? "Scan the first item from the delivery"
                : mode === "count"
                  ? "Scan what is on the shelf"
                  : "Scan what the customer is buying"}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {lines.map((l) => (
              <div key={l.productId} className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">
                    {l.name}
                  </p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {l.sku}
                    {l.onHand !== null && ` · ${l.onHand} on hand`}
                  </p>
                </div>

                {mode === "sell" && (
                  <span className="tabular-nums text-sm text-muted-foreground">
                    {formatCurrency(l.unitPrice)}
                  </span>
                )}

                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setQty(l.productId, -1)}
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-border hover:bg-muted"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                  <span className="w-8 text-center tabular-nums text-sm font-semibold">
                    {l.quantity}
                  </span>
                  <button
                    onClick={() => setQty(l.productId, 1)}
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-border hover:bg-muted"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </div>

                <button
                  onClick={() => setQty(l.productId, -l.quantity)}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {lines.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 border-t border-border p-3">
            <span className="text-sm text-muted-foreground">
              {lines.length} product{lines.length === 1 ? "" : "s"} ·{" "}
              <span className="tabular-nums font-medium text-foreground">
                {totalUnits}
              </span>{" "}
              units
              {mode === "sell" && (
                <>
                  {" · "}
                  <span className="tabular-nums font-semibold text-foreground">
                    {formatCurrency(totalValue)}
                  </span>
                </>
              )}
            </span>
            <span className="flex-1" />
            <button
              onClick={() => setLines([])}
              className="h-9 rounded-md border border-border px-4 text-sm font-medium text-muted-foreground hover:bg-muted"
            >
              Clear
            </button>
            <button
              onClick={commit}
              disabled={busy || !warehouseId}
              className={`inline-flex h-9 items-center gap-2 rounded-md px-4 text-sm font-medium disabled:opacity-50 ${m.accent}`}
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              {m.verb}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
