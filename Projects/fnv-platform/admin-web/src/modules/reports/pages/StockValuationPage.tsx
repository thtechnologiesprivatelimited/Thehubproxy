import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { StockValuationReport, StockValuationRow } from '../../../lib/apiTypes'
import { downloadCsv } from '../../../lib/csv'
import { formatINR, formatQty } from '../../../lib/format'
import { ReportsNav } from '../components/ReportsNav'

function sumValue(rows: StockValuationRow[]): number {
  return rows.reduce((sum, r) => sum + Number(r.value), 0)
}

export default function StockValuationPage() {
  const query = useQuery({
    queryKey: ['analytics-stock-valuation'],
    queryFn: () => api<StockValuationReport>('/api/v1/analytics/stock-valuation'),
  })
  const rows = query.data?.rows ?? []

  function exportCsv() {
    downloadCsv(
      'stock-valuation.csv',
      ['item_en', 'item_hi', 'uom', 'on_hand', 'avg_rate', 'age_days', 'moved_in', 'moved_out', 'value'],
      rows.map((r) => [r.nameEn, r.nameHi, r.baseUom, r.onHand, r.avgRate, r.ageDaysSinceLastIn ?? '', r.movedIn ?? '', r.movedOut ?? '', r.value]),
    )
  }

  return (
    <>
      <ReportsNav />

      <div className="toolbar">
        <span className="toolbar-spacer" />
        <button className="btn-secondary" type="button" onClick={exportCsv} disabled={rows.length === 0}>
          Download CSV
        </button>
      </div>

      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">On hand</th>
              <th className="num">Avg rate</th>
              <th className="num">Age (days)</th>
              <th className="num">Moved in</th>
              <th className="num">Moved out</th>
              <th className="num">Value</th>
            </tr>
          </thead>
          <tbody>
            {query.isPending && (
              <tr><td colSpan={7} className="muted">Loading…</td></tr>
            )}
            {!query.isPending && rows.length === 0 && (
              <tr><td colSpan={7} className="muted">No stock on hand to value.</td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.itemId}>
                <td>{r.nameEn} <span className="muted">({r.nameHi})</span></td>
                <td className="num">{formatQty(r.onHand)} {r.baseUom}</td>
                <td className="num">{formatINR(r.avgRate)}</td>
                <td className="num">{r.ageDaysSinceLastIn ?? '—'}</td>
                <td className="num">{r.movedIn ? formatQty(r.movedIn) : '—'}</td>
                <td className="num">{r.movedOut ? formatQty(r.movedOut) : '—'}</td>
                <td className="num" style={{ fontWeight: 600 }}>{formatINR(r.value)}</td>
              </tr>
            ))}
            {rows.length > 0 && (
              <tr style={{ background: 'var(--bg-muted)' }}>
                <td colSpan={6} style={{ fontWeight: 700 }}>Total stock value</td>
                <td className="num" style={{ fontWeight: 700 }}>{formatINR(sumValue(rows))}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="helper-text" style={{ marginTop: 8 }}>
        On-hand stock (graded A, B and ungraded; packed stock excluded) valued at each item&rsquo;s
        weighted-average purchase rate (FR-STK-10). A point-in-time snapshot.
      </p>
    </>
  )
}
