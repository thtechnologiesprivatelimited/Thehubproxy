import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { Download } from "lucide-react";
import { api } from "../lib/api";
import {
  Card,
  Stat,
  Button,
  DataTable,
  formatBytes,
  formatNum,
  formatPct,
  fmtDate,
} from "../lib/ui";
import type { TopUser } from "../lib/types";

const ACCENT = "#2563eb";
const KIND_COLORS: Record<string, string> = {
  image: "#2563eb",
  video: "#7c3aed",
  audio: "#0891b2",
  doc: "#059669",
  archive: "#d97706",
  app: "#dc2626",
  other: "#64748b",
};
const kindColor = (k: string) => KIND_COLORS[k] ?? "#64748b";

const TABS = ["Overview", "Users", "Storage & Cost", "Files", "Engagement", "Revenue", "System"] as const;

// R2 pricing (Cloudflare standard): storage $0.015/GB-month, egress free — the
// reason physical (deduped) bytes are the cost lever, not logical or downloads.
const R2_USD_PER_GB_MONTH = 0.015;
type Tab = (typeof TABS)[number];

const RANGES = [
  { label: "7d", days: 7 },
  { label: "28d", days: 28 },
  { label: "90d", days: 90 },
];

const ymd = (d: Date) => d.toISOString().slice(0, 10);

export default function Analytics() {
  const [tab, setTab] = useState<Tab>("Overview");
  const [rangeDays, setRangeDays] = useState(28);
  const to = ymd(new Date());
  const from = ymd(new Date(Date.now() - rangeDays * 86_400_000));

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Analytics</h1>
        <div className="flex gap-1 rounded-[var(--radius-md)] border border-[var(--color-border)] p-0.5">
          {RANGES.map((r) => (
            <button
              key={r.days}
              onClick={() => setRangeDays(r.days)}
              className={`rounded-[var(--radius-md)] px-3 py-1.5 text-sm font-medium transition ${
                rangeDays === r.days
                  ? "bg-[var(--color-accent)] text-white"
                  : "text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)]"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-6 flex gap-1 overflow-x-auto border-b border-[var(--color-border)]">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`whitespace-nowrap px-4 py-2.5 text-sm font-medium transition ${
              tab === t
                ? "border-b-2 border-[var(--color-accent)] text-[var(--color-accent)]"
                : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "Overview" && <OverviewTab from={from} to={to} />}
      {tab === "Users" && <UsersTab from={from} to={to} />}
      {tab === "Storage & Cost" && <StorageTab />}
      {tab === "Files" && <FilesTab from={from} />}
      {tab === "Engagement" && <EngagementTab from={from} />}
      {tab === "Revenue" && <RevenueTab from={from} />}
      {tab === "System" && <SystemTab />}
    </div>
  );
}

function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mb-3 mt-8 flex items-center justify-between first:mt-0">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{children}</h2>
      {right}
    </div>
  );
}

function ChartCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="p-4">
      <div className="mb-3 text-sm font-medium text-[var(--color-text)]">{title}</div>
      <div style={{ width: "100%", height: 240 }}>{children}</div>
    </Card>
  );
}

const axisProps = {
  stroke: "var(--color-text-faint)",
  fontSize: 11,
  tickLine: false,
  axisLine: false,
};

function ExportButton({ path, filename }: { path: string; filename: string }) {
  return (
    <Button variant="secondary" onClick={() => api.downloadCsv(path, filename)}>
      <Download size={15} /> Export CSV
    </Button>
  );
}

// FunnelBars renders proportional bars + stage-to-stage conversion %.
function FunnelBars({ stages }: { stages: { label: string; count: number }[] }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return (
    <div className="space-y-2.5">
      {stages.map((s, i) => {
        const prev = i > 0 ? stages[i - 1].count : 0;
        const conv = i > 0 && prev > 0 ? ` · ${Math.round((s.count / prev) * 100)}% of prev` : "";
        return (
          <div key={s.label}>
            <div className="mb-1 flex justify-between text-xs text-[var(--color-text-muted)]">
              <span>{s.label}</span>
              <span className="tabular-nums">{formatNum(s.count)}{conv}</span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-[var(--color-surface-2)]">
              <div className="h-2.5 rounded-full bg-[var(--color-accent)]" style={{ width: `${(s.count / max) * 100}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Overview ────────────────────────────────────────────────────────────────

function OverviewTab({ from, to }: { from: string; to: string }) {
  const navigate = useNavigate();
  const overview = useQuery({ queryKey: ["an-overview"], queryFn: api.analyticsOverview });
  const series = useQuery({ queryKey: ["an-ts", from, to], queryFn: () => api.analyticsTimeseries(from, to) });
  const funnel = useQuery({ queryKey: ["an-funnel"], queryFn: api.analyticsFunnel });
  const top = useQuery({ queryKey: ["an-top-storage"], queryFn: () => api.analyticsTopUsers("storage", undefined, 5) });

  if (overview.isLoading) return <Loading />;
  if (overview.error) return <ErrBox error={overview.error} />;
  const o = overview.data!;
  const pts = (series.data?.series ?? []).map((p) => ({ day: p.day.slice(5), ...p.data }));
  const maxStage = Math.max(1, ...(funnel.data?.stages ?? []).map((s) => s.count));

  return (
    <div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="DAU" value={formatNum(o.users.dau)} sub={`MAU ${formatNum(o.users.mau)}`} accent="accent" />
        <Stat label="Stickiness" value={formatPct(o.users.stickiness_pct)} sub="DAU / MAU" />
        <Stat label="Premium" value={formatPct(o.users.premium_pct)} sub={`${o.users.premium} of ${o.users.total_active}`} />
        <Stat label="Activation" value={formatPct(o.activation.activation_pct)} sub="upload ≤ 24h" />
        <Stat label="Physical storage" value={formatBytes(o.storage.physical_bytes)} sub={`logical ${formatBytes(o.storage.logical_bytes)}`} />
        <Stat label="Dedup savings" value={formatPct(o.storage.dedup_savings_pct)} accent="success" sub="vs logical" />
        <Stat label="Share-loop saves" value={formatNum(o.share_loop.saves)} sub={`${formatPct(o.share_loop.save_rate_pct)} of views`} />
        <Stat label="Referral reward" value={formatBytes(o.referrals.reward_bytes)} sub={`${o.referrals.count} referrals`} />
      </div>

      <SectionTitle>Trends</SectionTitle>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <ChartCard title="Daily active users">
          <ResponsiveContainer>
            <LineChart data={pts}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
              <XAxis dataKey="day" {...axisProps} />
              <YAxis {...axisProps} width={32} />
              <Tooltip contentStyle={tooltipStyle} />
              <Line type="monotone" dataKey="dau" stroke={ACCENT} strokeWidth={2} dot={false} name="DAU" />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="Storage growth (cumulative)">
          <ResponsiveContainer>
            <AreaChart data={pts}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
              <XAxis dataKey="day" {...axisProps} />
              <YAxis {...axisProps} width={48} tickFormatter={(v) => formatBytes(v)} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v) => formatBytes(Number(v))} />
              <Area type="monotone" dataKey="cumulative_logical_bytes" stroke={ACCENT} fill={ACCENT} fillOpacity={0.12} name="Logical" />
              <Area type="monotone" dataKey="cumulative_physical_bytes" stroke="#059669" fill="#059669" fillOpacity={0.15} name="Physical" />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="New signups">
          <ResponsiveContainer>
            <BarChart data={pts}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
              <XAxis dataKey="day" {...axisProps} />
              <YAxis {...axisProps} width={32} allowDecimals={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Bar dataKey="signups" fill={ACCENT} radius={[3, 3, 0, 0]} name="Signups" />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
        <Card className="p-4">
          <div className="mb-3 text-sm font-medium">Activation funnel</div>
          <div className="space-y-2">
            {(funnel.data?.stages ?? []).map((s) => (
              <div key={s.key}>
                <div className="mb-1 flex justify-between text-xs text-[var(--color-text-muted)]">
                  <span>{s.label}</span>
                  <span className="tabular-nums">{formatNum(s.count)}</span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-[var(--color-surface-2)]">
                  <div className="h-2.5 rounded-full bg-[var(--color-accent)]" style={{ width: `${(s.count / maxStage) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <SectionTitle>Top resource consumers</SectionTitle>
      <Card>
        <DataTable
          columns={storageCols}
          rows={top.data?.users ?? []}
          onRowClick={(u) => navigate(`/users/${u.id}`)}
          empty="No users yet."
        />
      </Card>
    </div>
  );
}

// ── Users ───────────────────────────────────────────────────────────────────

function UsersTab({ from, to }: { from: string; to: string }) {
  const overview = useQuery({ queryKey: ["an-overview"], queryFn: api.analyticsOverview });
  const series = useQuery({ queryKey: ["an-ts", from, to], queryFn: () => api.analyticsTimeseries(from, to) });
  if (overview.isLoading) return <Loading />;
  const o = overview.data!;
  const pts = (series.data?.series ?? []).map((p) => ({ day: p.day.slice(5), ...p.data }));
  const planData = [
    { name: "Free", value: o.users.free },
    { name: "Premium", value: o.users.premium },
  ];

  return (
    <div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="DAU" value={formatNum(o.users.dau)} accent="accent" />
        <Stat label="WAU" value={formatNum(o.users.wau)} />
        <Stat label="MAU" value={formatNum(o.users.mau)} />
        <Stat label="Total active" value={formatNum(o.users.total_active)} />
      </div>
      <SectionTitle>Activity & plan mix</SectionTitle>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <ChartCard title="DAU / signups over time">
          <ResponsiveContainer>
            <LineChart data={pts}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
              <XAxis dataKey="day" {...axisProps} />
              <YAxis {...axisProps} width={32} allowDecimals={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Legend />
              <Line type="monotone" dataKey="dau" stroke={ACCENT} strokeWidth={2} dot={false} name="DAU" />
              <Line type="monotone" dataKey="signups" stroke="#059669" strokeWidth={2} dot={false} name="Signups" />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="Plan distribution">
          <ResponsiveContainer>
            <PieChart>
              <Pie data={planData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={85} paddingAngle={2}>
                <Cell fill="#64748b" />
                <Cell fill={ACCENT} />
              </Pie>
              <Tooltip contentStyle={tooltipStyle} />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>
      <Note>
        Retention cohorts (D1/D7/D30) accrue from <code>user_activity_daily</code> as days of history build up — the curve
        fills in once the rollup has spanned a few weeks.
      </Note>
    </div>
  );
}

// ── Storage & Cost ──────────────────────────────────────────────────────────

function StorageTab() {
  const q = useQuery({ queryKey: ["an-storage"], queryFn: api.analyticsStorage });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrBox error={q.error} />;
  const s = q.data!;
  const kindData = s.by_kind.map((k) => ({ name: k.kind, value: k.bytes }));

  return (
    <div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Physical (on R2)" value={formatBytes(s.physical_bytes)} accent="accent" />
        <Stat label="Logical (user-visible)" value={formatBytes(s.logical_bytes)} />
        <Stat label="Dedup savings" value={formatPct(s.dedup_savings_pct)} accent="success" />
        <Stat label="Recycle pending GC" value={formatBytes(s.recycle.bytes)} sub={`${s.recycle.files} files`} />
      </div>

      <SectionTitle>Estimated cost</SectionTitle>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat
          label="Est. R2 storage / month"
          value={`$${(s.physical_bytes / 1024 ** 3 * R2_USD_PER_GB_MONTH).toFixed(2)}`}
          accent="accent"
          sub={`${formatBytes(s.physical_bytes)} × $${R2_USD_PER_GB_MONTH}/GB`}
        />
        <Stat
          label="Cost without dedup"
          value={`$${(s.logical_bytes / 1024 ** 3 * R2_USD_PER_GB_MONTH).toFixed(2)}`}
          sub="what logical bytes would cost"
        />
        <Stat
          label="Saved by dedup / month"
          value={`$${((s.logical_bytes - s.physical_bytes) / 1024 ** 3 * R2_USD_PER_GB_MONTH).toFixed(2)}`}
          accent="success"
          sub="egress is free on R2"
        />
      </div>

      <SectionTitle>Where the bytes are</SectionTitle>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <ChartCard title="Storage by file kind">
          <ResponsiveContainer>
            <PieChart>
              <Pie data={kindData} dataKey="value" nameKey="name" outerRadius={85}>
                {kindData.map((k) => (
                  <Cell key={k.name} fill={kindColor(k.name)} />
                ))}
              </Pie>
              <Tooltip contentStyle={tooltipStyle} formatter={(v) => formatBytes(Number(v))} />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="Consumption by plan">
          <ResponsiveContainer>
            <BarChart data={s.by_plan} layout="vertical">
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" horizontal={false} />
              <XAxis type="number" {...axisProps} tickFormatter={(v) => formatBytes(v)} />
              <YAxis type="category" dataKey="plan" {...axisProps} width={70} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v) => formatBytes(Number(v))} />
              <Bar dataKey="bytes" fill={ACCENT} radius={[0, 3, 3, 0]} name="Bytes" />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      <Note>
        <strong>Cost lever:</strong> physical bytes drive R2 spend, not logical — dedup currently saves{" "}
        {formatPct(s.dedup_savings_pct)}. Recycle-bin bytes are reclaimed by the 30-day janitor.
      </Note>
    </div>
  );
}

// ── Files ───────────────────────────────────────────────────────────────────

function FilesTab({ from }: { from: string }) {
  const q = useQuery({ queryKey: ["an-files", from], queryFn: () => api.analyticsFiles(from) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrBox error={q.error} />;
  const f = q.data!;

  return (
    <div>
      <SectionTitle right={<ExportButton path={`/v1/admin/analytics/files?format=csv`} filename="files-by-kind.csv" />}>
        Uploads by kind
      </SectionTitle>
      <ChartCard title="Stored files by kind (count)">
        <ResponsiveContainer>
          <BarChart data={f.by_kind}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
            <XAxis dataKey="kind" {...axisProps} />
            <YAxis {...axisProps} width={36} allowDecimals={false} />
            <Tooltip contentStyle={tooltipStyle} />
            <Bar dataKey="files" radius={[3, 3, 0, 0]} name="Files">
              {f.by_kind.map((k) => (
                <Cell key={k.kind} fill={kindColor(k.kind)} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <SectionTitle>Most downloaded</SectionTitle>
      <Card>
        <DataTable
          columns={[
            { header: "File", cell: (r: typeof f.top_downloaded[number]) => r.name ?? r.file_id },
            { header: "Kind", cell: (r) => r.kind ?? "—" },
            { header: "Downloads", align: "right", cell: (r) => formatNum(r.downloads) },
          ]}
          rows={f.top_downloaded}
          empty="No downloads recorded in this window yet."
        />
      </Card>
    </div>
  );
}

// ── Engagement (feature adoption) ───────────────────────────────────────────

function EngagementTab({ from }: { from: string }) {
  const adopt = useQuery({ queryKey: ["an-adopt", from], queryFn: () => api.analyticsFeatureAdoption(from) });
  const overview = useQuery({ queryKey: ["an-overview"], queryFn: api.analyticsOverview });
  const events = useQuery({ queryKey: ["an-events", from], queryFn: () => api.analyticsEvents(from) });
  const paywallSrc = useQuery({ queryKey: ["an-paywall-src", from], queryFn: () => api.analyticsEventBreakdown("pricing.viewed", "source", from) });
  if (adopt.isLoading) return <Loading />;
  if (adopt.error) return <ErrBox error={adopt.error} />;
  const a = adopt.data!;
  const o = overview.data;
  const evts = events.data?.events ?? [];
  const evtMax = Math.max(1, ...evts.map((e) => e.count));
  const sources = paywallSrc.data?.breakdown ?? [];

  return (
    <div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Active users (window)" value={formatNum(a.active_users)} accent="accent" />
        {o && <Stat label="Share-loop saves" value={formatNum(o.share_loop.saves)} sub={`${formatPct(o.share_loop.save_rate_pct)} of views`} />}
        {o && <Stat label="Referrals" value={formatNum(o.referrals.count)} />}
      </div>

      <SectionTitle>Feature adoption</SectionTitle>
      <Card className="p-4">
        <div className="mb-3 text-xs text-[var(--color-text-faint)]">
          % of users active in the window who reached each feature. Backup/Chat/Search/Byte AI come from client
          screen-open events; Upload/Share are derived server-side.
        </div>
        <div className="space-y-2.5">
          {a.features.map((f) => (
            <div key={f.feature}>
              <div className="mb-1 flex justify-between text-xs text-[var(--color-text-muted)]">
                <span>{f.feature}</span>
                <span className="tabular-nums">{formatPct(f.pct)} ({formatNum(f.users)})</span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-[var(--color-surface-2)]">
                <div className="h-2.5 rounded-full bg-[var(--color-accent)]" style={{ width: `${Math.min(100, f.pct)}%` }} />
              </div>
            </div>
          ))}
        </div>
      </Card>
      <Note>
        Low adoption is the signal to improve or cut a feature. Client-event features (Byte AI, etc.) populate as users on
        the b14+ build reach them; Upload/Share reflect all users immediately.
      </Note>

      <SectionTitle>Paywall sources</SectionTitle>
      <Card className="p-4">
        <div className="mb-3 text-xs text-[var(--color-text-faint)]">Where users open the Premium screen from (`pricing.viewed` by source). Populates on the b16+ build.</div>
        {sources.length === 0 ? (
          <div className="py-4 text-center text-sm text-[var(--color-text-faint)]">No paywall opens recorded in this window yet.</div>
        ) : (
          <DataTable
            columns={[
              { header: "Source", cell: (s: { value: string; count: number }) => s.value },
              { header: "Opens", align: "right", cell: (s: { value: string; count: number }) => formatNum(s.count) },
            ]}
            rows={sources}
          />
        )}
      </Card>

      <SectionTitle>Event activity</SectionTitle>
      <Card className="p-4">
        <div className="mb-3 text-xs text-[var(--color-text-faint)]">All first-party client events in the window — the generic "what are users doing" view (includes pricing funnel, uploads, referrals, shares, screen opens).</div>
        {evts.length === 0 ? (
          <div className="py-4 text-center text-sm text-[var(--color-text-faint)]">No client events in this window yet.</div>
        ) : (
          <div className="space-y-2">
            {evts.map((e) => (
              <div key={e.name}>
                <div className="mb-1 flex justify-between text-xs text-[var(--color-text-muted)]">
                  <span className="font-mono">{e.name}</span>
                  <span className="tabular-nums">{formatNum(e.count)}</span>
                </div>
                <div className="h-2 w-full rounded-full bg-[var(--color-surface-2)]">
                  <div className="h-2 rounded-full bg-[var(--color-accent)]" style={{ width: `${(e.count / evtMax) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

// ── Revenue (intent now, money on billing) ──────────────────────────────────

function RevenueTab({ from }: { from: string }) {
  const funnel = useQuery({ queryKey: ["an-upgrade", from], queryFn: () => api.analyticsUpgradeFunnel(from) });
  const stages = funnel.data?.stages ?? [];
  const hasData = stages.some((s) => s.count > 0);

  return (
    <div>
      <SectionTitle>Upgrade-intent funnel</SectionTitle>
      <Card className="p-4">
        <div className="mb-3 text-xs text-[var(--color-text-faint)]">
          From first-party client events — where interest in Premium leaks before checkout even exists.
        </div>
        {hasData ? (
          <FunnelBars stages={stages} />
        ) : (
          <div className="py-6 text-center text-sm text-[var(--color-text-faint)]">
            No upgrade-intent events in this window yet (accrues as users on the b14+ build open pricing).
          </div>
        )}
      </Card>
      <Note>
        <strong>Awaiting billing for revenue.</strong> The Premium purchase flow is still a stub (the app's "Start Premium"
        button doesn't yet charge), so there's no MRR/ARPU to report — building those now would only show vanity zeros.
        The intent funnel above tells you whether the blocker is interest or checkout. Real subscription metrics light up
        automatically once IAP / Razorpay writes the <code>subscriptions</code> table.
      </Note>
    </div>
  );
}

// ── System ──────────────────────────────────────────────────────────────────

function SystemTab() {
  const q = useQuery({ queryKey: ["an-system"], queryFn: api.analyticsSystem, refetchInterval: 15000 });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrBox error={q.error} />;
  const s = q.data!;
  return (
    <div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="Transcodes processing" value={s.transcode_processing} accent={s.transcode_processing > 5 ? "danger" : undefined} sub="ffmpeg worker (cap 2)" />
        <Stat label="Uploads in flight" value={s.uploads_in_flight} />
        <Stat label="Recycle pending GC" value={formatBytes(s.recycle_pending_gc.bytes)} sub={`${s.recycle_pending_gc.files} files`} />
      </div>
      <Note>The transcode worker is CPU-bound (2 concurrent). A persistently high processing count is the signal to add a worker.</Note>
    </div>
  );
}

// ── Shared bits ─────────────────────────────────────────────────────────────

const tooltipStyle = {
  background: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: 8,
  fontSize: 12,
};

const storageCols = [
  { header: "User", cell: (u: TopUser) => <span className="font-medium">{u.display_name}</span> },
  { header: "Plan", cell: (u: TopUser) => u.plan },
  { header: "Storage", align: "right" as const, cell: (u: TopUser) => formatBytes(u.used_bytes) },
  { header: "Last active", align: "right" as const, cell: (u: TopUser) => fmtDate(u.last_active_at) },
];

function Loading() {
  return <div className="py-16 text-center text-sm text-[var(--color-text-faint)]">Loading…</div>;
}

function ErrBox({ error }: { error: unknown }) {
  const msg = error instanceof Error ? error.message : "Failed to load";
  return <Card className="p-6 text-sm text-[var(--color-danger)]">{msg}</Card>;
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-6 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-4 text-sm text-[var(--color-text-muted)]">
      {children}
    </div>
  );
}
