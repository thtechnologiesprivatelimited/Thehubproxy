"use client";

import { useState, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";
import {
  ArrowLeft,
  ShoppingCart,
  Package,
  TrendingUp,
  PlugZap,
  Loader2,
  Save,
  Trash2,
  Eye,
  ChevronLeft,
  ChevronRight,
  LogOut,
  KeyRound,
} from "lucide-react";
import { formatCurrency, formatNumber } from "@/lib/utils";

type Channel = {
  id: string;
  type: string;
  name: string;
  status: string;
  lastSyncAt: string | null;
};

type TeamMember = {
  id: string;
  name: string;
  email: string;
  role: string;
};

type Product = {
  id: string;
  name: string;
  sku: string;
  price: string;
  isActive: boolean;
  category: string | null;
  createdAt: string;
};

type TenantDetail = {
  id: string;
  name: string;
  plan: string;
  isActive: boolean;
  approvedAt: string | null;
  email: string;
  phone: string | null;
  gstNumber: string | null;
  panNumber: string | null;
  address: string | null;
  createdAt: string;
  orderCount: number;
  productCount: number;
  totalRevenue: number;
  channels: Channel[];
  users: TeamMember[];
};

const planBadgeColors: Record<string, string> = {
  free: "bg-gray-100 text-gray-700",
  starter: "bg-blue-50 text-blue-700",
  growth: "bg-purple-50 text-purple-700",
  professional: "bg-indigo-50 text-indigo-700",
};

const statusBadgeColors: Record<string, string> = {
  active: "bg-emerald-50 text-emerald-700",
  connected: "bg-emerald-50 text-emerald-700",
  disconnected: "bg-red-50 text-red-700",
  error: "bg-red-50 text-red-700",
  pending: "bg-amber-50 text-amber-700",
};

const roleBadgeColors: Record<string, string> = {
  owner: "bg-indigo-50 text-indigo-700",
  admin: "bg-purple-50 text-purple-700",
  member: "bg-gray-100 text-gray-700",
};

const plans = ["free", "starter", "growth", "professional"];

type BillingEntry = {
  id: string;
  action: string;
  details: Record<string, unknown> | null;
  createdAt: string;
  userName: string;
};

type Tab = "info" | "products" | "orders" | "channels" | "billing";

export default function AdminSellerDetailPage() {
  const params = useParams();
  const router = useRouter();
  const tenantId = params.id as string;

  const [tenant, setTenant] = useState<TenantDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState("");
  const [savingPlan, setSavingPlan] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("info");

  // Products state
  const [productsData, setProductsData] = useState<{ data: Product[]; total: number; totalPages: number } | null>(null);
  const [productsPage, setProductsPage] = useState(1);
  const [productsLoading, setProductsLoading] = useState(false);

  // Delete state
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);

  // Impersonate state
  const [impersonating, setImpersonating] = useState(false);

  // Force logout / reset password state
  const [forcingLogout, setForcingLogout] = useState<string | null>(null);
  const [showResetModal, setShowResetModal] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [resettingPassword, setResettingPassword] = useState(false);

  // Billing state
  const [billingData, setBillingData] = useState<{ currentPlan: string; planChanges: BillingEntry[] } | null>(null);
  const [billingLoading, setBillingLoading] = useState(false);

  const fetchTenant = async () => {
    try {
      const searchParams = new URLSearchParams();
      searchParams.set("input", JSON.stringify({ tenantId }));
      const result = await apiCall(`admin.tenants.getById?${searchParams}`);
      if (result?.json) {
        setTenant(result.json);
        setSelectedPlan(result.json.plan);
      }
    } finally {
      setLoading(false);
    }
  };

  const fetchProducts = async (page: number) => {
    setProductsLoading(true);
    try {
      const searchParams = new URLSearchParams();
      searchParams.set("input", JSON.stringify({ tenantId, page, pageSize: 20 }));
      const result = await apiCall(`admin.tenants.products?${searchParams}`);
      const parsed = result?.json || result;
      if (parsed) {
        setProductsData({ data: parsed.data || [], total: parsed.total || 0, totalPages: parsed.totalPages || 0 });
      }
    } finally {
      setProductsLoading(false);
    }
  };

  useEffect(() => {
    fetchTenant();
  }, [tenantId]);

  useEffect(() => {
    if (activeTab === "products") {
      fetchProducts(productsPage);
    }
  }, [activeTab, productsPage]);

  const handleToggle = async () => {
    setToggling(true);
    try {
      await apiCall("admin.tenants.toggle", {
        method: "POST",
        body: JSON.stringify({ tenantId }),
      });
      await fetchTenant();
    } finally {
      setToggling(false);
    }
  };

  const handleSavePlan = async () => {
    if (!tenant || selectedPlan === tenant.plan) return;
    setSavingPlan(true);
    try {
      await apiCall("admin.tenants.updatePlan", {
        method: "POST",
        body: JSON.stringify({ tenantId, plan: selectedPlan }),
      });
      await fetchTenant();
    } finally {
      setSavingPlan(false);
    }
  };

  const handleDelete = async () => {
    if (deleteConfirmText !== "DELETE") return;
    setDeleting(true);
    try {
      await apiCall("admin.tenants.delete", {
        method: "POST",
        body: JSON.stringify({ tenantId }),
      });
      router.push("/admin/sellers");
    } finally {
      setDeleting(false);
    }
  };

  const handleImpersonate = async () => {
    setImpersonating(true);
    try {
      const result = await apiCall("admin.tenants.impersonate", {
        method: "POST",
        body: JSON.stringify({ tenantId }),
      });
      const parsed = result?.json || result;
      if (parsed?.error) {
        showToast(parsed.error, "error");
        return;
      }
      if (parsed) {
        // Scope every API request to this tenant, then drop into the seller's
        // own dashboard. Identity stays the admin's — the API only honours
        // this cookie for super admins.
        document.cookie = `sellvio_view_as=${encodeURIComponent(parsed.tenantId)}; path=/; max-age=3600; samesite=lax`;
        document.cookie = `sellvio_view_as_name=${encodeURIComponent(parsed.name || "seller")}; path=/; max-age=3600; samesite=lax`;
        router.push("/dashboard");
      }
    } finally {
      setImpersonating(false);
    }
  };

  const handleForceLogout = async (userId: string) => {
    setForcingLogout(userId);
    try {
      await apiCall("admin.tenants.forceLogout", {
        method: "POST",
        body: JSON.stringify({ userId }),
      });
    } finally {
      setForcingLogout(null);
    }
  };

  const handleResetPassword = async () => {
    if (!showResetModal || newPassword.length < 8) return;
    setResettingPassword(true);
    try {
      await apiCall("admin.tenants.resetPassword", {
        method: "POST",
        body: JSON.stringify({ userId: showResetModal, newPassword }),
      });
      setShowResetModal(null);
      setNewPassword("");
    } finally {
      setResettingPassword(false);
    }
  };

  const fetchBilling = async () => {
    setBillingLoading(true);
    try {
      const searchParams = new URLSearchParams();
      searchParams.set("input", JSON.stringify({ tenantId }));
      const result = await apiCall(`admin.tenants.billingHistory?${searchParams}`);
      const parsed = result?.json || result;
      if (parsed) setBillingData(parsed);
    } finally {
      setBillingLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === "billing") {
      fetchBilling();
    }
  }, [activeTab]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!tenant) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <p className="text-sm font-medium text-foreground">Seller not found</p>
        <button
          onClick={() => router.push("/admin/sellers")}
          className="mt-4 flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Sellers
        </button>
      </div>
    );
  }

  const tenantStatus = tenant.isActive ? "Active" : (tenant.approvedAt ? "Inactive" : "Pending");

  const statCards = [
    {
      title: "Total Orders",
      value: formatNumber(tenant.orderCount),
      icon: ShoppingCart,
      color: "text-blue-600",
      bgColor: "bg-blue-50",
    },
    {
      title: "Products",
      value: formatNumber(tenant.productCount),
      icon: Package,
      color: "text-purple-600",
      bgColor: "bg-purple-50",
    },
    {
      title: "Revenue",
      value: formatCurrency(tenant.totalRevenue),
      icon: TrendingUp,
      color: "text-emerald-600",
      bgColor: "bg-emerald-50",
    },
    {
      title: "Channels",
      value: String(tenant.channels.length),
      icon: PlugZap,
      color: "text-amber-600",
      bgColor: "bg-amber-50",
    },
  ];

  const tabs: { id: Tab; label: string }[] = [
    { id: "info", label: "Info" },
    { id: "products", label: "Products" },
    { id: "orders", label: "Orders" },
    { id: "channels", label: "Channels" },
    { id: "billing", label: "Billing" },
  ];

  return (
    <div className="space-y-6">
      {/* Back button */}
      <button
        onClick={() => router.push("/admin/sellers")}
        className="flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        All Sellers
      </button>

      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold text-foreground">{tenant.name}</h1>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
            planBadgeColors[tenant.plan] || "bg-gray-100 text-gray-700"
          }`}
        >
          {tenant.plan}
        </span>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
            tenantStatus === "Active"
              ? "bg-emerald-50 text-emerald-700"
              : tenantStatus === "Pending"
                ? "bg-amber-50 text-amber-700"
                : "bg-red-50 text-red-700"
          }`}
        >
          {tenantStatus}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={handleImpersonate}
            disabled={impersonating}
            className="flex h-9 items-center gap-2 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
          >
            {impersonating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
            View as Seller
          </button>
        </div>
      </div>


      {/* Stat cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {statCards.map((stat) => (
          <div
            key={stat.title}
            className="rounded-xl border border-border bg-card p-5 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]"
          >
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                {stat.title}
              </p>
              <div
                className={`flex h-9 w-9 items-center justify-center rounded-lg ${stat.bgColor}`}
              >
                <stat.icon className={`h-[18px] w-[18px] ${stat.color}`} />
              </div>
            </div>
            <p className="mt-3 text-2xl font-semibold tabular-nums">
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-border">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-t-lg px-4 py-2.5 text-sm font-medium transition-colors ${
              activeTab === tab.id
                ? "border-b-2 border-primary bg-primary/5 text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {activeTab === "info" && (
        <>
          {/* Business Info */}
          <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
            <h2 className="text-sm font-semibold text-foreground">
              Business Information
            </h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[
                { label: "Email", value: tenant.email },
                { label: "Phone", value: tenant.phone || "--" },
                { label: "GST Number", value: tenant.gstNumber || "--" },
                { label: "PAN Number", value: tenant.panNumber || "--" },
                { label: "Address", value: tenant.address || "--" },
                {
                  label: "Joined",
                  value: new Date(tenant.createdAt).toLocaleDateString("en-IN", {
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  }),
                },
              ].map((item) => (
                <div key={item.label}>
                  <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    {item.label}
                  </p>
                  <p className="mt-1 text-sm text-foreground">{item.value}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Team Members */}
          <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
            <h2 className="text-sm font-semibold text-foreground">
              Team Members
              <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                {tenant.users.length}
              </span>
            </h2>
            {tenant.users.length > 0 ? (
              <div className="mt-4 space-y-3">
                {tenant.users.map((user) => (
                  <div
                    key={user.id}
                    className="flex items-center justify-between rounded-lg bg-muted/50 px-4 py-3"
                  >
                    <div>
                      <p className="text-sm font-medium text-foreground">
                        {user.name}
                      </p>
                      <p className="text-xs text-muted-foreground">{user.email}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleForceLogout(user.id)}
                        disabled={forcingLogout === user.id}
                        className="flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                        title="Force logout"
                      >
                        {forcingLogout === user.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <LogOut className="h-3 w-3" />
                        )}
                        Logout
                      </button>
                      <button
                        onClick={() => { setShowResetModal(user.id); setNewPassword(""); }}
                        className="flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        title="Reset password"
                      >
                        <KeyRound className="h-3 w-3" />
                        Reset
                      </button>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                          roleBadgeColors[user.role] || "bg-gray-100 text-gray-700"
                        }`}
                      >
                        {user.role}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">
                No team members found.
              </p>
            )}
          </div>

          {/* Actions */}
          <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
            <h2 className="text-sm font-semibold text-foreground">Actions</h2>
            <div className="mt-4 space-y-4">
              {/* Toggle active status */}
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    Account Status
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {tenantStatus === "Active"
                      ? "This seller account is currently active."
                      : tenantStatus === "Pending"
                        ? "This seller is awaiting approval."
                        : "This seller account has been deactivated."}
                  </p>
                </div>
                <button
                  onClick={handleToggle}
                  disabled={toggling}
                  className={`flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors disabled:opacity-50 ${
                    tenant.isActive
                      ? "bg-red-50 text-red-700 hover:bg-red-100"
                      : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                  }`}
                >
                  {toggling ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : tenant.isActive ? (
                    "Deactivate"
                  ) : (
                    "Activate"
                  )}
                </button>
              </div>

              {/* Plan override */}
              <div className="border-t border-border pt-4">
                <p className="text-sm font-medium text-foreground">Plan Override</p>
                <p className="text-xs text-muted-foreground">
                  Change this seller&apos;s subscription plan.
                </p>
                <div className="mt-3 flex items-center gap-3">
                  <select
                    value={selectedPlan}
                    onChange={(e) => setSelectedPlan(e.target.value)}
                    className="h-10 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                  >
                    {plans.map((plan) => (
                      <option key={plan} value={plan}>
                        {plan.charAt(0).toUpperCase() + plan.slice(1)}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={handleSavePlan}
                    disabled={savingPlan || selectedPlan === tenant.plan}
                    className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {savingPlan ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <>
                        <Save className="h-4 w-4" />
                        Save
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Delete seller */}
              <div className="border-t border-border pt-4">
                <p className="text-sm font-medium text-red-700">Danger Zone</p>
                <p className="text-xs text-muted-foreground">
                  Permanently delete this seller and all their data. This action cannot be undone.
                </p>
                <div className="mt-3">
                  <button
                    onClick={() => setShowDeleteDialog(true)}
                    className="flex h-10 items-center gap-2 rounded-lg bg-red-600 px-4 text-sm font-medium text-white transition-colors hover:bg-red-700"
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete Seller
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {activeTab === "products" && (
        <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <div className="border-b border-border px-5 py-4">
            <h2 className="text-sm font-semibold text-foreground">
              Products
              {productsData && (
                <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                  {productsData.total}
                </span>
              )}
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border">
                  <th className="px-5 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Name</th>
                  <th className="px-5 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">SKU</th>
                  <th className="px-5 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Category</th>
                  <th className="px-5 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Price</th>
                  <th className="px-5 py-3 text-center text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Status</th>
                  <th className="px-5 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Added</th>
                </tr>
              </thead>
              <tbody>
                {productsLoading ? (
                  <tr>
                    <td colSpan={6} className="py-16 text-center">
                      <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
                    </td>
                  </tr>
                ) : productsData && productsData.data.length > 0 ? (
                  productsData.data.map((product) => (
                    <tr key={product.id} className="border-b border-border last:border-0">
                      <td className="px-5 py-3.5 text-sm font-medium text-foreground">{product.name}</td>
                      <td className="px-5 py-3.5 text-sm text-muted-foreground font-mono">{product.sku}</td>
                      <td className="px-5 py-3.5 text-sm text-muted-foreground">{product.category || "--"}</td>
                      <td className="px-5 py-3.5 text-right text-sm tabular-nums text-foreground">
                        {formatCurrency(Number(product.price))}
                      </td>
                      <td className="px-5 py-3.5 text-center">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          product.isActive ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                        }`}>
                          {product.isActive ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-sm text-muted-foreground">
                        {new Date(product.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="py-16 text-center">
                      <div className="flex flex-col items-center gap-3">
                        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                          <Package className="h-5 w-5 text-muted-foreground" />
                        </div>
                        <p className="text-sm font-medium text-foreground">No products</p>
                        <p className="text-xs text-muted-foreground">This seller hasn&apos;t added any products yet.</p>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {productsData && productsData.totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-border px-5 py-3">
              <p className="text-xs text-muted-foreground">
                Page {productsPage} of {productsData.totalPages} ({productsData.total} products)
              </p>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setProductsPage((p) => Math.max(1, p - 1))}
                  disabled={productsPage === 1}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="px-2 text-xs tabular-nums text-muted-foreground">{productsPage} / {productsData.totalPages}</span>
                <button
                  onClick={() => setProductsPage((p) => Math.min(productsData!.totalPages, p + 1))}
                  disabled={productsPage === productsData.totalPages}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === "orders" && (
        <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <p className="text-sm text-muted-foreground">
            Orders are visible in the existing Orders admin view. Total orders: <span className="font-semibold tabular-nums text-foreground">{formatNumber(tenant.orderCount)}</span>
          </p>
        </div>
      )}

      {activeTab === "channels" && (
        <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <h2 className="text-sm font-semibold text-foreground">
            Channels
            <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
              {tenant.channels.length}
            </span>
          </h2>
          {tenant.channels.length > 0 ? (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border">
                    <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Type</th>
                    <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Name</th>
                    <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Status</th>
                    <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">Last Sync</th>
                  </tr>
                </thead>
                <tbody>
                  {tenant.channels.map((channel) => (
                    <tr key={channel.id} className="border-b border-border last:border-0">
                      <td className="px-4 py-3 text-sm capitalize text-foreground">{channel.type}</td>
                      <td className="px-4 py-3 text-sm text-foreground">{channel.name}</td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${statusBadgeColors[channel.status] || "bg-gray-100 text-gray-700"}`}>
                          {channel.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-muted-foreground">
                        {channel.lastSyncAt ? new Date(channel.lastSyncAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "Never"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">No channels connected yet.</p>
          )}
        </div>
      )}

      {activeTab === "billing" && (
        <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <h2 className="text-sm font-semibold text-foreground">
            Billing History
          </h2>
          {billingLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : billingData ? (
            <div className="mt-4 space-y-4">
              <div className="rounded-lg bg-muted/50 px-4 py-3">
                <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Current Plan
                </p>
                <p className="mt-1 text-sm font-medium capitalize text-foreground">
                  {billingData.currentPlan}
                </p>
              </div>

              {billingData.planChanges.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-border">
                        <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                          Date
                        </th>
                        <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                          Action
                        </th>
                        <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                          By
                        </th>
                        <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                          Details
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {billingData.planChanges.map((entry) => {
                        const details = entry.details as Record<string, unknown> | null;
                        return (
                          <tr key={entry.id} className="border-b border-border last:border-0">
                            <td className="px-4 py-3 text-sm text-muted-foreground tabular-nums whitespace-nowrap">
                              {new Date(entry.createdAt).toLocaleString("en-IN", {
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </td>
                            <td className="px-4 py-3 text-sm text-foreground">
                              {entry.action}
                            </td>
                            <td className="px-4 py-3 text-sm text-muted-foreground">
                              {entry.userName}
                            </td>
                            <td className="px-4 py-3 text-sm text-muted-foreground">
                              {details?.oldPlan && details?.newPlan
                                ? `${details.oldPlan} -> ${details.newPlan}`
                                : "--"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No plan changes recorded yet.
                </p>
              )}
            </div>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">Failed to load billing data.</p>
          )}
        </div>
      )}

      {/* Reset password modal */}
      {showResetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="mx-4 w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-lg">
            <h3 className="text-base font-semibold text-foreground">Reset Password</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              Set a temporary password for this user. They should change it after logging in.
            </p>
            <input
              type="text"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Enter new password (min 8 characters)"
              className="mt-4 h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
            />
            {newPassword.length > 0 && newPassword.length < 8 && (
              <p className="mt-1.5 text-xs text-red-600">Password must be at least 8 characters.</p>
            )}
            <div className="mt-4 flex items-center justify-end gap-3">
              <button
                onClick={() => { setShowResetModal(null); setNewPassword(""); }}
                className="flex h-10 items-center rounded-lg border border-input px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted"
              >
                Cancel
              </button>
              <button
                onClick={handleResetPassword}
                disabled={newPassword.length < 8 || resettingPassword}
                className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {resettingPassword ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                Reset Password
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirmation dialog */}
      {showDeleteDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="mx-4 w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-lg">
            <h3 className="text-base font-semibold text-foreground">Delete Seller</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              This will permanently delete <span className="font-medium text-foreground">{tenant.name}</span> and all their data including orders, products, channels, and team members.
            </p>
            <p className="mt-3 text-sm text-muted-foreground">
              Type <span className="font-mono font-semibold text-red-600">DELETE</span> to confirm.
            </p>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="Type DELETE"
              className="mt-3 h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2"
            />
            <div className="mt-4 flex items-center justify-end gap-3">
              <button
                onClick={() => { setShowDeleteDialog(false); setDeleteConfirmText(""); }}
                className="flex h-10 items-center rounded-lg border border-input px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={deleteConfirmText !== "DELETE" || deleting}
                className="flex h-10 items-center gap-2 rounded-lg bg-red-600 px-4 text-sm font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
