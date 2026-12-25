"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
} from "lucide-react";
import { apiCall } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";
import { showToast } from "@/lib/toast";

type Invoice = {
  id: string;
  orderId: string;
  invoiceNumber: string;
  invoiceDate: string;
  subtotal: string;
  cgst: string | null;
  sgst: string | null;
  igst: string | null;
  totalGst: string | null;
  totalAmount: string;
  buyerGstin: string | null;
  placeOfSupply: string | null;
};

const n = (v: string | null | undefined) => Number(v ?? 0);

export default function InvoicesPage() {
  const [rows, setRows] = useState<Invoice[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ page, pageSize: 50 }));
      const data = await apiCall(`invoices.list?${params}`);
      setRows(data?.data ?? []);
      setTotal(data?.total ?? 0);
      setTotalPages(data?.totalPages ?? 1);
    } catch {
      showToast("Could not load invoices", "error");
      setRows([]);
    }
    setLoading(false);
  }, [page]);

  useEffect(() => {
    load();
  }, [load]);

  // GST filing wants a file, not a screen. Built from what is already on the
  // page so the export never disagrees with what the seller is looking at.
  const exportCsv = () => {
    const header = [
      "Invoice No",
      "Date",
      "Order",
      "Buyer GSTIN",
      "Place of Supply",
      "Taxable Value",
      "CGST",
      "SGST",
      "IGST",
      "Total GST",
      "Invoice Total",
    ];
    const lines = rows.map((r) =>
      [
        r.invoiceNumber,
        new Date(r.invoiceDate).toLocaleDateString("en-IN"),
        r.orderId,
        r.buyerGstin ?? "",
        r.placeOfSupply ?? "",
        n(r.subtotal).toFixed(2),
        n(r.cgst).toFixed(2),
        n(r.sgst).toFixed(2),
        n(r.igst).toFixed(2),
        n(r.totalGst).toFixed(2),
        n(r.totalAmount).toFixed(2),
      ]
        .map((c) => `"${String(c).replace(/"/g, '""')}"`)
        .join(",")
    );
    const blob = new Blob([[header.join(","), ...lines].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `invoices-page-${page}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const pageTaxable = rows.reduce((s, r) => s + n(r.subtotal), 0);
  const pageGst = rows.reduce((s, r) => s + n(r.totalGst), 0);

  return (
    <div className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <FileText className="h-5 w-5" />
            Invoices
          </h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {total} invoice{total === 1 ? "" : "s"} · this page:{" "}
            {formatCurrency(pageTaxable)} taxable, {formatCurrency(pageGst)} GST
          </p>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          disabled={rows.length === 0}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-[13px] font-medium transition-colors hover:bg-muted disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          Export this page
        </button>
      </div>

      {loading ? (
        <div className="mt-8 flex h-40 items-center justify-center rounded-xl border border-border">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : rows.length === 0 ? (
        <div className="mt-8 rounded-xl border border-border py-16 text-center">
          <FileText className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium">No invoices yet</p>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Generate them from an order, or in bulk from the Orders page.
          </p>
        </div>
      ) : (
        <>
          <div className="mt-6 overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-[880px]">
              <thead className="border-b border-border bg-muted/40">
                <tr>
                  {[
                    "Invoice",
                    "Date",
                    "Buyer GSTIN",
                    "Place of supply",
                  ].map((h) => (
                    <th
                      key={h}
                      className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground"
                    >
                      {h}
                    </th>
                  ))}
                  {["Taxable", "CGST", "SGST", "IGST", "Total"].map((h) => (
                    <th
                      key={h}
                      className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-mono text-xs">
                      {r.invoiceNumber}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {new Date(r.invoiceDate).toLocaleDateString("en-IN", {
                        day: "2-digit",
                        month: "short",
                        year: "2-digit",
                      })}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {r.buyerGstin || "—"}
                    </td>
                    <td className="px-4 py-3 text-[13px]">
                      {r.placeOfSupply || "—"}
                    </td>
                    <td className="px-4 py-3 text-right text-[13px] tabular-nums">
                      {formatCurrency(n(r.subtotal))}
                    </td>
                    <td className="px-4 py-3 text-right text-xs tabular-nums text-muted-foreground">
                      {n(r.cgst) ? formatCurrency(n(r.cgst)) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right text-xs tabular-nums text-muted-foreground">
                      {n(r.sgst) ? formatCurrency(n(r.sgst)) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right text-xs tabular-nums text-muted-foreground">
                      {n(r.igst) ? formatCurrency(n(r.igst)) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right text-[13px] font-medium tabular-nums">
                      {formatCurrency(n(r.totalAmount))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-between">
              <span className="text-xs text-muted-foreground">
                Page {page} of {totalPages}
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="inline-flex h-8 items-center rounded-md border border-border px-2 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages}
                  className="inline-flex h-8 items-center rounded-md border border-border px-2 disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
        The export covers the invoices shown on this page only. Figures come
        from the invoice as issued, not recalculated here.
      </p>
    </div>
  );
}
