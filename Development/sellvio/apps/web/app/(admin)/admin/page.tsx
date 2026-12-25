"use client";

import { useState, useEffect } from "react";
import { getApiUrl } from "@/lib/api";
import {
  Users,
  UserCheck,
  ShoppingCart,
  TrendingUp,
  UserPlus,
  Clock,
  Loader2,
} from "lucide-react";
import { formatCurrency, formatNumber } from "@/lib/utils";

const API_URL = getApiUrl();

async function apiCall(path: string, inputData?: Record<string, unknown>) {
  const params = new URLSearchParams();
  params.set("input", JSON.stringify(inputData ?? {}));
  const res = await fetch(`${API_URL}/api/trpc/${path}?${params}`, {
    credentials: "include",
  });
  const json = await res.json();
  return json.result?.data?.json ?? json.result?.data;
}

type Metrics = {
  totalTenants: number;
  activeTenants: number;
  totalOrders: number;
  totalRevenue: number;
  todaySignups: number;
  todayOrders: number;
  planDistribution: {
    free: number;
    starter: number;
    growth: number;
    professional: number;
  };
};

type TrendPoint = {
  date: string;
  count: number;
};

export default function AdminOverviewPage() {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [trends, setTrends] = useState<TrendPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [trendsLoading, setTrendsLoading] = useState(true);

  useEffect(() => {
    apiCall("admin.metrics.overview")
      .then((data) => {
        if (data) setMetrics(data);
      })
      .finally(() => setLoading(false));

    apiCall("admin.signupTrends", { days: 30 })
      .then((data) => {
        if (data && Array.isArray(data)) setTrends(data);
      })
      .finally(() => setTrendsLoading(false));
  }, []);

  const statCards = [
    {
      title: "Total Sellers",
      value: metrics ? formatNumber(metrics.totalTenants) : "--",
      icon: Users,
      color: "text-primary",
      bgColor: "bg-primary/10",
    },
    {
      title: "Active Sellers",
      value: metrics ? formatNumber(metrics.activeTenants) : "--",
      icon: UserCheck,
      color: "text-emerald-600",
      bgColor: "bg-emerald-50",
    },
    {
      title: "Total Orders",
      value: metrics ? formatNumber(metrics.totalOrders) : "--",
      icon: ShoppingCart,
      color: "text-blue-600",
      bgColor: "bg-blue-50",
    },
    {
      title: "Total Revenue",
      value: metrics ? formatCurrency(metrics.totalRevenue) : "--",
      icon: TrendingUp,
      color: "text-indigo-600",
      bgColor: "bg-indigo-50",
    },
    {
      title: "Today's Signups",
      value: metrics ? formatNumber(metrics.todaySignups) : "--",
      icon: UserPlus,
      color: "text-purple-600",
      bgColor: "bg-purple-50",
    },
    {
      title: "Today's Orders",
      value: metrics ? formatNumber(metrics.todayOrders) : "--",
      icon: Clock,
      color: "text-amber-600",
      bgColor: "bg-amber-50",
    },
  ];

  const planBars = metrics
    ? [
        { label: "Free", count: metrics.planDistribution.free, color: "bg-gray-400" },
        { label: "Starter", count: metrics.planDistribution.starter, color: "bg-blue-500" },
        { label: "Growth", count: metrics.planDistribution.growth, color: "bg-purple-500" },
        { label: "Professional", count: metrics.planDistribution.professional, color: "bg-indigo-500" },
      ]
    : [];

  const maxPlanCount = Math.max(...planBars.map((p) => p.count), 1);
  const maxTrendCount = Math.max(...trends.map((t) => t.count), 1);

  return (
    <div className="space-y-8">
      {/* Page header */}
      <div>
        <h1 className="text-xl font-semibold text-foreground">Overview</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Platform-wide metrics and health at a glance.
        </p>
      </div>

      {/* Stats grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
            <div className="mt-3">
              {loading ? (
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              ) : (
                <p className="text-2xl font-semibold tabular-nums">
                  {stat.value}
                </p>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Signup Trends */}
      <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        <h2 className="text-sm font-semibold text-foreground">
          Signup Trends
          <span className="ml-2 text-xs font-normal text-muted-foreground">Last 30 days</span>
        </h2>
        {trendsLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : trends.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">No signups in the last 30 days.</p>
        ) : (
          <div className="mt-5">
            <div className="flex items-end gap-1" style={{ height: 160 }}>
              {trends.map((point) => {
                const heightPct = Math.max((point.count / maxTrendCount) * 100, 4);
                return (
                  <div
                    key={point.date}
                    className="group relative flex flex-1 flex-col items-center"
                    style={{ height: "100%" }}
                  >
                    <div className="flex flex-1 w-full items-end justify-center">
                      <div
                        className="w-full max-w-[20px] rounded-t bg-indigo-500 transition-all duration-200 hover:bg-indigo-600"
                        style={{ height: `${heightPct}%` }}
                      />
                    </div>
                    {/* Tooltip on hover */}
                    <div className="pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 rounded bg-foreground px-2 py-1 text-[10px] font-medium text-background opacity-0 transition-opacity group-hover:opacity-100 whitespace-nowrap">
                      {point.count} signup{point.count !== 1 ? "s" : ""}
                    </div>
                  </div>
                );
              })}
            </div>
            {/* X-axis labels (show every 5th day) */}
            <div className="mt-2 flex gap-1">
              {trends.map((point, i) => {
                const dateObj = new Date(point.date);
                const label = `${dateObj.getDate()}/${dateObj.getMonth() + 1}`;
                const showLabel = i === 0 || i === trends.length - 1 || i % 5 === 0;
                return (
                  <div key={point.date} className="flex-1 text-center">
                    {showLabel && (
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        {label}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Plan Distribution */}
      <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        <h2 className="text-sm font-semibold text-foreground">
          Plan Distribution
        </h2>
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            {planBars.map((plan) => (
              <div key={plan.label} className="flex items-center gap-4">
                <span className="w-24 text-sm text-muted-foreground">
                  {plan.label}
                </span>
                <div className="flex-1">
                  <div className="h-6 w-full rounded bg-muted">
                    <div
                      className={`h-6 rounded ${plan.color} flex items-center px-2 transition-all duration-300`}
                      style={{
                        width: `${Math.max((plan.count / maxPlanCount) * 100, 2)}%`,
                      }}
                    >
                      {plan.count > 0 && (
                        <span className="text-xs font-medium text-white tabular-nums">
                          {formatNumber(plan.count)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <span className="w-12 text-right text-sm font-medium tabular-nums text-foreground">
                  {formatNumber(plan.count)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
