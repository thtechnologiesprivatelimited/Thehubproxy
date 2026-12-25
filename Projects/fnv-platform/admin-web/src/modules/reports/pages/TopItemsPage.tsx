import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { TopItemRow, TopItemsReport } from '../../../lib/apiTypes'
import { downloadCsv } from '../../../lib/csv'
import { formatINR, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { ReportsNav } from '../components/ReportsNav'

/**
 * What sells most, set against what was asked for.
 *
 * Revenue alone would answer "what do we sell", which is only half of a buying
 * decision. The column that changes behaviour is fill %: an item can be near
 * the top on demand and still be leaving money on the table because supply
 * keeps falling short. Sorting by the gap surfaces exactly those items.
 */

type SortKey = 'revenue' | 'soldQty' | 'demandedQty' | 'gap'

/** Quantity the buyer failed to supply — the size of the missed opportunity. */
function shortfall(r: TopItemRow): number {
  return Math.max(Number(r.demandedQty) - Number(r.soldQty), 0)
}

function fillTone(pct: string | null): string {
  if (pct === null) return 'chip'
  const value = Number(pct)
  if (value < 80) return 'pill pill-amber'
  if (value < 95) return 'pill pill-brand'
  return 'pill pill-green'
}

export default function TopItemsPage() {
  const { rangeParams, from, to, label } = useDateFilter()
  const [sort, setSort] = useState<SortKey>('revenue')
  const [channel, setChannel] = useState('')
  const [store, setStore] = useState('')

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: { id: string; code: string; name: string }[] }>('/api/v1/channels'),
  })

  const query = useQuery({
    queryKey: ['analytics-top-items', from, to, channel, store],
    queryFn: () =>
      api<TopItemsReport>(
        `/api/v1/analytics/top-items?${rangeParams ? `${rangeParams}&` : ''}limit=100` +
          `${channel ? `&channel=${channel}` : ''}${store ? `&store=${encodeURIComponent(store)}` : ''}`,
      ),
  })
  const rows = query.data?.rows ?? []

  // The server ranks by revenue; re-sorting is client-side so switching views
  // is instant and every view covers the same set of items.
  const sorted = [...rows].sort((a, b) => {
    if (sort === 'gap') return shortfall(b) - shortfall(a)
    return Number(b[sort]) - Number(a[sort])
  })

  const totalRevenue = rows.reduce((s, r) => s + Number(r.revenue), 0)
  const totalSold = rows.reduce((s, r) => s + Number(r.soldQty), 0)
  const totalDemanded = rows.reduce((s, r) => s + Number(r.demandedQty), 0)
  const overallFill = totalDemanded > 0 ? (100 * totalSold) / totalDemanded : null
  const shortItems = rows.filter((r) => r.fillPct !== null && Number(r.fillPct) < 80)

  function exportCsv() {
    downloadCsv(
      `top-items_${from ?? 'all'}_${to ?? 'all'}.csv`,
      ['item', 'demanded', 'sold', 'fill_pct', 'revenue', 'stores', 'order_lines'],
      sorted.map((r) => [
        r.nameEn, r.demandedQty, r.soldQty, r.fillPct ?? '',
        r.revenue, String(r.stores), String(r.orderLines),
      ]),
    )
  }

  return (
    <>
      <ReportsNav />

      <div className="toolbar">
        <label className="field">
          Rank by
          <select
            className="input"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            style={{ width: 190 }}
          >
            <option value="revenue">Revenue</option>
            <option value="soldQty">Quantity sold</option>
            <option value="demandedQty">Demand</option>
            <option value="gap">Unfilled demand</option>
          </select>
        </label>
        <label className="field">
          Channel
          <select className="input" value={channel} onChange={(e) => setChannel(e.target.value)} style={{ width: 150 }}>
            <option value="">All channels</option>
            {(channelsQuery.data?.channels ?? []).map((c) => (
              <option key={c.id} value={c.code}>{c.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Store code
          <input className="input" value={store} onChange={(e) => setStore(e.target.value)} placeholder="e.g. ST-01" style={{ width: 140 }} />
        </label>
        <span className="toolbar-spacer" />
        <button
          className="btn-secondary"
          type="button"
          onClick={exportCsv}
          disabled={sorted.length === 0}
        >
          Download CSV
        </button>
      </div>

      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}

      <div className="metric-grid">
        <div className="metric-card">
          <p className="metric-label">Revenue</p>
          <p className="metric-value">{formatINR(totalRevenue)}</p>
          <p className="metric-sub">{label}</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Items sold</p>
          <p className="metric-value">{rows.length}</p>
          <p className="metric-sub">distinct items with demand or sales</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Overall fill</p>
          <p className="metric-value">
            {overallFill === null ? '—' : `${overallFill.toFixed(1)}%`}
          </p>
          <p className="metric-sub">
            {formatQty(totalSold)} sold of {formatQty(totalDemanded)} demanded
          </p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Under-supplied</p>
          <p className="metric-value">{shortItems.length}</p>
          <p className="metric-sub">items filling below 80% — buy more of these</p>
        </div>
      </div>

      {query.isPending && <p className="muted">Loading…</p>}
      {!query.isPending && rows.length === 0 && (
        <div className="placeholder">
          <h2>Nothing in this range</h2>
          <p>
            Widen the dates. An item appears once it has been ordered on an indent or dispatched.
          </p>
        </div>
      )}

      {sorted.length > 0 && (
        <>
          <h2 className="section-title">
            {sort === 'gap' ? 'Biggest unfilled demand' : 'Top items'}
          </h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Item</th>
                  <th className="num">Demanded</th>
                  <th className="num">Sold</th>
                  <th className="num">Short by</th>
                  <th>Fill</th>
                  <th className="num">Revenue</th>
                  <th className="num">Stores</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r, i) => (
                  <tr key={r.itemId}>
                    <td className="muted">{i + 1}</td>
                    <td style={{ fontWeight: 600 }}>{r.nameEn}</td>
                    <td className="num">{formatQty(r.demandedQty)}</td>
                    <td className="num">{formatQty(r.soldQty)}</td>
                    <td className="num">
                      {shortfall(r) > 0 ? (
                        formatQty(shortfall(r))
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {r.fillPct === null ? (
                        <span className="muted" title="Dispatched without an indent line">
                          no demand
                        </span>
                      ) : (
                        <span className={fillTone(r.fillPct)}>{r.fillPct}%</span>
                      )}
                    </td>
                    <td className="num">{formatINR(r.revenue)}</td>
                    <td className="num">{r.stores > 0 ? r.stores : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="helper-text">
            Demand is what the indents asked for; sold is what was dispatched, net of returns, with
            grade B at half rate. Fill above 100% means more went out than was ordered.
          </p>
        </>
      )}
    </>
  )
}
