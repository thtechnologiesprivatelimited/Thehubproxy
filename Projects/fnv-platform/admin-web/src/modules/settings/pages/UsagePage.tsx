import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { TenantUsage } from '../../../lib/apiTypes'
import { SettingsNav } from '../components/SettingsNav'

/** Human-readable byte size (1024-based). */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = n / 1024
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value.toFixed(1)} ${units[i]}`
}

/** Per-tenant usage panel (FR-TEN-07): headcount, today's documents, storage. */
export default function UsagePage() {
  const { data, isPending, error } = useQuery({
    queryKey: ['tenant-usage'],
    queryFn: () => api<TenantUsage>('/api/v1/tenant/usage'),
  })

  return (
    <>
      <SettingsNav />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Usage</h2>
      </div>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        This business&apos;s footprint on the platform. Every figure is scoped to your tenant.
      </p>

      {error instanceof Error && <div className="alert-error">{error.message}</div>}

      {isPending ? (
        <p className="muted">Loading…</p>
      ) : data ? (
        <div className="metric-grid">
          <div className="metric-card">
            <p className="metric-label">Users</p>
            <p className="metric-value">{data.users}</p>
            <p className="metric-sub">active and deactivated</p>
          </div>
          <div className="metric-card">
            <p className="metric-label">Documents today</p>
            <p className="metric-value">{data.documentsToday}</p>
            <p className="metric-sub">indents, invoices, dispatches, stock-ins</p>
          </div>
          <div className="metric-card">
            <p className="metric-label">Files stored</p>
            <p className="metric-value">{data.storageFiles}</p>
            <p className="metric-sub">uploaded media assets</p>
          </div>
          <div className="metric-card">
            <p className="metric-label">Storage used</p>
            <p className="metric-value">{formatBytes(data.storageBytes)}</p>
            <p className="metric-sub">{data.storageBytes.toLocaleString()} bytes</p>
          </div>
        </div>
      ) : null}
    </>
  )
}
