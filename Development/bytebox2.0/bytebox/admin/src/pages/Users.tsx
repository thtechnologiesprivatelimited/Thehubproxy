import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { api } from "../lib/api";
import { Card, Button, DataTable, UserStatusBadge, formatBytes, fmtDate, inputClass } from "../lib/ui";
import type { Column } from "../lib/ui";
import type { AdminUserRow } from "../lib/types";

const PAGE = 25;

export default function Users() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [plan, setPlan] = useState("");
  const [offset, setOffset] = useState(0);

  // Reset to the first page whenever a filter changes.
  const onFilter = (fn: () => void) => {
    fn();
    setOffset(0);
  };

  const { data, isLoading, error } = useQuery({
    queryKey: ["users", q, status, plan, offset],
    queryFn: () =>
      api.listUsers({
        q: q || undefined,
        status: status || undefined,
        plan: plan || undefined,
        limit: PAGE,
        offset,
      }),
  });

  const total = data?.total ?? 0;
  const rows = data?.users ?? [];
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + PAGE, total);

  const columns: Column<AdminUserRow>[] = [
    {
      header: "User",
      cell: (u) => (
        <div>
          <div className="font-medium text-[var(--color-text)]">{u.display_name || "—"}</div>
          <div className="text-xs text-[var(--color-text-faint)]">{u.email ?? u.phone ?? u.username ?? u.id.slice(0, 8)}</div>
        </div>
      ),
    },
    { header: "Plan", cell: (u) => <span className="capitalize">{u.plan}</span> },
    { header: "Status", cell: (u) => <UserStatusBadge status={u.status} /> },
    { header: "Storage", align: "right", cell: (u) => formatBytes(u.used_bytes) },
    { header: "Last active", align: "right", cell: (u) => fmtDate(u.last_active_at) },
    { header: "Joined", align: "right", cell: (u) => fmtDate(u.created_at) },
  ];

  return (
    <div>
      <h1 className="mb-6 text-xl font-semibold">Users</h1>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-faint)]" />
          <input
            value={q}
            onChange={(e) => onFilter(() => setQ(e.target.value))}
            placeholder="Search email, name, phone, username…"
            className={`${inputClass} pl-9`}
          />
        </div>
        <select value={plan} onChange={(e) => onFilter(() => setPlan(e.target.value))} className={`${inputClass} w-36`}>
          <option value="">All plans</option>
          <option value="free">Free</option>
          <option value="premium">Premium</option>
        </select>
        <select value={status} onChange={(e) => onFilter(() => setStatus(e.target.value))} className={`${inputClass} w-40`}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="deleted">Deleted</option>
        </select>
      </div>

      <Card>
        {error ? (
          <div className="p-6 text-sm text-[var(--color-danger)]">{(error as Error).message}</div>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            empty={isLoading ? "Loading…" : "No users match these filters."}
            onRowClick={(u) => navigate(`/users/${u.id}`)}
          />
        )}
      </Card>

      <div className="mt-4 flex items-center justify-between text-sm text-[var(--color-text-muted)]">
        <span>{total > 0 ? `${from}–${to} of ${total}` : "0 users"}</span>
        <div className="flex gap-2">
          <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
            Previous
          </Button>
          <Button variant="secondary" disabled={to >= total} onClick={() => setOffset(offset + PAGE)}>
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
