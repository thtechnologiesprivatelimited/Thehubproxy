import { Fragment } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { CountVarianceReport, CountVarianceRow } from '../../../lib/apiTypes'
import { downloadCsv } from '../../../lib/csv'
import { formatDate, formatINR, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { ReportsNav } from '../components/ReportsNav'

function sumBy(rows: CountVarianceRow[], pick: (r: CountVarianceRow) => string): number {
  return rows.reduce((sum, r) => sum + Number(pick(r)), 0)
}

function gradeLabel(grade: CountVarianceRow['grade']): string {
  return grade === 'U' ? 'Ungraded' : `Grade ${grade}`
}

/** A signed quantity/value: negative is shrinkage (loss), positive is found stock. */
function Signed({ value, kind }: { value: string; kind: 'qty' | 'money' }) {
  const n = Number(value)
  const color = n < 0 ? '#a13232' : n > 0 ? 'var(--ok-text)' : 'var(--text-muted)'
  const text = kind === 'money' ? formatINR(value) : `${n > 0 ? '+' : ''}${formatQty(value)}`
  return <span style={{ color, fontWeight: 600 }}>{text}</span>
}

export default function CountVariancePage() {
  const { rangeParams, from, to } = useDateFilter()

  const query = useQuery({
    queryKey: ['analytics-count-variance', from, to],
    queryFn: () =>
      api<CountVarianceReport>(
        `/api/v1/analytics/count-variance${rangeParams ? `?${rangeParams}` : ''}`,
      ),
  })
  const rows = query.data?.rows ?? []

  // Rows arrive sorted by day (desc); group them for the per-day sections.
  const days: { day: string; rows: CountVarianceRow[] }[] = []
  for (const row of rows) {
    const last = days[days.length - 1]
    if (last && last.day === row.day) last.rows.push(row)
    else days.push({ day: row.day, rows: [row] })
  }

  function exportCsv() {
    downloadCsv(
      `count-variance_${from ?? 'all'}_${to ?? 'all'}.csv`,
      ['day', 'item_en', 'item_hi', 'grade', 'variance', 'value'],
      rows.map((r) => [r.day, r.nameEn, r.nameHi, r.grade, r.variance, r.value]),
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
              <th>Grade</th>
              <th className="num">Variance</th>
              <th className="num">Value</th>
            </tr>
          </thead>
          <tbody>
            {query.isPending && (
              <tr><td colSpan={4} className="muted">Loading…</td></tr>
            )}
            {!query.isPending && rows.length === 0 && (
              <tr><td colSpan={4} className="muted">No stock counts recorded in this range.</td></tr>
            )}
            {days.map((group) => (
              <Fragment key={group.day}>
                <tr>
                  <td colSpan={4} style={{ background: 'var(--bg-muted)', fontWeight: 650, fontSize: 12 }}>
                    {formatDate(group.day)}
                  </td>
                </tr>
                {group.rows.map((r) => (
                  <tr key={`${r.day}-${r.itemId}-${r.grade}`}>
                    <td>{r.nameEn} <span className="muted">({r.nameHi})</span></td>
                    <td>{gradeLabel(r.grade)}</td>
                    <td className="num"><Signed value={r.variance} kind="qty" /></td>
                    <td className="num"><Signed value={r.value} kind="money" /></td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={2} style={{ fontWeight: 600, fontSize: 12 }} className="muted">Day total</td>
                  <td className="num" style={{ fontWeight: 600 }}>
                    <Signed value={String(sumBy(group.rows, (r) => r.variance))} kind="qty" />
                  </td>
                  <td className="num" style={{ fontWeight: 600 }}>
                    <Signed value={String(sumBy(group.rows, (r) => r.value))} kind="money" />
                  </td>
                </tr>
              </Fragment>
            ))}
            {rows.length > 0 && (
              <tr style={{ background: 'var(--bg-muted)' }}>
                <td colSpan={2} style={{ fontWeight: 700 }}>
                  Grand total — {days.length} day{days.length === 1 ? '' : 's'}
                </td>
                <td className="num" style={{ fontWeight: 700 }}>
                  <Signed value={String(sumBy(rows, (r) => r.variance))} kind="qty" />
                </td>
                <td className="num" style={{ fontWeight: 700 }}>
                  <Signed value={String(sumBy(rows, (r) => r.value))} kind="money" />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="helper-text" style={{ marginTop: 8 }}>
        Count variance is the physical count minus the system figure (FR-STK-12), valued at the
        item&rsquo;s weighted-average purchase rate. Negative is shrinkage; positive is found stock.
      </p>
    </>
  )
}
