import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search, Bell } from "lucide-react";
import { api } from "../lib/api";
import type { CampaignStatus } from "../lib/types";
import { Button, Card, StatusBadge, fmtDate, inputClass } from "../lib/ui";

const STATUSES: (CampaignStatus | "")[] = ["", "draft", "scheduled", "sending", "sent", "failed", "canceled"];

const segmentLabel: Record<string, string> = {
  all: "All users",
  "plan:free": "Free plan",
  "plan:premium": "Premium plan",
  users: "Selected users",
};

export default function Notifications() {
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");

  const { data, isLoading } = useQuery({
    queryKey: ["campaigns", status, q],
    queryFn: () => api.listCampaigns({ status: status || undefined, q: q || undefined }),
  });

  const campaigns = data?.campaigns ?? [];

  return (
    <div>
      <header className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Notifications</h1>
          <p className="mt-1 text-sm text-[var(--color-text-muted)]">
            Compose, target, schedule and track push campaigns.
          </p>
        </div>
        <Link to="/notifications/new">
          <Button>
            <Plus size={18} /> New notification
          </Button>
        </Link>
      </header>

      <div className="mb-4 flex items-center gap-3">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-faint)]" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by title or body…"
            className={`${inputClass} pl-9`}
          />
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputClass} w-44`}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === "" ? "All statuses" : s.charAt(0).toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
      </div>

      <Card>
        {isLoading ? (
          <p className="p-6 text-sm text-[var(--color-text-muted)]">Loading…</p>
        ) : campaigns.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-12 text-center">
            <Bell size={28} className="text-[var(--color-text-faint)]" />
            <p className="text-sm text-[var(--color-text-muted)]">No notifications yet.</p>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--color-border)] text-left text-xs uppercase tracking-wide text-[var(--color-text-faint)]">
                <th className="px-5 py-3 font-medium">Title</th>
                <th className="px-5 py-3 font-medium">Audience</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium">Sent / Failed</th>
                <th className="px-5 py-3 font-medium">When</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => (
                <tr
                  key={c.id}
                  className="border-b border-[var(--color-border)] last:border-0 hover:bg-[var(--color-surface-2)]"
                >
                  <td className="px-5 py-3">
                    <Link to={`/notifications/${c.id}`} className="font-medium text-[var(--color-text)] hover:text-[var(--color-accent)]">
                      {c.title}
                    </Link>
                    <div className="truncate text-xs text-[var(--color-text-faint)]" style={{ maxWidth: 280 }}>
                      {c.body}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-[var(--color-text-muted)]">
                    {segmentLabel[c.segment] ?? c.segment}
                  </td>
                  <td className="px-5 py-3">
                    <StatusBadge status={c.status} />
                  </td>
                  <td className="px-5 py-3 text-[var(--color-text-muted)]">
                    {c.status === "sent" || c.status === "failed"
                      ? `${c.sent_count} / ${c.failed_count}`
                      : "—"}
                  </td>
                  <td className="px-5 py-3 text-[var(--color-text-muted)]">
                    {c.status === "scheduled" ? `⏰ ${fmtDate(c.scheduled_at)}` : fmtDate(c.sent_at ?? c.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
