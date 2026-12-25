"use client";

import { useEffect, useState, useCallback } from "react";
import { getApiUrl } from "@/lib/api";
import {
  ShoppingCart,
  TrendingUp,
  Clock,
  CreditCard,
  PlugZap,
  AlertTriangle,
  Loader2,
  Download,
} from "lucide-react";
import { formatCurrency, formatNumber } from "@/lib/utils";
import { showToast } from "@/lib/toast";
import { ProfitReport } from "@/components/profit-report";

const API_URL = getApiUrl();

async function apiCall(path: string, params?: Record<string, unknown>) {
  const searchParams = new URLSearchParams();
  searchParams.set("input", JSON.stringify(params ?? {}));
  const res = await fetch(`${API_URL}/api/trpc/${path}?${searchParams}`, {
    credentials: "include",
  });
  const json = await res.json();
  return json.result?.data?.json ?? json.result?.data;
}

interface ChannelBreakdown {
  channel: string;
  count: number;
  revenue: number;
}

interface OrderStats {
  totalOrders: number;
  pendingOrders: number;
  todayOrders: number;
  totalRevenue: number;
  todayRevenue: number;
  channelBreakdown?: ChannelBreakdown[];
}

interface AnalyticsData {
  stats: OrderStats;
  lowStockCount: number;
  activeChannels: number;
}

type DateRange = "today" | "7d" | "30d" | "90d" | "all";

function getDateRange(range: DateRange): { from?: string; to?: string } {
  if (range === "all") return {};
  const now = new Date();
  const to = now.toISOString();
  const from = new Date();
  switch (range) {
    case "today":
      from.setHours(0, 0, 0, 0);
      break;
    case "7d":
      from.setDate(from.getDate() - 7);
      break;
    case "30d":
      from.setDate(from.getDate() - 30);
      break;
    case "90d":
      from.setDate(from.getDate() - 90);
      break;
  }
  return { from: from.toISOString(), to };
}

const CARD_SHADOW =
  "shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]";

const DATE_RANGES: { label: string; value: DateRange }[] = [
  { label: "Today", value: "today" },
  { label: "7 Days", value: "7d" },
  { label: "30 Days", value: "30d" },
  { label: "90 Days", value: "90d" },
  { label: "All Time", value: "all" },
];

const CHANNELS = [
  "All Channels",
  "shopify",
  "amazon",
  "flipkart",
  "meesho",
  "ondc",
  "manual",
];

export default function AnalyticsPage() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [dateRange, setDateRange] = useState<DateRange>("all");
  const [channel, setChannel] = useState<string>("All Channels");

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const { from, to } = getDateRange(dateRange);
      const statsParams: Record<string, unknown> = {};
      if (from) statsParams.from = from;
      if (to) statsParams.to = to;
      if (channel !== "All Channels") statsParams.channel = channel;

      const [stats, lowStockCount, activeChannels] = await Promise.all([
        apiCall("orders.stats", statsParams),
        apiCall("inventory.lowStockCount"),
        apiCall("channels.activeCount"),
      ]);

      setData({
        stats: stats ?? {
          totalOrders: 0,
          pendingOrders: 0,
          todayOrders: 0,
          totalRevenue: 0,
          todayRevenue: 0,
          channelBreakdown: [],
        },
        lowStockCount: lowStockCount ?? 0,
        activeChannels: activeChannels ?? 0,
      });
    } catch {
      showToast("Failed to load analytics", "error");
      setData({
        stats: {
          totalOrders: 0,
          pendingOrders: 0,
          todayOrders: 0,
          totalRevenue: 0,
          todayRevenue: 0,
          channelBreakdown: [],
        },
        lowStockCount: 0,
        activeChannels: 0,
      });
    } finally {
      setLoading(false);
    }
  }, [dateRange, channel]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleExportCsv = () => {
    if (!data) return;
    const { stats } = data;
    const rows = [
      ["Metric", "Value"],
      ["Total Orders", String(stats.totalOrders)],
      ["Pending Orders", String(stats.pendingOrders)],
      ["Today's Orders", String(stats.todayOrders)],
      ["Total Revenue", String(stats.totalRevenue)],
      ["Today's Revenue", String(stats.todayRevenue)],
      ["Active Channels", String(data.activeChannels)],
      ["Low Stock Items", String(data.lowStockCount)],
      ["", ""],
      ["Channel Breakdown", ""],
      ["Channel", "Orders", "Revenue"],
    ];
    for (const ch of stats.channelBreakdown || []) {
      rows.push([ch.channel, String(ch.count), String(ch.revenue)]);
    }
    const csvContent = rows.map((r) => r.join(",")).join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sellvio-analytics-${dateRange}-${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading && !data) {
    return (
      <div className="space-y-8">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Analytics</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Sales analytics and insights.
          </p>
        </div>
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  const { stats, lowStockCount, activeChannels } = data!;

  const statCards = [
    {
      title: "Total Orders",
      value: formatNumber(stats.totalOrders),
      icon: ShoppingCart,
      bgColor: "bg-primary/10",
      color: "text-primary",
    },
    {
      title: "Total Revenue",
      value: formatCurrency(stats.totalRevenue),
      icon: TrendingUp,
      bgColor: "bg-emerald-500/10",
      color: "text-emerald-600",
    },
    {
      title: "Today's Orders",
      value: formatNumber(stats.todayOrders),
      icon: Clock,
      bgColor: "bg-blue-500/10",
      color: "text-blue-600",
    },
    {
      title: "Today's Revenue",
      value: formatCurrency(stats.todayRevenue),
      icon: CreditCard,
      bgColor: "bg-indigo-500/10",
      color: "text-indigo-600",
    },
    {
      title: "Active Channels",
      value: formatNumber(activeChannels),
      icon: PlugZap,
      bgColor: "bg-purple-500/10",
      color: "text-purple-600",
    },
    {
      title: "Low Stock Items",
      value: formatNumber(lowStockCount),
      icon: AlertTriangle,
      bgColor: "bg-red-500/10",
      color: "text-red-600",
    },
  ];

  const deliveredOrders = Math.max(
    stats.totalOrders - stats.pendingOrders,
    0
  );
  const cancelledOrders = 0;
  const maxOrderBar = Math.max(
    stats.pendingOrders,
    deliveredOrders,
    cancelledOrders,
    1
  );

  const orderBars = [
    {
      label: "Pending",
      count: stats.pendingOrders,
      barColor: "bg-primary",
    },
    {
      label: "Delivered",
      count: deliveredOrders,
      barColor: "bg-emerald-500",
    },
    {
      label: "Cancelled",
      count: cancelledOrders,
      barColor: "bg-red-500",
    },
  ];

  const insights = [
    {
      dotColor: "bg-primary",
      text: `You have ${formatNumber(stats.pendingOrders)} orders waiting to be processed`,
    },
    {
      dotColor: "bg-blue-500",
      text: `Today you received ${formatNumber(stats.todayOrders)} new orders`,
    },
    {
      dotColor: "bg-red-500",
      text: `${formatNumber(lowStockCount)} products need restocking`,
    },
    {
      dotColor: "bg-purple-500",
      text: `${formatNumber(activeChannels)} sales channels are active`,
    },
  ];

  const channelBreakdown = stats.channelBreakdown || [];

  return (
    <div className="space-y-8">
      {/* Header with filters */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Analytics</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Sales analytics and insights.
          </p>
        </div>

      <ProfitReport />
        <div className="flex flex-wrap items-center gap-2">
          {/* Date range selector */}
          <div className="flex items-center rounded-lg border border-border bg-card">
            {DATE_RANGES.map((range) => (
              <button
                key={range.value}
                onClick={() => setDateRange(range.value)}
                className={`px-3 py-1.5 text-xs font-medium transition-all duration-100 first:rounded-l-lg last:rounded-r-lg ${
                  dateRange === range.value
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {range.label}
              </button>
            ))}
          </div>

          {/* Channel filter */}
          <select
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            className="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground focus:border-primary focus:outline-none"
          >
            {CHANNELS.map((ch) => (
              <option key={ch} value={ch}>
                {ch === "All Channels"
                  ? ch
                  : ch.charAt(0).toUpperCase() + ch.slice(1)}
              </option>
            ))}
          </select>

          {/* Export CSV */}
          <button
            onClick={handleExportCsv}
            className="flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-muted-foreground transition-all duration-100 hover:text-foreground"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Loading overlay for filter changes */}
      {loading && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Updating...
        </div>
      )}

      {/* Row 1: Stat Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.title}
              className={`rounded-xl border border-border bg-card p-5 ${CARD_SHADOW}`}
            >
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  {card.title}
                </p>
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-lg ${card.bgColor}`}
                >
                  <Icon className={`h-[18px] w-[18px] ${card.color}`} />
                </div>
              </div>
              <p className="mt-3 text-2xl font-semibold tabular-nums">
                {card.value}
              </p>
            </div>
          );
        })}
      </div>

      {/* Row 2: Breakdown + Channel Performance */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Order Status Breakdown */}
        <div
          className={`rounded-xl border border-border bg-card p-6 ${CARD_SHADOW}`}
        >
          <h2 className="text-sm font-semibold text-foreground">
            Order Status Breakdown
          </h2>
          <div className="mt-5 space-y-4">
            {orderBars.map((bar) => {
              const pct =
                maxOrderBar > 0
                  ? Math.round((bar.count / maxOrderBar) * 100)
                  : 0;
              return (
                <div key={bar.label}>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {bar.label}
                    </span>
                    <span className="text-sm font-medium tabular-nums">
                      {formatNumber(bar.count)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full rounded-full bg-muted">
                    <div
                      className={`h-2 rounded-full ${bar.barColor}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Channel Performance */}
        <div
          className={`rounded-xl border border-border bg-card p-6 ${CARD_SHADOW}`}
        >
          <h2 className="text-sm font-semibold text-foreground">
            Channel Performance
          </h2>
          {channelBreakdown.length > 0 ? (
            <div className="mt-5 space-y-3">
              {channelBreakdown.map((ch) => {
                const maxCount = Math.max(
                  ...channelBreakdown.map((c) => c.count),
                  1
                );
                const pct = Math.round((ch.count / maxCount) * 100);
                return (
                  <div key={ch.channel}>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium capitalize text-foreground">
                        {ch.channel}
                      </span>
                      <div className="flex items-center gap-3">
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {formatNumber(ch.count)} orders
                        </span>
                        <span className="text-xs font-medium tabular-nums text-foreground">
                          {formatCurrency(ch.revenue)}
                        </span>
                      </div>
                    </div>
                    <div className="mt-1.5 h-2 w-full rounded-full bg-muted">
                      <div
                        className="h-2 rounded-full bg-primary"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-5 text-sm text-muted-foreground">
              No channel data available for this period.
            </p>
          )}
        </div>
      </div>

      {/* Row 3: Quick Insights */}
      <div
        className={`rounded-xl border border-border bg-card p-6 ${CARD_SHADOW}`}
      >
        <h2 className="text-sm font-semibold text-foreground">
          Quick Insights
        </h2>
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {insights.map((insight, i) => (
            <div key={i} className="flex items-start gap-3">
              <div
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${insight.dotColor}`}
              />
              <p className="text-sm text-muted-foreground">{insight.text}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
