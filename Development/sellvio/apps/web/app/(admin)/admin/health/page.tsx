"use client";

import { useState, useEffect } from "react";
import {
  AlertTriangle,
  Clock,
  UserX,
  Loader2,
} from "lucide-react";
import { getApiUrl } from "@/lib/api";

const API_URL = getApiUrl();

async function apiCall(path: string) {
  const params = new URLSearchParams();
  params.set("input", JSON.stringify({}));
  const res = await fetch(`${API_URL}/api/trpc/${path}?${params}`, {
    credentials: "include",
  });
  const json = await res.json();
  return json.result?.data?.json ?? json.result?.data;
}

type ChannelError = {
  id: string;
  sellerName: string;
  channelType: string;
  channelName: string;
  lastError: string;
  updatedAt: string;
};

type SlaBreach = {
  id: string;
  sellerName: string;
  orderNumber: string;
  slaDeadline: string;
  status: string;
  daysOverdue: number;
};

type InactiveTenant = {
  id: string;
  name: string;
  email: string;
  plan: string;
  createdAt: string;
  lastActiveAt: string;
};

const planBadgeColors: Record<string, string> = {
  free: "bg-gray-100 text-gray-700",
  starter: "bg-blue-50 text-blue-700",
  growth: "bg-purple-50 text-purple-700",
  professional: "bg-indigo-50 text-indigo-700",
};

export default function AdminHealthPage() {
  const [errors, setErrors] = useState<ChannelError[]>([]);
  const [breaches, setBreaches] = useState<SlaBreach[]>([]);
  const [inactive, setInactive] = useState<InactiveTenant[]>([]);
  const [loadingErrors, setLoadingErrors] = useState(true);
  const [loadingBreaches, setLoadingBreaches] = useState(true);
  const [loadingInactive, setLoadingInactive] = useState(true);

  useEffect(() => {
    apiCall("admin.health.errors")
      .then((data) => { if (data) setErrors(data); })
      .finally(() => setLoadingErrors(false));

    apiCall("admin.health.slaBreaches")
      .then((data) => { if (data) setBreaches(data); })
      .finally(() => setLoadingBreaches(false));

    apiCall("admin.health.inactive")
      .then((data) => { if (data) setInactive(data); })
      .finally(() => setLoadingInactive(false));
  }, []);

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div>
        <h1 className="text-xl font-semibold text-foreground">
          Platform Health
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Monitor channel errors, SLA breaches, and inactive sellers.
        </p>
      </div>

      {/* Channel Errors */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        <div className="flex items-center gap-3 border-b border-border px-6 py-4">
          <AlertTriangle className="h-4 w-4 text-red-500" />
          <h2 className="text-sm font-semibold text-foreground">
            Channel Errors
          </h2>
          <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium tabular-nums text-red-700">
            {errors.length}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Seller
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Channel Type
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Channel Name
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Last Error
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Updated
                </th>
              </tr>
            </thead>
            <tbody>
              {loadingErrors ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center">
                    <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
                  </td>
                </tr>
              ) : errors.length > 0 ? (
                errors.map((err) => (
                  <tr
                    key={err.id}
                    className="border-b border-border last:border-0"
                  >
                    <td className="px-6 py-3.5 text-sm font-medium text-foreground">
                      {err.sellerName}
                    </td>
                    <td className="px-6 py-3.5 text-sm capitalize text-muted-foreground">
                      {err.channelType}
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {err.channelName}
                    </td>
                    <td className="max-w-xs truncate px-6 py-3.5 text-sm text-red-600">
                      {err.lastError}
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {new Date(err.updatedAt).toLocaleString("en-IN", {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={5}
                    className="py-8 text-center text-sm text-muted-foreground"
                  >
                    No channel errors detected.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* SLA Breaches */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        <div className="flex items-center gap-3 border-b border-border px-6 py-4">
          <Clock className="h-4 w-4 text-amber-500" />
          <h2 className="text-sm font-semibold text-foreground">
            SLA Breaches
          </h2>
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium tabular-nums text-amber-700">
            {breaches.length}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Seller
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Order #
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  SLA Deadline
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Status
                </th>
                <th className="px-6 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Days Overdue
                </th>
              </tr>
            </thead>
            <tbody>
              {loadingBreaches ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center">
                    <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
                  </td>
                </tr>
              ) : breaches.length > 0 ? (
                breaches.map((breach) => (
                  <tr
                    key={breach.id}
                    className="border-b border-border last:border-0"
                  >
                    <td className="px-6 py-3.5 text-sm font-medium text-foreground">
                      {breach.sellerName}
                    </td>
                    <td className="px-6 py-3.5 text-sm font-mono tabular-nums text-foreground">
                      {breach.orderNumber}
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {new Date(breach.slaDeadline).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </td>
                    <td className="px-6 py-3.5">
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium capitalize text-amber-700">
                        {breach.status}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 text-right text-sm font-medium tabular-nums text-red-600">
                      {breach.daysOverdue}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={5}
                    className="py-8 text-center text-sm text-muted-foreground"
                  >
                    No SLA breaches found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inactive Sellers */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        <div className="flex items-center gap-3 border-b border-border px-6 py-4">
          <UserX className="h-4 w-4 text-gray-500" />
          <h2 className="text-sm font-semibold text-foreground">
            Inactive Sellers (30+ days)
          </h2>
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium tabular-nums text-gray-700">
            {inactive.length}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Name
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Email
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Plan
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Joined
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Last Active
                </th>
              </tr>
            </thead>
            <tbody>
              {loadingInactive ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center">
                    <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
                  </td>
                </tr>
              ) : inactive.length > 0 ? (
                inactive.map((tenant) => (
                  <tr
                    key={tenant.id}
                    className="border-b border-border last:border-0"
                  >
                    <td className="px-6 py-3.5 text-sm font-medium text-foreground">
                      {tenant.name}
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {tenant.email}
                    </td>
                    <td className="px-6 py-3.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                          planBadgeColors[tenant.plan] ||
                          "bg-gray-100 text-gray-700"
                        }`}
                      >
                        {tenant.plan}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {new Date(tenant.createdAt).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {new Date(tenant.lastActiveAt).toLocaleDateString(
                        "en-IN",
                        {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        }
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={5}
                    className="py-8 text-center text-sm text-muted-foreground"
                  >
                    No inactive sellers found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
