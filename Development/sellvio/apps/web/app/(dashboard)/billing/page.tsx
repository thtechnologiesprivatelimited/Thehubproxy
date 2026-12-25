"use client";

import { useState, useEffect } from "react";
import { getApiUrl } from "@/lib/api";
import {
  Crown,
  Check,
  Loader2,
  ExternalLink,
  Zap,
  Package,
  ShoppingCart,
  Users,
  Warehouse,
} from "lucide-react";
import { usePermissions } from "@/lib/permissions";
import { PLANS } from "@/lib/plan-config";
import { showToast } from "@/lib/toast";

const API_URL = getApiUrl();

type UsageMetric = {
  current: number;
  limit: number;
  unlimited: boolean;
};

type PlanUsage = {
  plan: string;
  price: number;
  orders: UsageMetric;
  products: UsageMetric;
  warehouses: UsageMetric;
  teamMembers: { limit: number };
};

type PlanOption = {
  id: string;
  name: string;
  price: number;
  limits: {
    ordersPerMonth: number;
    products: number;
    teamMembers: number;
    warehouses: number;
  };
};

function getUsagePercent(current: number, limit: number): number {
  if (limit === 0 || limit >= 999999) return 0;
  return Math.min(100, Math.round((current / limit) * 100));
}

function getUsageColor(percent: number): string {
  if (percent >= 90) return "bg-red-500";
  if (percent >= 75) return "bg-yellow-500";
  return "bg-emerald-500";
}

function getUsageTextColor(percent: number): string {
  if (percent >= 90) return "text-red-600";
  if (percent >= 75) return "text-yellow-600";
  return "text-emerald-600";
}

function isUnlimited(limit: number): boolean {
  return limit >= 999999;
}

function formatLimitNum(limit: number): string {
  if (isUnlimited(limit)) return "Unlimited";
  return limit.toLocaleString("en-IN");
}

function UsageBar({
  label,
  icon: Icon,
  current,
  limit,
  unlimited,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  current: number;
  limit: number;
  unlimited: boolean;
}) {
  const percent = unlimited ? 0 : getUsagePercent(current, limit);
  const remaining = unlimited ? null : limit - current;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4 text-muted-foreground" />
          <span className="text-xs font-medium text-muted-foreground">{label}</span>
        </div>
        <span className={`text-xs font-semibold tabular-nums ${unlimited ? "text-emerald-600" : getUsageTextColor(percent)}`}>
          {unlimited
            ? "Unlimited"
            : `${current.toLocaleString("en-IN")} / ${limit.toLocaleString("en-IN")}`}
        </span>
      </div>
      {!unlimited && (
        <>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full rounded-full transition-all duration-500 ${getUsageColor(percent)}`}
              style={{ width: `${Math.max(percent, 1)}%` }}
            />
          </div>
          <p className="text-[10px] text-muted-foreground">
            {remaining !== null && remaining > 0
              ? `${remaining.toLocaleString("en-IN")} remaining`
              : "Limit reached. Upgrade to continue."}
          </p>
        </>
      )}
    </div>
  );
}

export default function BillingPage() {
  const { hasPermission } = usePermissions();
  const canManageBilling = hasPermission("billing.manage");
  const [planUsage, setPlanUsage] = useState<PlanUsage | null>(null);
  const [planOptions, setPlanOptions] = useState<PlanOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [upgrading] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams();
    params.set("input", JSON.stringify({}));

    // Fetch current plan usage; if it fails the card is hidden rather than
    // showing made-up numbers.
    fetch(`${API_URL}/api/trpc/billing.currentPlan?${params}`, { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        const usage = d.result?.data?.json ?? d.result?.data;
        if (usage && usage.plan) setPlanUsage(usage);
      })
      .catch(() => {});

    // Fetch available plans; fall back to the local plan config whenever the
    // API doesn't return a usable list (missing endpoint, error, shape drift).
    const localPlans = () =>
      Object.entries(PLANS).filter(([id]) => id !== "enterprise").map(([id, p]) => ({
        id,
        name: p.name,
        price: p.price,
        limits: {
          ordersPerMonth: typeof p.orders === "number" ? p.orders : 999999,
          products: typeof p.products === "number" ? p.products : 999999,
          teamMembers: p.team,
          warehouses: typeof p.warehouses === "number" ? p.warehouses : 999999,
        },
      }));
    fetch(`${API_URL}/api/trpc/billing.plans?${params}`, { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        const arr = d.result?.data?.json ?? d.result?.data;
        setPlanOptions(Array.isArray(arr) && arr.length > 0 ? arr : localPlans());
      })
      .catch(() => setPlanOptions(localPlans()));

    setLoading(false);
  }, []);

  // Payments are collected directly (UPI/bank/cash); plans are activated by
  // the Sellvio team from the admin panel. Upgrading opens a WhatsApp chat
  // with a prefilled request when a support number is configured.
  const handleUpgrade = (planId: string) => {
    const supportNumber = (process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP || "").replace(/\D/g, "");
    const message = `Hi, I want to change my Sellvio plan to ${planId} (currently on ${planUsage?.plan || "current"} plan).`;
    if (supportNumber) {
      window.open(`https://wa.me/${supportNumber}?text=${encodeURIComponent(message)}`, "_blank", "noopener");
    } else {
      showToast("Message us on WhatsApp to change your plan — it's activated within minutes.", "success");
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold text-foreground">Billing</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage your subscription and track usage. All features included on every plan.
        </p>
      </div>

      {/* Current Plan + Usage Card */}
      {planUsage && (
        <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
              <Crown className="h-5 w-5 text-primary" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-foreground">
                {planUsage.plan} Plan
              </h2>
              <p className="text-xs text-muted-foreground">
                {planUsage.price > 0
                  ? `₹${planUsage.price.toLocaleString("en-IN")}/month`
                  : "Free forever"}
              </p>
            </div>
          </div>

          {/* Usage Bars */}
          <div className="mt-6 grid gap-5 sm:grid-cols-2">
            <UsageBar
              label="Orders this month"
              icon={ShoppingCart}
              current={planUsage.orders.current}
              limit={planUsage.orders.limit}
              unlimited={planUsage.orders.unlimited}
            />
            <UsageBar
              label="Products"
              icon={Package}
              current={planUsage.products.current}
              limit={planUsage.products.limit}
              unlimited={planUsage.products.unlimited}
            />
            <UsageBar
              label="Warehouses"
              icon={Warehouse}
              current={planUsage.warehouses.current}
              limit={planUsage.warehouses.limit}
              unlimited={planUsage.warehouses.unlimited}
            />
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-muted-foreground" />
                  <span className="text-xs font-medium text-muted-foreground">Team members</span>
                </div>
                <span className="text-xs font-semibold tabular-nums text-muted-foreground">
                  Up to {planUsage.teamMembers.limit}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Plan Cards Grid */}
      <div>
        <h2 className="text-base font-semibold text-foreground">
          Choose a plan
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          All features included on every plan — only limits differ. Upgrade anytime.
        </p>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {planOptions.map((plan) => {
            const isCurrent = planUsage?.plan.toLowerCase() === plan.name.toLowerCase();
            const isPopular = plan.id === "growth";

            return (
              <div
                key={plan.id}
                className={`relative flex flex-col rounded-xl border p-5 transition-shadow ${
                  isPopular
                    ? "border-primary shadow-[0_0_0_1px_rgba(79,70,229,0.3),0_4px_8px_rgba(79,70,229,0.08)]"
                    : isCurrent
                      ? "border-border bg-card"
                      : "border-border bg-card hover:shadow-[0_2px_4px_rgba(0,0,0,0.04)]"
                }`}
              >
                {/* Popular Badge */}
                {isPopular && (
                  <div className="absolute -top-2.5 left-1/2 -translate-x-1/2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-primary px-3 py-0.5 text-[10px] font-semibold text-primary-foreground">
                      <Zap className="h-3 w-3" />
                      Most Popular
                    </span>
                  </div>
                )}

                {/* Plan Name */}
                <h3 className="text-sm font-semibold text-foreground">
                  {plan.name}
                </h3>

                {/* Price */}
                <div className="mt-3">
                  <span className="text-2xl font-bold tabular-nums text-foreground">
                    {plan.price === 0
                      ? "Free"
                      : `₹${plan.price.toLocaleString("en-IN")}`}
                  </span>
                  {plan.price > 0 && (
                    <span className="text-xs text-muted-foreground">
                      /month
                    </span>
                  )}
                </div>

                {/* Limits */}
                <ul className="mt-4 flex-1 space-y-2">
                  <li className="flex items-start gap-2 text-xs text-muted-foreground">
                    <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
                    {formatLimitNum(plan.limits.ordersPerMonth)} orders/month
                  </li>
                  <li className="flex items-start gap-2 text-xs text-muted-foreground">
                    <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
                    {formatLimitNum(plan.limits.products)} products
                  </li>
                  <li className="flex items-start gap-2 text-xs text-muted-foreground">
                    <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
                    {plan.limits.teamMembers} team member{plan.limits.teamMembers > 1 ? "s" : ""}
                  </li>
                  <li className="flex items-start gap-2 text-xs text-muted-foreground">
                    <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
                    {formatLimitNum(plan.limits.warehouses)} warehouse{!isUnlimited(plan.limits.warehouses) && plan.limits.warehouses > 1 ? "s" : isUnlimited(plan.limits.warehouses) ? "s" : ""}
                  </li>
                  <li className="flex items-start gap-2 text-xs text-muted-foreground">
                    <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
                    All channels and features
                  </li>
                </ul>

                {/* CTA */}
                <div className="mt-5">
                  {isCurrent ? (
                    <div className="flex h-9 items-center justify-center rounded-lg border border-border text-xs font-medium text-muted-foreground">
                      Current Plan
                    </div>
                  ) : canManageBilling ? (
                    <button
                      onClick={() => handleUpgrade(plan.id)}
                      disabled={upgrading === plan.id}
                      className={`flex h-9 w-full items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 ${
                        isPopular
                          ? "bg-primary text-primary-foreground hover:bg-primary/90"
                          : "border border-border bg-card text-foreground hover:bg-muted"
                      }`}
                    >
                      {upgrading === plan.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <>
                          <ExternalLink className="h-3 w-3" />
                          {plan.price === 0 ? "Downgrade" : "Upgrade"}
                        </>
                      )}
                    </button>
                  ) : (
                    <div className="flex h-9 items-center justify-center rounded-lg border border-border text-xs font-medium text-muted-foreground">
                      Contact owner to change plan
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* FAQ / Info */}
      <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        <h2 className="text-sm font-semibold text-foreground">
          Frequently Asked Questions
        </h2>
        <div className="mt-4 space-y-4">
          <div>
            <p className="text-xs font-medium text-foreground">
              What happens when I hit my order limit?
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              You can still view and manage existing orders, but new orders
              won&apos;t sync from channels until you upgrade or wait for the
              next billing cycle.
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-foreground">
              Are all features available on the Free plan?
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Yes. Every feature is available on every plan including all sales channels,
              shipping, analytics, and integrations. Plans only differ in usage limits
              (orders, products, team members, warehouses).
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-foreground">
              Can I change plans anytime?
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Yes. Message us with the plan you want and it&rsquo;s activated
              within minutes. Downgrades apply at the end of your current
              billing period.
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-foreground">
              How does payment work?
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Pay directly via UPI or bank transfer. Once we confirm your
              payment, your plan is activated by our team &mdash; no card
              details ever touch Sellvio.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
