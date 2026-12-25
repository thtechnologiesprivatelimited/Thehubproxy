import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { OutstandingRow } from '../../../lib/apiTypes'
import { formatDate, formatINR } from '../../../lib/format'
import { KhataNav } from '../components/KhataNav'

type Sort = 'amount' | 'oldest'

/** Days since the oldest still-unsettled credit — how stale the balance is. */
function ageInDays(iso: string): number {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
}

export default function OutstandingPage() {
  const navigate = useNavigate()
  const [sort, setSort] = useState<Sort>('amount')
  const { data, isPending, error } = useQuery({
    queryKey: ['khata', 'outstanding', sort],
    queryFn: () =>
      api<{ outstanding: OutstandingRow[] }>(`/api/v1/khata/outstanding?sort=${sort}`),
  })

  const rows = data?.outstanding ?? []
  const dueRows = rows.filter((r) => Number(r.balance) > 0)
  const advanceRows = rows.filter((r) => Number(r.balance) < 0)
  const totalDue = dueRows.reduce((sum, r) => sum + Number(r.balance), 0)
  const totalAdvance = advanceRows.reduce((sum, r) => sum - Number(r.balance), 0)

  return (
    <>
      <KhataNav />

      <div className="metric-grid">
        <div className="metric-card">
          <p className="metric-label">Total outstanding</p>
          <p className="metric-value">{formatINR(totalDue)}</p>
          <p className="metric-sub">payable across {dueRows.length} vendors</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Advances paid</p>
          <p className="metric-value">{formatINR(totalAdvance)}</p>
          <p className="metric-sub">with {advanceRows.length} vendors</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Net position</p>
          <p className="metric-value">{formatINR(totalDue - totalAdvance)}</p>
          <p className="metric-sub">outstanding minus advances</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Open khatas</p>
          <p className="metric-value">{rows.length}</p>
          <p className="metric-sub">vendors with a nonzero balance</p>
        </div>
      </div>

      <div className="title-row">
        <h2 className="section-title">Vendors with balance</h2>
        <span className="toolbar-spacer" />
        <label className="muted" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          Sort by
          <select
            className="input"
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
            style={{ marginLeft: 8 }}
          >
            <option value="amount">Amount (largest first)</option>
            <option value="oldest">Oldest unpaid</option>
          </select>
        </label>
      </div>
      {error instanceof Error && <div className="alert-error">{error.message}</div>}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Vendor</th>
              <th>Phone</th>
              <th className="num">Balance</th>
              <th>Oldest unpaid</th>
            </tr>
          </thead>
          <tbody>
            {isPending && (
              <tr>
                <td colSpan={4} className="muted">Loading…</td>
              </tr>
            )}
            {!isPending && rows.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">All khatas are settled.</td>
              </tr>
            )}
            {rows.map((r) => {
              const balance = Number(r.balance)
              return (
                <tr
                  key={r.vendorId}
                  className="row-link"
                  onClick={() => navigate(`/khata/vendors/${r.vendorId}`)}
                >
                  <td>{r.name}</td>
                  <td className="muted">{r.phone}</td>
                  <td className="num">
                    {balance < 0 ? (
                      <>
                        <span className="delta-neg">{formatINR(-balance)}</span>{' '}
                        <span className="pill pill-green">Advance</span>
                      </>
                    ) : (
                      formatINR(balance)
                    )}
                  </td>
                  <td className="muted">
                    {r.oldestUnpaid ? (
                      <>
                        {formatDate(r.oldestUnpaid)}
                        <span className="muted"> · {ageInDays(r.oldestUnpaid)}d</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
