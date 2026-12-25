"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getApiUrl } from "@/lib/api";
import {
  ShoppingCart,
  Package,
  AlertTriangle,
  X,
  Loader2,
  CheckCircle2,
  Circle,
  PlugZap,
  Warehouse,
  ArrowRight,
  Info,
  Wrench,
  Sparkles,
} from "lucide-react";
import { formatCurrency, formatNumber } from "@/lib/utils";
import { useSession } from "@/lib/auth-client";
import { useAbortSignal } from "@/lib/use-abort-signal";
import { DashboardProfit } from "@/components/dashboard-profit";

const API_URL = getApiUrl();

async function apiCall(path: string, signal?: AbortSignal) {
  const params = new URLSearchParams();
  params.set("input", JSON.stringify({}));
  const res = await fetch(`${API_URL}/api/trpc/${path}?${params}`, {
    credentials: "include",
    signal,
  });
  const json = await res.json();
  return json.result?.data?.json ?? json.result?.data;
}

type Stats = {
  totalOrders: number;
  pendingOrders: number;
  todayOrders: number;
  totalRevenue: number;
  todayRevenue: number;
};

export default function DashboardPage() {
  const router = useRouter();
  const { data: session } = useSession();
  const getSignal = useAbortSignal();
  const [stats, setStats] = useState<Stats | null>(null);
  const [lowStock, setLowStock] = useState(0);
  const [loading, setLoading] = useState(true);
  const [fraudAlerts, setFraudAlerts] = useState<any[]>([]);
  const [slaAlerts, setSlaAlerts] = useState<any[]>([]);
  const [alerts, setAlerts] = useState({ fraud: true, sla: true });
  const [error, setError] = useState<string | null>(null);
  const [onboarding, setOnboarding] = useState<{ channels: number; products: number; warehouses: number } | null>(null);
  const [platformAnnouncements, setPlatformAnnouncements] = useState<{ id: string; title: string; message: string; type: string }[]>([]);
  const [dismissedAnnouncements, setDismissedAnnouncements] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!session?.user) {
      setLoading(false);
      return;
    }

    const signal = getSignal();

    Promise.all([
      apiCall("orders.stats", signal),
      apiCall("inventory.lowStockCount", signal),
      apiCall("channels.activeCount", signal),
      apiCall("products.count", signal),
      apiCall("warehouses.count", signal),
    ])
      .then(([s, ls, ch, pr, wh]) => {
        if (signal.aborted) return;
        if (s) setStats(s);
        setLowStock(ls ?? 0);
        setOnboarding({ channels: ch ?? 0, products: pr ?? 0, warehouses: wh ?? 0 });
      })
      .catch(() => {
        if (signal.aborted) return;
        setError("Could not load some dashboard data. Refresh to try again.");
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });

    // Fetch pending fraud checks
    const fraudParams = new URLSearchParams();
    fraudParams.set("input", JSON.stringify({ page: 1, pageSize: 5, pendingReview: true }));
    fetch(`${API_URL}/api/trpc/cod.fraudChecks?${fraudParams}`, { credentials: "include", signal })
      .then(r => r.json())
      .then(d => {
        if (signal.aborted) return;
        if ((d.result?.data?.json || d.result?.data)?.data) setFraudAlerts(d.result.data.json.data);
      })
      .catch(() => {});

    // Fetch SLA breaches
    const slaParams = new URLSearchParams();
    slaParams.set("input", JSON.stringify({ page: 1, pageSize: 5 }));
    fetch(`${API_URL}/api/trpc/orders.slaBreached?${slaParams}`, { credentials: "include", signal })
      .then(r => r.json())
      .then(d => {
        if (signal.aborted) return;
        if ((d.result?.data?.json || d.result?.data)?.data) setSlaAlerts(d.result.data.json.data);
      })
      .catch(() => {});

    // Fetch platform announcements
    const annParams = new URLSearchParams();
    annParams.set("input", JSON.stringify({}));
    fetch(`${API_URL}/api/trpc/admin.announcements.active?${annParams}`, { credentials: "include", signal })
      .then(r => r.json())
      .then(d => {
        if (signal.aborted) return;
        const parsed = d.result?.data?.json || d.result?.data;
        if (Array.isArray(parsed)) setPlatformAnnouncements(parsed);
      })
      .catch(() => {});
  }, [session]);

  if (!session?.user) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-bg">
          <Package className="h-6 w-6 text-primary" />
        </div>
        <h1 className="mt-5 text-xl font-semibold">Welcome to Sellvio</h1>
        <p className="mt-2 text-[13px] text-text3">
          Sign in to manage your orders, products, and channels.
        </p>
        <Link
          href="/login"
          className="mt-6 flex h-9 items-center rounded-md bg-primary px-6 text-[13px] font-medium text-primary-foreground hover:opacity-90"
        >
          Sign In
        </Link>
      </div>
    );
  }

  const toShipCount = stats?.pendingOrders ?? 0;

  const isNewUser = onboarding && onboarding.channels === 0 && onboarding.products === 0;
  const onboardingSteps = onboarding
    ? [
        { label: "Create your account", done: true, href: "#", icon: CheckCircle2 },
        { label: "Connect a sales channel", done: onboarding.channels > 0, href: "/channels", icon: PlugZap },
        { label: "Add your first product", done: onboarding.products > 0, href: "/products", icon: Package },
        { label: "Set up a warehouse", done: onboarding.warehouses > 0, href: "/settings", icon: Warehouse },
      ]
    : [];
  const onboardingDone = onboardingSteps.filter((s) => s.done).length;

  return (
    <div>
      {/* Onboarding Checklist */}
      {isNewUser && (
        <div className="mb-4 rounded-xl border border-accent-border bg-accent-bg p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-foreground">Welcome to Sellvio!</h2>
              <p className="mt-0.5 text-xs text-text3">Complete these steps to get started selling</p>
            </div>
            <span className="text-xs font-semibold text-primary">{onboardingDone}/4 done</span>
          </div>
          <div className="mt-4 flex h-1.5 overflow-hidden rounded-full bg-primary/20">
            <div
              className="rounded-full bg-primary transition-all duration-300"
              style={{ width: `${(onboardingDone / 4) * 100}%` }}
            />
          </div>
          <div className="mt-4 space-y-2">
            {onboardingSteps.map((step) => (
              <Link
                key={step.label}
                href={step.href}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-xs font-medium transition-colors ${
                  step.done
                    ? "text-text3"
                    : "bg-card border border-border text-foreground hover:border-primary"
                }`}
              >
                {step.done ? (
                  <CheckCircle2 className="h-4 w-4 text-green shrink-0" />
                ) : (
                  <Circle className="h-4 w-4 text-text4 shrink-0" />
                )}
                <span className={step.done ? "line-through" : ""}>{step.label}</span>
                {!step.done && <ArrowRight className="ml-auto h-3.5 w-3.5 text-text4" />}
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Platform Announcements */}
      {platformAnnouncements.filter(a => !dismissedAnnouncements.has(a.id)).map((ann) => {
        const annColors: Record<string, { border: string; bg: string; text: string; icon: typeof Info }> = {
          info: { border: "border-blue-200", bg: "bg-blue-50", text: "text-blue-800", icon: Info },
          warning: { border: "border-amber-200", bg: "bg-amber-50", text: "text-amber-800", icon: AlertTriangle },
          maintenance: { border: "border-orange-200", bg: "bg-orange-50", text: "text-orange-800", icon: Wrench },
          feature: { border: "border-purple-200", bg: "bg-purple-50", text: "text-purple-800", icon: Sparkles },
        };
        const style = (annColors[ann.type] || annColors["info"])!;
        const AnnIcon = style.icon;
        return (
          <div key={ann.id} className={`mb-2 flex items-start gap-3 rounded-lg border ${style.border} ${style.bg} px-4 py-3`}>
            <AnnIcon className={`mt-0.5 h-4 w-4 shrink-0 ${style.text}`} />
            <div className="flex-1">
              <p className={`text-xs font-semibold ${style.text}`}>{ann.title}</p>
              <p className={`mt-0.5 text-xs ${style.text} opacity-80`}>{ann.message}</p>
            </div>
            <button
              onClick={() => setDismissedAnnouncements(prev => new Set(prev).add(ann.id))}
              className={`shrink-0 opacity-50 hover:opacity-80 ${style.text}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}

      {/* Error Banner */}
      {error && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-xs font-medium text-text3">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-text4" />
          <span>{error}</span>
          <button
            onClick={() => window.location.reload()}
            className="ml-auto shrink-0 rounded px-2 py-1 text-[10px] font-semibold text-primary hover:underline"
          >
            Refresh
          </button>
          <button
            onClick={() => setError(null)}
            className="flex h-7 w-7 items-center justify-center opacity-35 hover:opacity-70"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Alerts */}
      {alerts.fraud && fraudAlerts.length > 0 && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border border-red-border bg-red-bg px-4 py-2 text-xs font-medium text-[#991b1b]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <b>Fraud</b>
          <span>-- #{fraudAlerts[0].orderNumber || fraudAlerts[0].id} {fraudAlerts[0].customerPhone ? `phone ${fraudAlerts[0].customerPhone}` : ""} risk score {fraudAlerts[0].riskScore ?? "high"}{fraudAlerts.length > 1 ? ` (+${fraudAlerts.length - 1} more)` : ""}</span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
              onClick={() => router.push(`/orders/${fraudAlerts[0].id}`)}
              className="min-h-7 rounded px-2 py-1 text-[10px] font-semibold text-primary-foreground bg-red"
            >
              Review
            </button>
            <button
              onClick={() => setAlerts(a => ({ ...a, fraud: false }))}
              className="flex h-7 w-7 items-center justify-center opacity-35 hover:opacity-70"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
      {alerts.sla && slaAlerts.length > 0 && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border border-yellow-border bg-yellow-bg px-4 py-2 text-xs font-medium text-[#92400e]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <b>SLA</b>
          <span>-- {slaAlerts.length} {slaAlerts.length === 1 ? "order" : "orders"} past SLA deadline</span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
              onClick={() => router.push("/orders")}
              className="min-h-7 rounded px-2 py-1 text-[10px] font-semibold text-primary-foreground bg-primary"
            >
              Process
            </button>
            <button
              onClick={() => setAlerts(a => ({ ...a, sla: false }))}
              className="flex h-7 w-7 items-center justify-center opacity-35 hover:opacity-70"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Stats Grid */}
      <div className="my-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {/* New Orders */}
        <div className="cursor-pointer rounded-lg border border-border bg-card p-4 transition-all duration-150 hover:border-accent-border hover:shadow-[0_1px_2px_rgba(0,0,0,0.04),0_2px_4px_rgba(0,0,0,0.04)]">
          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
            New Orders
          </div>
          <div className="mt-1 text-xl font-bold leading-tight tracking-[-0.5px]">
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin text-text4" />
            ) : (
              stats ? formatNumber(stats.todayOrders) : "0"
            )}
          </div>
          <div className="mt-1 text-[10px] text-text4">
            {stats ? `${formatNumber(stats.totalOrders)} total` : "No data"}
          </div>
        </div>

        {/* To Ship */}
        <div className="cursor-pointer rounded-lg border border-border bg-card p-4 transition-all duration-150 hover:border-accent-border hover:shadow-[0_1px_2px_rgba(0,0,0,0.04),0_2px_4px_rgba(0,0,0,0.04)]">
          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
            To Ship
          </div>
          <div className={`mt-1 text-xl font-bold leading-tight tracking-[-0.5px] ${toShipCount > 5 ? "text-orange" : ""}`}>
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin text-text4" />
            ) : (
              formatNumber(toShipCount)
            )}
          </div>
          <div className="mt-1 text-[10px] text-text4">
            {toShipCount > 3 ? `${Math.min(3, toShipCount)} nearing SLA` : "On track"}
          </div>
        </div>

        {/* Revenue */}
        <div className="cursor-pointer rounded-lg border border-border bg-card p-4 transition-all duration-150 hover:border-accent-border hover:shadow-[0_1px_2px_rgba(0,0,0,0.04),0_2px_4px_rgba(0,0,0,0.04)]">
          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
            Revenue
          </div>
          <div className="mt-1 text-xl font-bold leading-tight tracking-[-0.5px]">
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin text-text4" />
            ) : (
              stats ? formatCurrency(stats.todayRevenue) : "₹0"
            )}
          </div>
          <div className="mt-1 text-[10px] text-text4">
            {stats ? `${formatCurrency(stats.totalRevenue)} total` : "No data"}
          </div>
        </div>

        {/* Low Stock */}
        <div className="cursor-pointer rounded-lg border border-border bg-card p-4 transition-all duration-150 hover:border-accent-border hover:shadow-[0_1px_2px_rgba(0,0,0,0.04),0_2px_4px_rgba(0,0,0,0.04)]">
          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
            Low Stock
          </div>
          <div className={`mt-1 text-xl font-bold leading-tight tracking-[-0.5px] ${lowStock > 0 ? "text-red" : ""}`}>
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin text-text4" />
            ) : (
              formatNumber(lowStock)
            )}
          </div>
          <div className="mt-1 text-[10px] text-text4">
            {lowStock > 0 ? "Needs attention" : "All stocked"}
          </div>
        </div>
      </div>

      <DashboardProfit />

      {/* Quick Actions */}
      <div className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-[13px] font-semibold">Quick Actions</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link
            href="/channels"
            className="flex h-7 items-center gap-1.5 rounded-md border border-border2 bg-card px-2 text-[10px] font-semibold text-text2 hover:bg-background"
          >
            Connect a channel
          </Link>
          <Link
            href="/products"
            className="flex h-7 items-center gap-1.5 rounded-md border border-border2 bg-card px-2 text-[10px] font-semibold text-text2 hover:bg-background"
          >
            Add a product
          </Link>
          <Link
            href="/orders"
            className="flex h-7 items-center gap-1.5 rounded-md bg-primary px-2 text-[10px] font-semibold text-primary-foreground hover:opacity-90"
          >
            View all orders
          </Link>
        </div>
      </div>

      {/* Overview Section */}
      {!loading && stats && stats.totalOrders > 0 && (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Total Orders</div>
            <div className="mt-1 text-xl font-bold tracking-[-0.5px]">{formatNumber(stats.totalOrders)}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Total Revenue</div>
            <div className="mt-1 text-xl font-bold tracking-[-0.5px]">{formatCurrency(stats.totalRevenue)}</div>
          </div>
        </div>
      )}

      {!loading && (!stats || stats.totalOrders === 0) && (
        <div className="mt-4 flex flex-col items-center justify-center rounded-lg border border-border bg-card py-12 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-background">
            <ShoppingCart className="h-5 w-5 text-text4" />
          </div>
          <p className="mt-3 text-[13px] font-semibold text-foreground">No orders yet</p>
          <p className="mt-1 text-[10px] text-text4">
            Connect a sales channel to start receiving orders.
          </p>
        </div>
      )}
    </div>
  );
}
