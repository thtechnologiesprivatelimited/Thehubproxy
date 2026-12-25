"use client";

import { useState, useEffect, useCallback } from "react";
import { apiCall } from "@/lib/api";
import {
  Loader2,
  Check,
  X,
  Minus,
  Power,
  Sparkles,
} from "lucide-react";
import { showToast } from "@/lib/toast";

type FeatureFlag = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  category: string;
  freePlan: boolean;
  starterPlan: boolean;
  growthPlan: boolean;
  professionalPlan: boolean;
  freeLimit: number | null;
  starterLimit: number | null;
  growthLimit: number | null;
  professionalLimit: number | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

const CATEGORY_LABELS: Record<string, string> = {
  channels: "Channels",
  operations: "Operations",
  shipping: "Shipping",
  analytics: "Analytics",
  integrations: "Integrations",
  team: "Team",
  billing: "Billing",
};

const CATEGORY_ORDER = [
  "channels",
  "operations",
  "shipping",
  "analytics",
  "integrations",
  "team",
  "billing",
];

export default function AdminFeaturesPage() {
  const [flags, setFlags] = useState<FeatureFlag[]>([]);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    message: string;
    type: "success" | "error";
  } | null>(null);

  const fetchFlags = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const data = await apiCall(`features.list?${params}`);
      if (Array.isArray(data)) {
        setFlags(data);
      }
    } catch {
      showToast("Failed to load feature flags", "error");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchFlags();
  }, [fetchFlags]);

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 4000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [toast]);

  const handleSeed = async () => {
    setSeeding(true);
    try {
      await apiCall("features.seed", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setToast({ message: "Default features initialized", type: "success" });
      fetchFlags();
    } catch {
      showToast("Failed to seed features", "error");
      setToast({
        message: "Failed to seed features",
        type: "error",
      });
    }
    setSeeding(false);
  };

  const handleToggle = async (
    flag: FeatureFlag,
    field:
      | "freePlan"
      | "starterPlan"
      | "growthPlan"
      | "professionalPlan"
      | "isActive"
  ) => {
    setUpdatingId(flag.id);
    try {
      await apiCall("features.update", {
        method: "POST",
        body: JSON.stringify({
          json: { id: flag.id, [field]: !flag[field] },
        }),
      });
      setFlags((prev) =>
        prev.map((f) =>
          f.id === flag.id ? { ...f, [field]: !f[field] } : f
        )
      );
    } catch {
      showToast("Failed to update feature", "error");
      setToast({ message: "Failed to update feature", type: "error" });
    }
    setUpdatingId(null);
  };

  // Group flags by category
  const grouped = CATEGORY_ORDER.map((cat) => ({
    category: cat,
    label: CATEGORY_LABELS[cat] || cat,
    flags: flags.filter((f) => f.category === cat),
  })).filter((g) => g.flags.length > 0);

  return (
    <div className="space-y-6">
      {/* Toast */}
      {toast && (
        <div
          className={`fixed right-4 top-20 z-50 flex items-center gap-2 rounded-lg px-4 py-3 text-sm font-medium shadow-lg ${
            toast.type === "success"
              ? "border border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border border-red-200 bg-red-50 text-red-800"
          }`}
        >
          {toast.type === "success" ? (
            <Check className="h-4 w-4" />
          ) : (
            <X className="h-4 w-4" />
          )}
          {toast.message}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">
            Feature Flags
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Control which features each plan has access to. Changes take effect
            immediately.
          </p>
        </div>
        <button
          onClick={handleSeed}
          disabled={seeding}
          className="flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
        >
          {seeding ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Sparkles className="h-4 w-4" />
          )}
          Initialize Defaults
        </button>
      </div>

      {/* Loading */}
      {loading && (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      )}

      {/* Empty state */}
      {!loading && flags.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-card/50 p-12 text-center">
          <Sparkles className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium text-foreground">
            No feature flags yet
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Click &quot;Initialize Defaults&quot; to seed the default feature
            flags for all plans.
          </p>
        </div>
      )}

      {/* Feature flags table, grouped by category */}
      {!loading &&
        grouped.map((group) => (
          <div
            key={group.category}
            className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]"
          >
            {/* Category header */}
            <div className="border-b border-border px-5 py-3">
              <h2 className="text-xs font-semibold uppercase tracking-[0.05em] text-muted-foreground">
                {group.label}
              </h2>
            </div>

            {/* Table header */}
            <div className="grid grid-cols-[1fr_72px_72px_72px_72px_64px] items-center gap-0 border-b border-border px-5 py-2">
              <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Feature
              </span>
              <span className="text-center text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Free
              </span>
              <span className="text-center text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Starter
              </span>
              <span className="text-center text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Growth
              </span>
              <span className="text-center text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Pro
              </span>
              <span className="text-center text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Active
              </span>
            </div>

            {/* Rows */}
            {group.flags.map((flag) => (
              <div
                key={flag.id}
                className={`grid grid-cols-[1fr_72px_72px_72px_72px_64px] items-center gap-0 border-b border-border px-5 py-3 last:border-b-0 ${
                  !flag.isActive ? "opacity-50" : ""
                }`}
              >
                {/* Feature name */}
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {flag.name}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {flag.key}
                  </p>
                </div>

                {/* Free toggle */}
                <div className="flex justify-center">
                  <PlanToggle
                    enabled={flag.freePlan}
                    loading={updatingId === flag.id}
                    onClick={() => handleToggle(flag, "freePlan")}
                  />
                </div>

                {/* Starter toggle */}
                <div className="flex justify-center">
                  <PlanToggle
                    enabled={flag.starterPlan}
                    loading={updatingId === flag.id}
                    onClick={() => handleToggle(flag, "starterPlan")}
                  />
                </div>

                {/* Growth toggle */}
                <div className="flex justify-center">
                  <PlanToggle
                    enabled={flag.growthPlan}
                    loading={updatingId === flag.id}
                    onClick={() => handleToggle(flag, "growthPlan")}
                  />
                </div>

                {/* Pro toggle */}
                <div className="flex justify-center">
                  <PlanToggle
                    enabled={flag.professionalPlan}
                    loading={updatingId === flag.id}
                    onClick={() => handleToggle(flag, "professionalPlan")}
                  />
                </div>

                {/* Active toggle */}
                <div className="flex justify-center">
                  <button
                    onClick={() => handleToggle(flag, "isActive")}
                    disabled={updatingId === flag.id}
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      flag.isActive
                        ? "bg-emerald-50 text-emerald-600 hover:bg-emerald-100"
                        : "bg-red-50 text-red-400 hover:bg-red-100"
                    }`}
                    title={flag.isActive ? "Active (click to disable)" : "Disabled (click to enable)"}
                  >
                    <Power className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ))}
    </div>
  );
}

function PlanToggle({
  enabled,
  loading,
  onClick,
}: {
  enabled: boolean;
  loading: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={loading}
      className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
        enabled
          ? "bg-emerald-50 text-emerald-600 hover:bg-emerald-100"
          : "bg-muted text-muted-foreground hover:bg-border"
      }`}
      title={enabled ? "Enabled (click to disable)" : "Disabled (click to enable)"}
    >
      {enabled ? (
        <Check className="h-3.5 w-3.5" />
      ) : (
        <Minus className="h-3.5 w-3.5" />
      )}
    </button>
  );
}
