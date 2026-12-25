"use client";

import { useState, useEffect } from "react";
import { Loader2, Save, Database } from "lucide-react";
import { apiCall } from "@/lib/api";

async function apiQuery(path: string, inputData?: Record<string, unknown>) {
  const params = new URLSearchParams();
  params.set("input", JSON.stringify(inputData ?? {}));
  return apiCall(`${path}?${params}`);
}

type PlanRow = {
  id: string;
  planId: string;
  name: string;
  price: number;
  ordersPerMonth: number;
  products: number;
  teamMembers: number;
  warehouses: number;
  isActive: boolean;
  updatedAt: string;
};

type EditableFields = {
  name: string;
  price: number;
  ordersPerMonth: number;
  products: number;
  teamMembers: number;
  warehouses: number;
};

export default function AdminPricingPage() {
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [edits, setEdits] = useState<Record<string, Partial<EditableFields>>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [seeding, setSeeding] = useState(false);

  const fetchPlans = async () => {
    setLoading(true);
    try {
      const result = await apiQuery("admin.pricing.list");
      if (result && Array.isArray(result)) setPlans(result);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPlans();
  }, []);

  const handleEdit = (planId: string, field: keyof EditableFields, value: string | number) => {
    setEdits((prev) => ({
      ...prev,
      [planId]: {
        ...prev[planId],
        [field]: typeof value === "string" && field !== "name" ? Number(value) || 0 : value,
      },
    }));
  };

  const hasChanges = (planId: string) => {
    const edit = edits[planId];
    if (!edit) return false;
    const plan = plans.find((p) => p.planId === planId);
    if (!plan) return false;
    return Object.entries(edit).some(
      ([key, val]) => val !== plan[key as keyof PlanRow]
    );
  };

  const handleSave = async (planId: string) => {
    const edit = edits[planId];
    if (!edit || !hasChanges(planId)) return;
    setSaving((prev) => ({ ...prev, [planId]: true }));
    try {
      await apiCall("admin.pricing.update", {
        method: "POST",
        body: JSON.stringify({ planId, ...edit }),
      });
      await fetchPlans();
      setEdits((prev) => {
        const next = { ...prev };
        delete next[planId];
        return next;
      });
    } finally {
      setSaving((prev) => ({ ...prev, [planId]: false }));
    }
  };

  const handleSeed = async () => {
    setSeeding(true);
    try {
      await apiCall("admin.pricing.seed", {
        method: "POST",
        body: JSON.stringify({}),
      });
      await fetchPlans();
    } finally {
      setSeeding(false);
    }
  };

  const getValue = (plan: PlanRow, field: keyof EditableFields) => {
    const edit = edits[plan.planId];
    if (edit && field in edit) return edit[field]!;
    return plan[field];
  };

  const columns = [
    { key: "name" as const, label: "Plan Name", type: "text" },
    { key: "price" as const, label: "Price (INR/mo)", type: "number" },
    { key: "ordersPerMonth" as const, label: "Orders/Month", type: "number" },
    { key: "products" as const, label: "Products", type: "number" },
    { key: "teamMembers" as const, label: "Team Members", type: "number" },
    { key: "warehouses" as const, label: "Warehouses", type: "number" },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Plan Pricing</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage plan limits and pricing. Changes apply to new subscribers.
          </p>
        </div>
        {plans.length === 0 && !loading && (
          <button
            onClick={handleSeed}
            disabled={seeding}
            className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {seeding ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Database className="h-4 w-4" />
            )}
            Initialize Defaults
          </button>
        )}
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : plans.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm text-muted-foreground">
              No pricing data yet. Click &quot;Initialize Defaults&quot; to seed from plan config.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border">
                  {columns.map((col) => (
                    <th
                      key={col.key}
                      className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground"
                    >
                      {col.label}
                    </th>
                  ))}
                  <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {plans.map((plan) => (
                  <tr key={plan.planId} className="border-b border-border last:border-0">
                    {columns.map((col) => (
                      <td key={col.key} className="px-4 py-3">
                        <input
                          type={col.type}
                          value={getValue(plan, col.key)}
                          onChange={(e) => handleEdit(plan.planId, col.key, e.target.value)}
                          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm tabular-nums text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1"
                          min={col.type === "number" ? 0 : undefined}
                        />
                      </td>
                    ))}
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => handleSave(plan.planId)}
                        disabled={!hasChanges(plan.planId) || saving[plan.planId]}
                        className="flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed ml-auto"
                      >
                        {saving[plan.planId] ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="h-3.5 w-3.5" />
                        )}
                        Save
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Seed button when plans exist */}
      {plans.length > 0 && (
        <div className="flex justify-end">
          <button
            onClick={handleSeed}
            disabled={seeding}
            className="flex h-9 items-center gap-2 rounded-lg border border-input px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            {seeding ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Database className="h-3.5 w-3.5" />
            )}
            Re-seed Missing Plans
          </button>
        </div>
      )}
    </div>
  );
}
