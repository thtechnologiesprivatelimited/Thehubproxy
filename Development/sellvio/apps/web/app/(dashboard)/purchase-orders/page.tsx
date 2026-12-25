"use client";

import { useState, useEffect, useCallback } from "react";
import { apiCall } from "@/lib/api";
import {
  ClipboardList,
  Plus,
  ChevronLeft,
  ChevronRight,
  Loader2,
  X,
  Trash2,
  PackageCheck,
} from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { showToast } from "@/lib/toast";

type PurchaseOrderItem = {
  id?: string;
  productName: string;
  sku: string;
  quantity: number;
  unitCost: number;
  total: number;
};

type PurchaseOrder = {
  id: string;
  poNumber: string;
  supplierName: string;
  supplierEmail: string | null;
  supplierPhone: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  status: string;
  totalAmount: string;
  itemsCount: number;
  expectedDate: string | null;
  createdAt: string;
  items?: PurchaseOrderItem[];
};

type Warehouse = {
  id: string;
  name: string;
};

type POFormItem = {
  productName: string;
  sku: string;
  quantity: string;
  unitCost: string;
};

const statusFilterTabs = [
  { value: "", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Sent" },
  { value: "partially_received", label: "Partially Received" },
  { value: "received", label: "Received" },
  { value: "cancelled", label: "Cancelled" },
];

function getStatusTag(status: string): { label: string; className: string } {
  switch (status) {
    case "draft":
      return { label: "Draft", className: "bg-[#f3f4f6] text-[#6b7280]" };
    case "sent":
      return { label: "Sent", className: "bg-[#dbeafe] text-[#1e40af]" };
    case "partially_received":
      return { label: "Partial", className: "bg-[#fef3c7] text-[#92400e]" };
    case "received":
      return { label: "Received", className: "bg-[#d1fae5] text-[#065f46]" };
    case "cancelled":
      return { label: "Cancelled", className: "bg-[#fef2f2] text-[#991b1b]" };
    default:
      return { label: status, className: "bg-[#f3f4f6] text-[#6b7280]" };
  }
}

const defaultFormItem: POFormItem = {
  productName: "",
  sku: "",
  quantity: "",
  unitCost: "",
};

export default function PurchaseOrdersPage() {
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);

  // Create PO modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [supplierEmail, setSupplierEmail] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [expectedDate, setExpectedDate] = useState("");
  const [formItems, setFormItems] = useState<POFormItem[]>([{ ...defaultFormItem }]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);

  // Detail view
  const [selectedPO, setSelectedPO] = useState<PurchaseOrder | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Receive modal (GRN)
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [receivedQuantities, setReceivedQuantities] = useState<Record<string, string>>({});
  const [receiving, setReceiving] = useState(false);

  const fetchPurchaseOrders = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({
          json: {
            page,
            pageSize: 20,
            status: statusFilter || undefined,
          },
        })
      );
      const data = await apiCall(`purchaseOrders.list?${params}`);
      if (data?.json) {
        setPurchaseOrders(data.json.data);
        setTotal(data.json.total);
        setTotalPages(data.json.totalPages);
      }
    } catch {
      showToast("Failed to load purchase orders", "error");
      setPurchaseOrders([]);
    }
    setLoading(false);
  }, [page, statusFilter]);

  useEffect(() => {
    fetchPurchaseOrders();
  }, [fetchPurchaseOrders]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter]);

  // Fetch warehouses for dropdown
  useEffect(() => {
    const fetchWarehouses = async () => {
      try {
        const params = new URLSearchParams();
        params.set("input", JSON.stringify({}));
        const data = await apiCall(`warehouses.list?${params}`);
        if (data?.json) {
          setWarehouses(Array.isArray(data.json) ? data.json : data.json.data || []);
        }
      } catch {
        showToast("Failed to load warehouses", "error");
        setWarehouses([]);
      }
    };
    fetchWarehouses();
  }, []);

  const openCreate = () => {
    setSupplierName("");
    setSupplierEmail("");
    setSupplierPhone("");
    setWarehouseId("");
    setExpectedDate("");
    setFormItems([{ ...defaultFormItem }]);
    setError("");
    setShowCreateModal(true);
  };

  const addFormRow = () => {
    setFormItems([...formItems, { ...defaultFormItem }]);
  };

  const removeFormRow = (index: number) => {
    if (formItems.length <= 1) return;
    setFormItems(formItems.filter((_, i) => i !== index));
  };

  const updateFormItem = (index: number, field: keyof POFormItem, value: string) => {
    setFormItems((prev) => prev.map((item, i) => i === index ? { ...item, [field]: value } : item));
  };

  const getRowTotal = (item: POFormItem): number => {
    const qty = parseFloat(item.quantity) || 0;
    const cost = parseFloat(item.unitCost) || 0;
    return qty * cost;
  };

  const getFormTotal = (): number => {
    return formItems.reduce((sum, item) => sum + getRowTotal(item), 0);
  };

  const handleCreatePO = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");

    try {
      const items = formItems
        .filter((item) => item.productName && item.quantity)
        .map((item) => ({
          productName: item.productName,
          sku: item.sku,
          quantity: parseInt(item.quantity) || 0,
          unitCost: parseFloat(item.unitCost) || 0,
        }));

      if (items.length === 0) {
        setError("Add at least one item.");
        setSaving(false);
        return;
      }

      await apiCall("purchaseOrders.create", {
        method: "POST",
        body: JSON.stringify({
          json: {
            supplierName,
            supplierEmail: supplierEmail || undefined,
            supplierPhone: supplierPhone || undefined,
            warehouseId: warehouseId || undefined,
            expectedDate: expectedDate || undefined,
            items,
          },
        }),
      });

      setShowCreateModal(false);
      fetchPurchaseOrders();
    } catch {
      showToast("Failed to create purchase order", "error");
      setError("Failed to create purchase order. Please try again.");
    }
    setSaving(false);
  };

  const openDetail = async (po: PurchaseOrder) => {
    setSelectedPO(po);
    setLoadingDetail(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ id: po.id }));
      const data = await apiCall(`purchaseOrders.getById?${params}`);
      if (data?.json) {
        setSelectedPO(data.json);
      }
    } catch {
      showToast("Failed to load purchase order details", "error");
    }
    setLoadingDetail(false);
  };

  const openReceive = () => {
    if (!selectedPO?.items) return;
    const quantities: Record<string, string> = {};
    selectedPO.items.forEach((item) => {
      if (item.id) {
        quantities[item.id] = "";
      }
    });
    setReceivedQuantities(quantities);
    setShowReceiveModal(true);
  };

  const handleReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPO) return;
    setReceiving(true);

    try {
      const items = Object.entries(receivedQuantities)
        .filter(([, qty]) => parseInt(qty) > 0)
        .map(([itemId, qty]) => ({
          itemId,
          receivedQuantity: parseInt(qty) || 0,
        }));

      if (items.length === 0) {
        setReceiving(false);
        return;
      }

      await apiCall("purchaseOrders.receiveItems", {
        method: "POST",
        body: JSON.stringify({
          json: {
            purchaseOrderId: selectedPO.id,
            items,
          },
        }),
      });

      setShowReceiveModal(false);
      setSelectedPO(null);
      fetchPurchaseOrders();
    } catch {
      showToast("Failed to receive items", "error");
    }
    setReceiving(false);
  };

  // Detail view
  if (selectedPO) {
    const statusTag = getStatusTag(selectedPO.status);
    const canReceive = selectedPO.status === "sent" || selectedPO.status === "partially_received";

    return (
      <div className="space-y-6">
        {/* Back + header */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => setSelectedPO(null)}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-border transition-colors hover:bg-muted"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="flex-1">
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-semibold text-foreground">
                PO #{selectedPO.poNumber}
              </h1>
              <span
                className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-medium ${statusTag.className}`}
              >
                {statusTag.label}
              </span>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {selectedPO.supplierName}
              {selectedPO.expectedDate &&
                ` \u00B7 Expected ${new Date(selectedPO.expectedDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`}
            </p>
          </div>
          {canReceive && (
            <button
              onClick={openReceive}
              className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <PackageCheck className="h-4 w-4" />
              Receive Items (GRN)
            </button>
          )}
        </div>

        {/* Supplier info */}
        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Supplier Details
          </h3>
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            <div>
              <p className="text-sm font-medium text-foreground">{selectedPO.supplierName}</p>
              <p className="text-xs text-muted-foreground">Name</p>
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">{selectedPO.supplierEmail || "\u2014"}</p>
              <p className="text-xs text-muted-foreground">Email</p>
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">{selectedPO.supplierPhone || "\u2014"}</p>
              <p className="text-xs text-muted-foreground">Phone</p>
            </div>
          </div>
        </div>

        {/* Items table */}
        <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <div className="border-b border-border px-4 py-3">
            <h3 className="text-sm font-semibold text-foreground">Items</h3>
          </div>
          {loadingDetail ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Product
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      SKU
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Quantity
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Unit Cost
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {(selectedPO.items || []).map((item, idx) => (
                    <tr
                      key={item.id || idx}
                      className="border-b border-border last:border-0 transition-colors hover:bg-muted/50"
                    >
                      <td className="px-4 py-3 font-medium text-foreground">
                        {item.productName}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                        {item.sku || "\u2014"}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {item.quantity}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {formatCurrency(item.unitCost)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium tabular-nums">
                        {formatCurrency(item.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-border">
                    <td colSpan={4} className="px-4 py-3 text-right text-sm font-semibold text-foreground">
                      Total
                    </td>
                    <td className="px-4 py-3 text-right text-sm font-bold tabular-nums text-foreground">
                      {formatCurrency(Number(selectedPO.totalAmount))}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        {/* Receive Modal (GRN) */}
        {showReceiveModal && selectedPO.items && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-lg rounded-xl border border-border bg-card shadow-xl">
              <div className="flex items-center justify-between border-b border-border px-6 py-4">
                <h2 className="text-base font-semibold">
                  Receive Items (GRN) &mdash; PO #{selectedPO.poNumber}
                </h2>
                <button
                  onClick={() => setShowReceiveModal(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleReceive} className="p-6">
                <div className="space-y-3">
                  {selectedPO.items.map((item) => (
                    <div
                      key={item.id || item.sku}
                      className="flex items-center gap-4 rounded-lg border border-border p-3"
                    >
                      <div className="flex-1">
                        <p className="text-sm font-medium text-foreground">
                          {item.productName}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Ordered: {item.quantity}
                        </p>
                      </div>
                      <div className="w-24">
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                          Received
                        </label>
                        <input
                          type="number"
                          min="0"
                          max={item.quantity}
                          value={item.id ? receivedQuantities[item.id] || "" : ""}
                          onChange={(e) => {
                            if (item.id) {
                              setReceivedQuantities({
                                ...receivedQuantities,
                                [item.id]: e.target.value,
                              });
                            }
                          }}
                          className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                          placeholder="0"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-6 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setShowReceiveModal(false)}
                    className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={receiving}
                    className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                  >
                    {receiving && <Loader2 className="h-4 w-4 animate-spin" />}
                    Confirm Receipt
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // List view
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Purchase Orders</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {total} purchase order{total !== 1 ? "s" : ""}
          </p>
        </div>
        <button
          onClick={openCreate}
          className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" />
          Create PO
        </button>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)] overflow-hidden">
        {/* Filter Tabs */}
        <div className="flex items-center gap-2 border-b border-border px-4 py-2">
          {statusFilterTabs.map((tab) => (
            <button
              key={tab.value}
              onClick={() => setStatusFilter(tab.value)}
              className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                statusFilter === tab.value
                  ? "bg-accent-bg font-semibold text-primary"
                  : "text-text4 hover:bg-background hover:text-foreground"
              }`}
            >
              {tab.label}
              {tab.value === "" && total > 0 && (
                <span className="ml-0.5 text-[10px] opacity-60">{total}</span>
              )}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : purchaseOrders.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <ClipboardList className="h-5 w-5 text-muted-foreground" />
            </div>
            <p className="mt-4 text-sm font-medium text-foreground">
              {statusFilter ? "No purchase orders with this status" : "No purchase orders yet"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {statusFilter
                ? "Try a different filter."
                : "Create your first purchase order to restock inventory."}
            </p>
            {!statusFilter && (
              <button
                onClick={openCreate}
                className="mt-4 flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Plus className="h-3.5 w-3.5" />
                Create PO
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      PO #
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Supplier
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Items
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Total Amount
                    </th>
                    <th className="px-4 py-3 text-center text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Status
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Expected Date
                    </th>
                    <th className="w-10 px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {purchaseOrders.map((po) => {
                    const statusTag = getStatusTag(po.status);
                    return (
                      <tr
                        key={po.id}
                        onClick={() => openDetail(po)}
                        className="group cursor-pointer border-b border-border last:border-0 transition-colors hover:bg-muted/50"
                      >
                        <td className="px-4 py-3 font-bold text-[13px]">
                          #{po.poNumber}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground">{po.supplierName}</p>
                          {po.warehouseName && (
                            <p className="text-xs text-muted-foreground">{po.warehouseName}</p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">
                          {po.itemsCount}
                        </td>
                        <td className="px-4 py-3 text-right font-medium tabular-nums">
                          {formatCurrency(Number(po.totalAmount))}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${statusTag.className}`}
                          >
                            {statusTag.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-sm text-muted-foreground">
                          {po.expectedDate
                            ? new Date(po.expectedDate).toLocaleDateString("en-IN", {
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                              })
                            : "\u2014"}
                        </td>
                        <td className="px-4 py-3">
                          <ChevronRight className="h-4 w-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3">
                <p className="text-xs text-muted-foreground">
                  Page {page} of {totalPages} ({total} purchase orders)
                </p>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-border transition-colors hover:bg-muted disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page === totalPages}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-border transition-colors hover:bg-muted disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Create PO Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 className="text-base font-semibold">Create Purchase Order</h2>
              <button
                onClick={() => setShowCreateModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreatePO} className="p-6">
              <div className="space-y-4">
                {/* Supplier fields */}
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Supplier Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    placeholder="e.g. ABC Textiles"
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Email
                    </label>
                    <input
                      type="email"
                      value={supplierEmail}
                      onChange={(e) => setSupplierEmail(e.target.value)}
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="supplier@example.com"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Phone
                    </label>
                    <input
                      type="tel"
                      value={supplierPhone}
                      onChange={(e) => setSupplierPhone(e.target.value)}
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="+91 9876543210"
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Warehouse
                    </label>
                    <select
                      value={warehouseId}
                      onChange={(e) => setWarehouseId(e.target.value)}
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    >
                      <option value="">Select warehouse</option>
                      {warehouses.map((wh) => (
                        <option key={wh.id} value={wh.id}>
                          {wh.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Expected Date
                    </label>
                    <input
                      type="date"
                      value={expectedDate}
                      onChange={(e) => setExpectedDate(e.target.value)}
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    />
                  </div>
                </div>

                {/* Items table */}
                <div>
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Items
                    </label>
                    <button
                      type="button"
                      onClick={addFormRow}
                      className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      <Plus className="h-3 w-3" />
                      Add Row
                    </button>
                  </div>

                  <div className="mt-2 space-y-2">
                    {/* Table header */}
                    <div className="grid grid-cols-[1fr_100px_80px_100px_80px_32px] gap-2 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      <span>Product</span>
                      <span>SKU</span>
                      <span className="text-right">Qty</span>
                      <span className="text-right">Unit Cost</span>
                      <span className="text-right">Total</span>
                      <span />
                    </div>

                    {formItems.map((item, idx) => (
                      <div
                        key={idx}
                        className="grid grid-cols-[1fr_100px_80px_100px_80px_32px] gap-2 items-center"
                      >
                        <input
                          type="text"
                          required
                          value={item.productName}
                          onChange={(e) => updateFormItem(idx, "productName", e.target.value)}
                          className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                          placeholder="Product name"
                        />
                        <input
                          type="text"
                          value={item.sku}
                          onChange={(e) => updateFormItem(idx, "sku", e.target.value)}
                          className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm font-mono outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                          placeholder="SKU"
                        />
                        <input
                          type="number"
                          required
                          min="1"
                          value={item.quantity}
                          onChange={(e) => updateFormItem(idx, "quantity", e.target.value)}
                          className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm tabular-nums text-right outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                          placeholder="0"
                        />
                        <input
                          type="number"
                          step="0.01"
                          value={item.unitCost}
                          onChange={(e) => updateFormItem(idx, "unitCost", e.target.value)}
                          className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm tabular-nums text-right outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                          placeholder="0"
                        />
                        <div className="text-right text-sm font-medium tabular-nums text-foreground">
                          {formatCurrency(getRowTotal(item))}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeFormRow(idx)}
                          disabled={formItems.length <= 1}
                          className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}

                    {/* Total */}
                    <div className="grid grid-cols-[1fr_100px_80px_100px_80px_32px] gap-2 border-t border-border pt-2">
                      <span />
                      <span />
                      <span />
                      <span className="text-right text-xs font-semibold text-foreground">Total</span>
                      <span className="text-right text-sm font-bold tabular-nums text-foreground">
                        {formatCurrency(getFormTotal())}
                      </span>
                      <span />
                    </div>
                  </div>
                </div>

                {error && (
                  <p className="text-xs text-destructive">{error}</p>
                )}
              </div>

              <div className="mt-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Create Purchase Order
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
