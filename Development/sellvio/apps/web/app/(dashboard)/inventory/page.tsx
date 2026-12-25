"use client";

import { useState, useEffect, useCallback } from "react";
import { apiCall } from "@/lib/api";
import {
  Warehouse,
  ChevronLeft,
  ChevronRight,
  Loader2,
  AlertTriangle,
  X,
  CheckCircle2,
  XCircle,
  ShieldAlert,
  ArrowRight,
  ArrowRightLeft,
  Pencil,
} from "lucide-react";
import { formatNumber } from "@/lib/utils";
import { showToast } from "@/lib/toast";
import { useAbortSignal } from "@/lib/use-abort-signal";

type InventoryItem = {
  inventory: {
    id: string;
    productId: string;
    warehouseId: string;
    quantity: number;
    reservedQuantity: number;
    bufferQuantity: number;
    lowStockThreshold: number;
    stockType: string;
    updatedAt: string;
  };
  productName: string;
  productSku: string;
  warehouseName: string;
};

type WarehouseOption = {
  id: string;
  name: string;
};

export default function InventoryPage() {
  const getSignal = useAbortSignal();
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [stockTypeFilter, setStockTypeFilter] = useState<"all" | "good" | "bad" | "quarantine">("all");
  const [loading, setLoading] = useState(true);
  const [updateModal, setUpdateModal] = useState<InventoryItem | null>(null);
  const [newQty, setNewQty] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  // Warehouse filter
  const [warehousesList, setWarehousesList] = useState<WarehouseOption[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState<string>("all");

  // Transfer modal
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferProductId, setTransferProductId] = useState("");
  const [transferFrom, setTransferFrom] = useState("");
  const [transferTo, setTransferTo] = useState("");
  const [transferQty, setTransferQty] = useState("");
  const [transferMaxQty, setTransferMaxQty] = useState(0);
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState("");

  // Bulk update stock
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showBulkStock, setShowBulkStock] = useState(false);
  const [bulkStockEdits, setBulkStockEdits] = useState<
    Array<{
      productId: string;
      warehouseId: string;
      productName: string;
      productSku: string;
      warehouseName: string;
      currentQty: number;
      newQty: string;
    }>
  >([]);
  const [bulkSaving, setBulkSaving] = useState(false);

  // Fetch warehouses on mount
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const data = await apiCall("warehouses.list", { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (data?.json) {
          setWarehousesList(
            data.json.map((w: { id: string; name: string }) => ({
              id: w.id,
              name: w.name,
            }))
          );
        }
      } catch {
        if (controller.signal.aborted) return;
        showToast("Failed to load warehouses", "error");
      }
    })();
    return () => controller.abort();
  }, []);

  const fetchInventory = useCallback(async () => {
    setLoading(true);
    const signal = getSignal();
    try {
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({
          json: {
            page,
            pageSize: 20,
            lowStock: lowStockOnly || undefined,
            stockType: stockTypeFilter !== "all" ? stockTypeFilter : undefined,
            warehouseId: warehouseFilter !== "all" ? warehouseFilter : undefined,
          },
        })
      );
      const data = await apiCall(`inventory.list?${params}`, { signal });
      if (signal.aborted) return;
      if (data?.json) {
        setItems(data.json.data);
        setTotal(data.json.total);
        setTotalPages(data.json.totalPages);
      }
    } catch {
      if (signal.aborted) return;
      showToast("Failed to load inventory", "error");
      setItems([]);
    }
    if (!signal.aborted) setLoading(false);
  }, [page, lowStockOnly, stockTypeFilter, warehouseFilter]);

  useEffect(() => {
    fetchInventory();
  }, [fetchInventory]);

  useEffect(() => {
    setPage(1);
  }, [lowStockOnly, stockTypeFilter, warehouseFilter]);

  const openUpdate = (item: InventoryItem) => {
    setUpdateModal(item);
    setNewQty(String(item.inventory.quantity));
    setReason("");
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!updateModal) return;
    setSaving(true);
    try {
      await apiCall("inventory.updateStock", {
        method: "POST",
        body: JSON.stringify({
          json: {
            productId: updateModal.inventory.productId,
            warehouseId: updateModal.inventory.warehouseId,
            quantity: Number(newQty),
            reason: reason || "Manual adjustment",
          },
        }),
      });
      setUpdateModal(null);
      fetchInventory();
    } catch {
      showToast("Failed to update stock", "error");
    }
    setSaving(false);
  };

  // Transfer stock handlers
  const openTransfer = (item?: InventoryItem) => {
    setTransferError("");
    if (item) {
      setTransferProductId(item.inventory.productId);
      setTransferFrom(item.inventory.warehouseId);
      setTransferMaxQty(item.inventory.quantity);
    } else {
      setTransferProductId("");
      setTransferFrom("");
      setTransferMaxQty(0);
    }
    setTransferTo("");
    setTransferQty("");
    setShowTransfer(true);
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError("");
    setTransferring(true);
    try {
      const result = await apiCall("inventory.transfer", {
        method: "POST",
        body: JSON.stringify({
          json: {
            fromWarehouseId: transferFrom,
            toWarehouseId: transferTo,
            productId: transferProductId,
            quantity: Number(transferQty),
          },
        }),
      });
      if (result?.json?.success || result?.json) {
        setShowTransfer(false);
        fetchInventory();
      } else {
        setTransferError("Transfer failed. Please try again.");
      }
    } catch {
      showToast("Failed to transfer stock", "error");
      setTransferError("Transfer failed. Please try again.");
    }
    setTransferring(false);
  };

  // Selection handlers
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === items.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(items.map((i) => i.inventory.id)));
    }
  };

  // Bulk stock update
  const openBulkStock = () => {
    const selected = items.filter((i) => selectedIds.has(i.inventory.id));
    setBulkStockEdits(
      selected.map((i) => ({
        productId: i.inventory.productId,
        warehouseId: i.inventory.warehouseId,
        productName: i.productName,
        productSku: i.productSku,
        warehouseName: i.warehouseName,
        currentQty: i.inventory.quantity,
        newQty: String(i.inventory.quantity),
      }))
    );
    setShowBulkStock(true);
  };

  const handleBulkStock = async (e: React.FormEvent) => {
    e.preventDefault();
    setBulkSaving(true);
    try {
      const updates = bulkStockEdits
        .filter((e) => String(e.currentQty) !== e.newQty)
        .map((e) => ({
          productId: e.productId,
          warehouseId: e.warehouseId,
          quantity: Number(e.newQty),
        }));

      if (updates.length > 0) {
        await apiCall("inventory.bulkUpdateStock", {
          method: "POST",
          body: JSON.stringify({ updates }),
        });
      }

      setShowBulkStock(false);
      setSelectedIds(new Set());
      fetchInventory();
    } catch {
      showToast("Failed to update stock in bulk", "error");
    }
    setBulkSaving(false);
  };

  // Unique products for the transfer dropdown
  const uniqueProducts = items.reduce(
    (acc, item) => {
      if (!acc.find((p) => p.id === item.inventory.productId)) {
        acc.push({
          id: item.inventory.productId,
          name: item.productName,
          sku: item.productSku,
        });
      }
      return acc;
    },
    [] as Array<{ id: string; name: string; sku: string }>
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Inventory</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {total} item{total !== 1 ? "s" : ""} tracked across warehouses
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={openBulkStock}
            disabled={selectedIds.size === 0}
            className="flex h-10 items-center gap-2 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-40"
          >
            <Pencil className="h-4 w-4" />
            Bulk Update Stock{selectedIds.size > 0 ? ` (${selectedIds.size})` : ""}
          </button>
          <button
            onClick={() => openTransfer()}
            className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <ArrowRightLeft className="h-4 w-4" />
            Transfer Stock
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-4">
        {/* Warehouse filter */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Warehouse:
          </span>
          <select
            value={warehouseFilter}
            onChange={(e) => setWarehouseFilter(e.target.value)}
            className="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="all">All Warehouses</option>
            {warehousesList.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>

        <div className="h-5 w-px bg-border" />

        {/* Low stock filter */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setLowStockOnly(false)}
            className={`h-8 rounded-lg px-3 text-xs font-medium transition-colors ${
              !lowStockOnly
                ? "bg-primary text-primary-foreground"
                : "bg-card border border-border text-muted-foreground hover:bg-muted"
            }`}
          >
            All Stock
          </button>
          <button
            onClick={() => setLowStockOnly(true)}
            className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
              lowStockOnly
                ? "bg-red-500 text-white"
                : "bg-card border border-border text-muted-foreground hover:bg-muted"
            }`}
          >
            <AlertTriangle className="h-3 w-3" />
            Low Stock
          </button>
        </div>

        <div className="h-5 w-px bg-border" />

        {/* Stock type filter */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Type:
          </span>
          {(
            [
              { value: "all", label: "All" },
              { value: "good", label: "Good", color: "bg-emerald-500" },
              { value: "bad", label: "Bad", color: "bg-red-500" },
              { value: "quarantine", label: "Quarantine", color: "bg-amber-500" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              onClick={() => setStockTypeFilter(opt.value)}
              className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                stockTypeFilter === opt.value
                  ? opt.value === "all"
                    ? "bg-primary text-primary-foreground"
                    : `${opt.color} text-white`
                  : "bg-card border border-border text-muted-foreground hover:bg-muted"
              }`}
            >
              {opt.value !== "all" && (
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    stockTypeFilter === opt.value ? "bg-white" : opt.color
                  }`}
                />
              )}
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <Warehouse className="h-5 w-5 text-muted-foreground" />
            </div>
            <p className="mt-4 text-sm font-medium text-foreground">
              {lowStockOnly ? "No low stock items" : "No inventory records"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {lowStockOnly
                ? "All stock levels are healthy."
                : "Add products and set stock levels to track inventory."}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="w-7 px-4 py-3 text-left">
                      <input
                        type="checkbox"
                        checked={selectedIds.size === items.length && items.length > 0}
                        onChange={toggleSelectAll}
                        className="h-4 w-4 cursor-pointer accent-primary"
                      />
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Product
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Warehouse
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Available
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Reserved
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Threshold
                    </th>
                    <th className="px-4 py-3 text-center text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Stock Type
                    </th>
                    <th className="px-4 py-3 text-center text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Status
                    </th>
                    <th className="w-32 px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const isLow =
                      item.inventory.quantity <= item.inventory.lowStockThreshold;
                    const available =
                      item.inventory.quantity - item.inventory.reservedQuantity;
                    return (
                      <tr
                        key={item.inventory.id}
                        className="group border-b border-border last:border-0 transition-colors hover:bg-muted/50"
                      >
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(item.inventory.id)}
                            onChange={() => toggleSelect(item.inventory.id)}
                            className="h-4 w-4 cursor-pointer accent-primary"
                          />
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground">
                            {item.productName}
                          </p>
                          <p className="font-mono text-xs text-muted-foreground">
                            {item.productSku}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <Warehouse className="h-3.5 w-3.5 text-muted-foreground" />
                            <span className="text-muted-foreground">
                              {item.warehouseName}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-medium">
                          {formatNumber(available)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">
                          {formatNumber(item.inventory.reservedQuantity)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">
                          {formatNumber(item.inventory.lowStockThreshold)}
                        </td>
                        <td className="px-4 py-3 text-center">
                          {item.inventory.stockType === "good" && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" />
                              Good
                            </span>
                          )}
                          {item.inventory.stockType === "bad" && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700">
                              <XCircle className="h-3 w-3" />
                              Bad
                            </span>
                          )}
                          {item.inventory.stockType === "quarantine" && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                              <ShieldAlert className="h-3 w-3" />
                              Quarantine
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-center">
                          {isLow ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700">
                              <AlertTriangle className="h-3 w-3" />
                              Low
                            </span>
                          ) : (
                            <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                              OK
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                            <button
                              onClick={() => openUpdate(item)}
                              className="flex h-7 items-center rounded-md bg-muted px-2.5 text-[11px] font-medium text-foreground hover:bg-border"
                            >
                              Update
                            </button>
                            <button
                              onClick={() => openTransfer(item)}
                              className="flex h-7 items-center gap-1 rounded-md bg-muted px-2.5 text-[11px] font-medium text-foreground hover:bg-border"
                            >
                              <ArrowRightLeft className="h-3 w-3" />
                              Transfer
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3">
                <p className="text-xs text-muted-foreground">
                  Page {page} of {totalPages}
                </p>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-border hover:bg-muted disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page === totalPages}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-border hover:bg-muted disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Update stock modal */}
      {updateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 className="text-base font-semibold">Update Stock</h2>
              <button
                onClick={() => setUpdateModal(null)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleUpdate} className="p-6 space-y-4">
              <div>
                <p className="text-sm font-medium">{updateModal.productName}</p>
                <p className="text-xs text-muted-foreground">
                  {updateModal.productSku} &middot; {updateModal.warehouseName}
                </p>
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  New Quantity
                </label>
                <input
                  type="number"
                  min="0"
                  required
                  value={newQty}
                  onChange={(e) => setNewQty(e.target.value)}
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                />
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Reason
                </label>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Restock, Damaged, Count correction"
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                />
              </div>
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setUpdateModal(null)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Update
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Transfer stock modal */}
      {showTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="h-4 w-4 text-primary" />
                <h2 className="text-base font-semibold">Transfer Stock</h2>
              </div>
              <button
                onClick={() => setShowTransfer(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleTransfer} className="p-6 space-y-4">
              {/* Product selector */}
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Product
                </label>
                <select
                  required
                  value={transferProductId}
                  onChange={(e) => {
                    setTransferProductId(e.target.value);
                    // Reset source when product changes
                    setTransferFrom("");
                    setTransferMaxQty(0);
                  }}
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                >
                  <option value="">Select product...</option>
                  {uniqueProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.sku})
                    </option>
                  ))}
                </select>
              </div>

              {/* Warehouse transfer visual */}
              <div className="flex items-center gap-3">
                <div className="flex-1">
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    From Warehouse
                  </label>
                  <select
                    required
                    value={transferFrom}
                    onChange={(e) => {
                      setTransferFrom(e.target.value);
                      // Find max qty for this product in this warehouse
                      const match = items.find(
                        (i) =>
                          i.inventory.productId === transferProductId &&
                          i.inventory.warehouseId === e.target.value
                      );
                      setTransferMaxQty(match?.inventory.quantity ?? 0);
                    }}
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                  >
                    <option value="">Select source...</option>
                    {warehousesList.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="mt-5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10">
                  <ArrowRight className="h-4 w-4 text-primary" />
                </div>

                <div className="flex-1">
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    To Warehouse
                  </label>
                  <select
                    required
                    value={transferTo}
                    onChange={(e) => setTransferTo(e.target.value)}
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                  >
                    <option value="">Select destination...</option>
                    {warehousesList
                      .filter((w) => w.id !== transferFrom)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {/* Quantity */}
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Quantity
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max={transferMaxQty}
                    required
                    value={transferQty}
                    onChange={(e) => setTransferQty(e.target.value)}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    placeholder="Enter quantity"
                  />
                  {transferMaxQty > 0 && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      Max: {formatNumber(transferMaxQty)}
                    </span>
                  )}
                </div>
              </div>

              {transferError && (
                <p className="text-xs text-destructive">{transferError}</p>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowTransfer(false)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={transferring || !transferFrom || !transferTo || !transferQty}
                  className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {transferring && <Loader2 className="h-4 w-4 animate-spin" />}
                  Transfer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk update stock modal */}
      {showBulkStock && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div>
                <h2 className="text-base font-semibold">Bulk Update Stock</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {bulkStockEdits.length} item{bulkStockEdits.length !== 1 ? "s" : ""} selected
                </p>
              </div>
              <button
                onClick={() => setShowBulkStock(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleBulkStock}>
              <div className="max-h-[400px] overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-card">
                    <tr className="border-b border-border">
                      <th className="px-6 py-2.5 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                        Product
                      </th>
                      <th className="px-4 py-2.5 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                        Warehouse
                      </th>
                      <th className="px-4 py-2.5 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                        Current
                      </th>
                      <th className="px-4 py-2.5 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                        New Qty
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkStockEdits.map((edit, idx) => (
                      <tr
                        key={`${edit.productId}-${edit.warehouseId}`}
                        className="border-b border-border last:border-0"
                      >
                        <td className="px-6 py-2.5">
                          <p className="text-xs font-medium text-foreground">{edit.productName}</p>
                          <p className="font-mono text-[10px] text-muted-foreground">{edit.productSku}</p>
                        </td>
                        <td className="px-4 py-2.5 text-xs text-muted-foreground">
                          {edit.warehouseName}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-xs text-muted-foreground">
                          {formatNumber(edit.currentQty)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <input
                            type="number"
                            min="0"
                            required
                            value={edit.newQty}
                            onChange={(e) => {
                              const updated = [...bulkStockEdits];
                              updated[idx] = { ...edit, newQty: e.target.value };
                              setBulkStockEdits(updated);
                            }}
                            className="h-8 w-24 rounded-md border border-input bg-background px-2 text-right text-xs tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-end gap-3 border-t border-border px-6 py-4">
                <button
                  type="button"
                  onClick={() => setShowBulkStock(false)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={bulkSaving}
                  className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {bulkSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Update All
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
