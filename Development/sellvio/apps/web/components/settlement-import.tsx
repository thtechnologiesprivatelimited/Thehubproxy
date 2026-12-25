"use client";

import { useRef, useState } from "react";
import { Loader2, Upload, X, AlertTriangle, CheckCircle2 } from "lucide-react";
import { apiCall } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";

type ImportResult = {
  format: "long" | "wide";
  rowsRead: number;
  ordersInFile: number;
  created: number;
  updated: number;
  unmatched: number;
  unmatchedSamples: string[];
  flagged: number;
  totalUnexplained: number;
  byType: Record<string, number>;
  warnings: string[];
};

const TYPE_LABELS: Record<string, string> = {
  return_not_received: "Return not received",
  unauthorized_deduction: "Unknown deduction",
  order_status_conflict: "Status conflict",
  payment_amount_mismatch: "Amount mismatch",
  unclassified: "Unclassified",
};

const CHANNELS = [
  { value: "amazon", label: "Amazon" },
  { value: "flipkart", label: "Flipkart" },
  { value: "meesho", label: "Meesho" },
  { value: "shopify", label: "Shopify" },
  { value: "woocommerce", label: "WooCommerce" },
];

// Settlement reports are a few thousand rows at most; anything far larger is
// the wrong file, and reading it would just stall the browser.
const MAX_BYTES = 8 * 1024 * 1024;

export function SettlementImport({
  onImported,
}: {
  onImported: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState("amazon");
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setFileName("");
    setError("");
    setResult(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  const close = () => {
    setOpen(false);
    reset();
  };

  const handleFile = async (file: File) => {
    setError("");
    setResult(null);

    if (file.size > MAX_BYTES) {
      setError("That file is over 8 MB. Settlement reports are normally far smaller — check it is the right file.");
      return;
    }

    setFileName(file.name);
    setBusy(true);
    try {
      const csvData = await file.text();
      const res = await apiCall<ImportResult>("payments.importSettlement", {
        method: "POST",
        body: JSON.stringify({ channel, csvData }),
      });
      setResult(res);
      onImported();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not read this settlement file."
      );
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-muted"
      >
        <Upload className="h-4 w-4" />
        Import settlement
      </button>
    );
  }

  return (
    <>
      <button
        disabled
        className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-card px-4 text-sm font-medium text-muted-foreground"
      >
        <Upload className="h-4 w-4" />
        Import settlement
      </button>

      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
        <div className="w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-lg">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-base font-semibold text-card-foreground">
                Import settlement report
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Upload the settlement report your marketplace already gives you.
                Nothing needs to be connected.
              </p>
            </div>
            <button
              onClick={close}
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {!result && (
            <div className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="settlement-channel"
                  className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground"
                >
                  Channel
                </label>
                <select
                  id="settlement-channel"
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                  disabled={busy}
                  className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {CHANNELS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="settlement-file"
                  className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground"
                >
                  Report file
                </label>
                <input
                  id="settlement-file"
                  ref={inputRef}
                  type="file"
                  accept=".csv,.txt,.tsv,text/csv,text/plain"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFile(f);
                  }}
                  className="block w-full text-sm text-muted-foreground file:mr-4 file:h-9 file:rounded-md file:border file:border-border file:bg-muted file:px-4 file:text-sm file:font-medium file:text-foreground"
                />
                <p className="mt-2 text-xs text-muted-foreground">
                  CSV or tab-separated. Amazon, Flipkart and Meesho formats are
                  all read automatically.
                </p>
              </div>

              {busy && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Reading {fileName}...
                </div>
              )}

              {error && (
                <div className="flex gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  <p className="text-xs text-destructive">{error}</p>
                </div>
              )}
            </div>
          )}

          {result && (
            <div className="mt-6 space-y-4">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <CheckCircle2 className="h-4 w-4 text-green-600" />
                Imported {result.created + result.updated} of{" "}
                {result.ordersInFile} orders
              </div>

              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-md border border-border p-3">
                  <dt className="text-xs text-muted-foreground">New</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                    {result.created}
                  </dd>
                </div>
                <div className="rounded-md border border-border p-3">
                  <dt className="text-xs text-muted-foreground">Updated</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                    {result.updated}
                  </dd>
                </div>
                <div className="rounded-md border border-border p-3">
                  <dt className="text-xs text-muted-foreground">Flagged</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                    {result.flagged}
                  </dd>
                </div>
                <div className="rounded-md border border-border p-3">
                  <dt className="text-xs text-muted-foreground">Unexplained</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                    {formatCurrency(Math.abs(result.totalUnexplained))}
                  </dd>
                </div>
              </dl>

              {Object.keys(result.byType ?? {}).length > 0 && (
                <div className="rounded-md border border-border p-3">
                  <p className="mb-2 text-xs font-medium text-foreground">
                    Why they were flagged
                  </p>
                  <div className="space-y-1">
                    {Object.entries(result.byType).map(([type, n]) => (
                      <div
                        key={type}
                        className="flex items-center justify-between text-xs"
                      >
                        <span className="text-muted-foreground">
                          {TYPE_LABELS[type] ?? type}
                        </span>
                        <span className="tabular-nums font-medium text-foreground">
                          {n}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.warnings.map((w) => (
                <div
                  key={w}
                  className="flex gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <p className="text-xs text-amber-700 dark:text-amber-500">{w}</p>
                </div>
              ))}

              {result.unmatchedSamples.length > 0 && (
                <div className="rounded-md border border-border p-3">
                  <p className="text-xs font-medium text-foreground">
                    Not found in Sellvio
                  </p>
                  <p className="mt-1 font-mono text-[11px] leading-relaxed text-muted-foreground">
                    {result.unmatchedSamples.join(", ")}
                  </p>
                </div>
              )}

              <div className="flex gap-2">
                <button
                  onClick={reset}
                  className="h-9 flex-1 rounded-md border border-border text-sm font-medium text-foreground transition-colors hover:bg-muted"
                >
                  Import another
                </button>
                <button
                  onClick={close}
                  className="h-9 flex-1 rounded-md bg-primary text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
