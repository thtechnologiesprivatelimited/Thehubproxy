import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { FillRateReport } from '../../../lib/apiTypes'
import { downloadCsv } from '../../../lib/csv'
import { formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { ReportsNav } from '../components/ReportsNav'

function FillPill({ pct }: { pct: string }) {
  const n = Number(pct)
  const tone = n >= 95 ? 'pill-green' : n >= 80 ? 'pill-amber' : 'pill-red'
  return <span className={`pill ${tone}`}>{pct}%</span>
}

export default function FillRatePage() {
  const { rangeParams, from, to } = useDateFilter()

  const fillQuery = useQuery({
    queryKey: ['analytics-fill-rate', from, to],
    queryFn: () =>
      api<FillRateReport>(`/api/v1/analytics/fill-rate${rangeParams ? `?${rangeParams}` : ''}`),
  })
  const rows = fillQuery.data?.rows ?? []

  function exportCsv() {
    downloadCsv(
      `fill-rate_${from ?? 'all'}_${to ?? 'all'}.csv`,
      ['channel', 'store', 'item', 'ordered', 'delivered', 'fill_pct'],
      rows.map((r) => [r.channel, r.storeCode, r.nameEn ?? '', r.ordered, r.delivered, r.fillPct]),
    )
  }

  return (
    <>
      <ReportsNav />

      <div className="toolbar">
        <span className="toolbar-spacer" />
        <button
          className="btn-secondary"
          type="button"
          onClick={exportCsv}
          disabled={rows.length === 0}
        >
          Download CSV
        </button>
      </div>

      {fillQuery.error instanceof Error && (
        <div className="alert-error">{fillQuery.error.message}</div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Channel</th>
              <th>Store</th>
              <th>Item</th>
              <th className="num">Ordered</th>
              <th className="num">Delivered</th>
              <th className="num">Fill rate</th>
            </tr>
          </thead>
          <tbody>
            {fillQuery.isPending && (
              <tr>
                <td colSpan={6} className="muted">Loading…</td>
              </tr>
            )}
            {!fillQuery.isPending && rows.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">No deliveries recorded for this date.</td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={`${r.channel}-${r.storeCode}-${r.nameEn ?? ''}`}>
                <td>
                  <span className="chip">{r.channel}</span>
                </td>
                <td>{r.storeCode}</td>
                <td>{r.nameEn ?? '—'}</td>
                <td className="num">{formatQty(r.ordered)}</td>
                <td className="num">{formatQty(r.delivered)}</td>
                <td className="num">
                  <FillPill pct={r.fillPct} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="helper-text" style={{ marginTop: 8 }}>
        Fill rate = delivered ÷ ordered per store, from confirmed dispatches.
      </p>
    </>
  )
}
