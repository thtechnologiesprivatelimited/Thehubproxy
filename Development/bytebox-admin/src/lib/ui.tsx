import type { ReactNode } from "react";
import type { CampaignStatus } from "./types";

export function StatusBadge({ status }: { status: CampaignStatus }) {
  const map: Record<CampaignStatus, string> = {
    draft: "bg-[var(--color-surface-2)] text-[var(--color-text-muted)]",
    scheduled: "bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
    sending: "bg-[var(--color-warning-soft)] text-[var(--color-warning)]",
    sent: "bg-[var(--color-success-soft)] text-[var(--color-success)]",
    failed: "bg-[var(--color-danger-soft)] text-[var(--color-danger)]",
    canceled: "bg-[var(--color-surface-2)] text-[var(--color-text-faint)]",
  };
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${map[status]}`}>
      {status}
    </span>
  );
}

export function UserStatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    active: "bg-[var(--color-success-soft)] text-[var(--color-success)]",
    suspended: "bg-[var(--color-warning-soft)] text-[var(--color-warning)]",
    deleted: "bg-[var(--color-surface-2)] text-[var(--color-text-faint)]",
  };
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${map[status] ?? map.deleted}`}>
      {status}
    </span>
  );
}

export function Button({
  children,
  variant = "primary",
  ...props
}: {
  children: ReactNode;
  variant?: "primary" | "secondary" | "danger" | "ghost";
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const variants: Record<string, string> = {
    primary: "bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)]",
    secondary:
      "bg-[var(--color-surface)] text-[var(--color-text)] border border-[var(--color-border)] hover:bg-[var(--color-surface-2)]",
    danger: "bg-[var(--color-danger)] text-white hover:opacity-90",
    ghost: "text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)]",
  };
  return (
    <button
      {...props}
      className={`inline-flex items-center gap-2 rounded-[var(--radius-md)] px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${variants[variant]} ${props.className ?? ""}`}
    >
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-[var(--color-text)]">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-[var(--color-text-faint)]">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]";

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] ${className}`}>
      {children}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex items-center gap-3 text-left"
    >
      <span
        className={`relative h-6 w-11 shrink-0 rounded-full transition ${checked ? "bg-[var(--color-accent)]" : "bg-[var(--color-border)]"}`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${checked ? "left-[22px]" : "left-0.5"}`}
        />
      </span>
      <span className="text-sm font-medium text-[var(--color-text)]">{label}</span>
    </button>
  );
}

// ── Analytics helpers ───────────────────────────────────────────────────────

// formatBytes renders a byte count in binary units (matches the storage model).
export function formatBytes(n: number | undefined | null): string {
  const b = n ?? 0;
  if (b === 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), units.length - 1);
  const v = b / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

// formatNum gives compact human counts (1.2k, 3.4M).
export function formatNum(n: number | undefined | null): string {
  const v = n ?? 0;
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(v);
}

export function formatPct(n: number | undefined | null): string {
  return `${(n ?? 0).toFixed(1)}%`;
}

// Stat is the headline metric card: big value + label, optional sublabel/accent.
export function Stat({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string | number;
  sub?: string;
  accent?: "success" | "danger" | "accent";
}) {
  const color =
    accent === "success"
      ? "text-[var(--color-success)]"
      : accent === "danger"
        ? "text-[var(--color-danger)]"
        : accent === "accent"
          ? "text-[var(--color-accent)]"
          : "text-[var(--color-text)]";
  return (
    <Card className="p-4">
      <div className="text-xs uppercase tracking-wide text-[var(--color-text-faint)]">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${color}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-[var(--color-text-muted)]">{sub}</div>}
    </Card>
  );
}

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  align?: "left" | "right";
}

// DataTable is a minimal sortable-free table for leaderboards/breakdowns.
export function DataTable<T>({
  columns,
  rows,
  empty = "No data yet.",
  onRowClick,
}: {
  columns: Column<T>[];
  rows: T[];
  empty?: string;
  onRowClick?: (row: T) => void;
}) {
  if (rows.length === 0) {
    return <div className="px-4 py-8 text-center text-sm text-[var(--color-text-faint)]">{empty}</div>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border)] text-left text-xs uppercase tracking-wide text-[var(--color-text-faint)]">
            {columns.map((c, i) => (
              <th key={i} className={`px-4 py-2.5 font-medium ${c.align === "right" ? "text-right" : ""}`}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, ri) => (
            <tr
              key={ri}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={`border-b border-[var(--color-border)] last:border-0 ${
                onRowClick ? "cursor-pointer hover:bg-[var(--color-surface-2)]" : ""
              }`}
            >
              {columns.map((c, ci) => (
                <td key={ci} className={`px-4 py-2.5 ${c.align === "right" ? "text-right tabular-nums" : ""}`}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
