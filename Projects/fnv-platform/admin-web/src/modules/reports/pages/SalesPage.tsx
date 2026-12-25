import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { SalesDrill, SalesReport, SalesRow } from '../../../lib/apiTypes'
import { downloadCsv } from '../../../lib/csv'
import { formatDate, formatDateTime, formatINR, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { ReportsNav } from '../components/ReportsNav'

function sumBy(rows: SalesRow[], pick: (r: SalesRow) => string): number {
  return rows.reduce((sum, r) => sum + Number(pick(r)), 0)
}

// A stable key for one aggregated cell, used to track which row is expanded.
function cellKey(r: SalesRow): string {
  return `${r.day}|${r.storeCode ?? ''}|${r.itemId}`
}

function InvoiceStatusPill({ status }: { status: string }) {
  if (status === 'issued') return <span className="pill pill-green">Issued</span>
  if (status === 'corrected') return <span className="pill pill-amber">Corrected</span>
  return <span className="pill pill-brand">{status || 'Draft'}</span>
}

// SalesDrill shows the confirmed dispatch lines that make up one sales cell and
// the invoice document(s) that bill it — the "why is this number what it is?"
// view. It fetches lazily (only mounted when its row is expanded).
function SalesDrillPanel({
  date,
  itemId,
  store,
}: {
  date: string
  itemId: string
  store: string
}) {
  const drill = useQuery({
    queryKey: ['sales-drill', date, itemId, store],
    queryFn: () =>
      api<SalesDrill>(
        `/api/v1/analytics/sales/lines?date=${encodeURIComponent(date)}` +
          `&itemId=${encodeURIComponent(itemId)}&store=${encodeURIComponent(store)}`,
      ),
  })

  if (drill.isPending) return <p className="muted">Loading source rows…</p>
  if (drill.error instanceof Error)
    return <div className="alert-error">{drill.error.message}</div>

  const lines = drill.data?.lines ?? []
  const documents = drill.data?.documents ?? []

  return (
    <div style={{ padding: '4px 2px 10px' }}>
      {lines.length === 0 ? (
        <p className="muted">No confirmed dispatch lines behind this cell.</p>
      ) : (
        <table className="table" style={{ marginBottom: 12 }}>
          <thead>
            <tr>
              <th>Vehicle</th>
              <th>Gate</th>
              <th>Grade</th>
              <th className="num">Qty</th>
              <th className="num">Returned</th>
              <th className="num">Net qty</th>
              <th className="num">Rate</th>
              <th className="num">Value</th>
              <th>Confirmed</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={`${l.dispatchId}-${l.grade}-${i}`}>
                <td>{l.vehicleNumber || '—'}</td>
                <td className="muted">{l.gate || '—'}</td>
                <td>
                  <span className="chip">{l.grade}</span>
                </td>
                <td className="num">{formatQty(l.qty)}</td>
                <td className="num">
                  {Number(l.returnedQty) > 0 ? formatQty(l.returnedQty) : '—'}
                </td>
                <td className="num">{formatQty(l.netQty)}</td>
                <td className="num">{formatINR(l.rate)}</td>
                <td className="num">{formatINR(l.value)}</td>
                <td className="muted">
                  {l.confirmedAt ? formatDateTime(l.confirmedAt) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div>
        <span className="metric-label" style={{ marginRight: 8 }}>
          Source documents
        </span>
        {documents.length === 0 ? (
          <span className="muted">No invoice generated for this store-day yet.</span>
        ) : (
          documents.map((doc) => (
            <Link
              key={doc.invoiceId}
              to={`/invoices/${doc.invoiceId}`}
              className="chip"
              style={{ marginRight: 8, textDecoration: 'none' }}
            >
              {doc.formattedNumber || 'Draft invoice'} <InvoiceStatusPill status={doc.status} />
            </Link>
          ))
        )}
      </div>
    </div>
  )
}

export default function SalesPage() {
  const { rangeParams, from, to, label } = useDateFilter()
  // Which cell's drill-through is open (single-open keeps the table readable).
  const [openCell, setOpenCell] = useState<string | null>(null)

  const salesQuery = useQuery({
    queryKey: ['analytics-sales', from, to],
    queryFn: () =>
      api<SalesReport>(`/api/v1/analytics/sales${rangeParams ? `?${rangeParams}` : ''}`),
  })
  const rows = salesQuery.data?.rows ?? []

  // Rows arrive sorted by day; group them for the per-day sections.
  const days: { day: string; rows: SalesRow[] }[] = []
  for (const row of rows) {
    const last = days[days.length - 1]
    if (last && last.day === row.day) last.rows.push(row)
    else days.push({ day: row.day, rows: [row] })
  }

  const channels = [...new Set(rows.map((r) => r.channel))]

  function exportCsv() {
    downloadCsv(
      `sales_${from ?? 'all'}_${to ?? 'all'}.csv`,
      ['day', 'channel', 'store', 'category', 'item', 'qty', 'value'],
      rows.map((r) => [r.day, r.channel, r.storeCode ?? '', r.category ?? '', r.nameEn, r.qty, r.value]),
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

      {salesQuery.error instanceof Error && (
        <div className="alert-error">{salesQuery.error.message}</div>
      )}

      <div className="metric-grid">
        <div className="metric-card">
          <p className="metric-label">Grand total</p>
          <p className="metric-value">{formatINR(sumBy(rows, (r) => r.value))}</p>
          <p className="metric-sub">billed value across the range</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Quantity sold</p>
          <p className="metric-value">{formatQty(sumBy(rows, (r) => r.qty))}</p>
          <p className="metric-sub">all items, base UOM</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Days with sales</p>
          <p className="metric-value">{days.length}</p>
          <p className="metric-sub">{label}</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Channels</p>
          <p className="metric-value">{channels.length}</p>
          <p className="metric-sub">{channels.length > 0 ? channels.join(', ') : '—'}</p>
        </div>
      </div>

      {salesQuery.isPending && <p className="muted">Loading…</p>}
      {!salesQuery.isPending && rows.length === 0 && (
        <div className="placeholder">
          <h2>No sales in this range</h2>
          <p>Widen the range — invoiced sales appear here per day and channel.</p>
        </div>
      )}

      {days.map((group) => (
        <div key={group.day} style={{ marginBottom: 20 }}>
          <h2 className="section-title">
            {formatDate(group.day)}{' '}
            {[...new Set(group.rows.map((r) => r.channel))].map((c) => (
              <span key={c} className="chip">
                {c}
              </span>
            ))}
          </h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Store</th>
                  <th>Category</th>
                  <th>Item</th>
                  <th className="num">Qty</th>
                  <th className="num">Value</th>
                </tr>
              </thead>
              <tbody>
                {group.rows.map((r) => {
                  const key = cellKey(r)
                  const isOpen = openCell === key
                  return (
                    <Fragment key={key}>
                      <tr
                        onClick={() => setOpenCell(isOpen ? null : key)}
                        style={{ cursor: 'pointer' }}
                        title="Show the dispatch lines and invoice behind this figure"
                      >
                        <td>
                          <span className="chip">{r.channel}</span>
                        </td>
                        <td className="muted">{r.storeCode ?? '—'}</td>
                        <td className="muted">{r.category ?? '—'}</td>
                        <td>
                          <span style={{ color: 'var(--brand)', marginRight: 6 }}>
                            {isOpen ? '▾' : '▸'}
                          </span>
                          {r.nameEn}
                        </td>
                        <td className="num">{formatQty(r.qty)}</td>
                        <td className="num">{formatINR(r.value)}</td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={6} style={{ background: 'var(--bg-muted)' }}>
                            <SalesDrillPanel
                              date={r.day}
                              itemId={r.itemId}
                              store={r.storeCode ?? ''}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
                <tr style={{ background: 'var(--bg-muted)' }}>
                  <td colSpan={4} style={{ fontWeight: 600 }}>
                    Day total
                  </td>
                  <td className="num" style={{ fontWeight: 600 }}>
                    {formatQty(sumBy(group.rows, (r) => r.qty))}
                  </td>
                  <td className="num" style={{ fontWeight: 600 }}>
                    {formatINR(sumBy(group.rows, (r) => r.value))}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </>
  )
}
