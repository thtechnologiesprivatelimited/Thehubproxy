import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type {
  WastageDrillLine,
  WastageReport,
  WastageRow,
  WastageSource,
} from '../../../lib/apiTypes'
import { downloadXlsx } from '../../../lib/xlsx'
import { formatDate, formatDateTime, formatINR, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { ReportsNav } from '../components/ReportsNav'

function SourcePill({ source }: { source: WastageSource }) {
  if (source === 'grading') return <span className="pill pill-amber">Grading</span>
  if (source === 'packing') return <span className="pill pill-blue">Packing</span>
  return <span className="pill pill-red">RTV</span>
}

function sumBy(rows: WastageRow[], pick: (r: WastageRow) => string): number {
  return rows.reduce((sum, r) => sum + Number(pick(r)), 0)
}

// The drill behind one wastage cell (FR-ANL-07): the individual wastage records
// and the document each came from. Fetched lazily — only mounted when expanded.
function WastageDrillPanel({
  date,
  itemId,
  source,
}: {
  date: string
  itemId: string
  source: WastageSource
}) {
  const drill = useQuery({
    queryKey: ['wastage-drill', date, itemId, source],
    queryFn: () =>
      api<{ lines: WastageDrillLine[] }>(
        `/api/v1/analytics/wastage/lines?date=${encodeURIComponent(date)}` +
          `&itemId=${encodeURIComponent(itemId)}&source=${encodeURIComponent(source)}`,
      ),
  })

  if (drill.isPending) return <p className="muted">Loading source records…</p>
  if (drill.error instanceof Error)
    return <div className="alert-error">{drill.error.message}</div>

  const lines = drill.data?.lines ?? []
  if (lines.length === 0)
    return <p className="muted">No wastage records behind this cell.</p>

  return (
    <div style={{ padding: '4px 2px 10px' }}>
      <table className="table">
        <thead>
          <tr>
            <th>Recorded</th>
            <th>By</th>
            <th>Reason</th>
            <th>Store</th>
            <th className="num">Qty</th>
            <th className="num">Value</th>
            <th>Evidence</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id}>
              <td className="muted">{formatDateTime(l.ts)}</td>
              <td>{l.actor || '—'}</td>
              <td className="muted">
                {l.rtvType ? <span className="chip">{l.rtvType}</span> : null}
                {l.reason || (l.rtvType ? '' : '—')}
              </td>
              <td className="muted">{l.storeCode || '—'}</td>
              <td className="num">{formatQty(l.qty)}</td>
              <td className="num">{formatINR(l.value)}</td>
              <td>
                {l.mediaId ? (
                  <span className="pill pill-green">Video</span>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function WastagePage() {
  const { rangeParams, from, to } = useDateFilter()
  const [item, setItem] = useState('')
  // Which cell's drill is open (single-open keeps the table readable).
  const [openCell, setOpenCell] = useState<string | null>(null)

  const itemsQuery = useQuery({
    queryKey: ['items-lite'],
    queryFn: () => api<{ items: { id: string; nameEn: string }[] }>('/api/v1/items'),
  })

  const wastageQuery = useQuery({
    queryKey: ['analytics-wastage', from, to, item],
    queryFn: () => {
      const qs = new URLSearchParams(rangeParams)
      if (item) qs.set('items', item)
      const q = qs.toString()
      return api<WastageReport>(`/api/v1/analytics/wastage${q ? `?${q}` : ''}`)
    },
  })
  const rows = wastageQuery.data?.rows ?? []

  // Rows arrive sorted by day; group them for the per-day sections.
  const days: { day: string; rows: WastageRow[] }[] = []
  for (const row of rows) {
    const last = days[days.length - 1]
    if (last && last.day === row.day) last.rows.push(row)
    else days.push({ day: row.day, rows: [row] })
  }

  // Re-issues the on-screen query as XLSX so the export carries the exact same
  // date range and item filter (FR-ANL-06).
  const [exportError, setExportError] = useState<string | null>(null)
  function exportXlsx() {
    const qs = new URLSearchParams(rangeParams)
    if (item) qs.set('items', item)
    const q = qs.toString()
    setExportError(null)
    downloadXlsx(
      `/api/v1/analytics/wastage${q ? `?${q}` : ''}`,
      `wastage_${from ?? 'all'}_${to ?? 'all'}.xlsx`,
    ).catch((e) => setExportError(e instanceof Error ? e.message : 'Export failed'))
  }

  return (
    <>
      <ReportsNav />

      <div className="toolbar">
        <label className="field">
          Item
          <select
            className="input"
            value={item}
            onChange={(e) => setItem(e.target.value)}
            style={{ width: 180 }}
          >
            <option value="">All items</option>
            {(itemsQuery.data?.items ?? []).map((it) => (
              <option key={it.id} value={it.id}>{it.nameEn}</option>
            ))}
          </select>
        </label>
        <span className="toolbar-spacer" />
        <button
          className="btn-secondary"
          type="button"
          onClick={exportXlsx}
          disabled={rows.length === 0}
        >
          Download XLSX
        </button>
      </div>

      {exportError && <div className="alert-error">{exportError}</div>}
      {wastageQuery.error instanceof Error && (
        <div className="alert-error">{wastageQuery.error.message}</div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Source</th>
              <th className="num">Qty</th>
              <th className="num">Value</th>
            </tr>
          </thead>
          <tbody>
            {wastageQuery.isPending && (
              <tr>
                <td colSpan={4} className="muted">Loading…</td>
              </tr>
            )}
            {!wastageQuery.isPending && rows.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">No wastage recorded in this range.</td>
              </tr>
            )}
            {days.map((group) => (
              <Fragment key={group.day}>
                <tr>
                  <td
                    colSpan={4}
                    style={{ background: 'var(--bg-muted)', fontWeight: 650, fontSize: 12 }}
                  >
                    {formatDate(group.day)}
                  </td>
                </tr>
                {group.rows.map((r) => {
                  const key = `${r.day}-${r.itemId}-${r.source}`
                  const open = openCell === key
                  return (
                    <Fragment key={key}>
                      <tr
                        className="row-link"
                        onClick={() => setOpenCell(open ? null : key)}
                        title="Show the wastage records behind this figure"
                      >
                        <td>
                          <span className="muted" style={{ marginRight: 4 }}>
                            {open ? '▾' : '▸'}
                          </span>
                          {r.nameEn} <span className="muted">({r.nameHi})</span>
                        </td>
                        <td>
                          <SourcePill source={r.source} />
                        </td>
                        <td className="num">
                          {formatQty(r.qty)}
                          {r.pctOfThroughput != null && r.pctOfThroughput !== '' && (
                            <span className="muted" style={{ fontSize: 11, marginLeft: 4 }}>
                              ({r.pctOfThroughput}%)
                            </span>
                          )}
                        </td>
                        <td className="num">{formatINR(r.value)}</td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={4} style={{ background: 'var(--bg-muted)' }}>
                            <WastageDrillPanel
                              date={r.day}
                              itemId={r.itemId}
                              source={r.source}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
                <tr>
                  <td colSpan={2} style={{ fontWeight: 600, fontSize: 12 }} className="muted">
                    Day total
                  </td>
                  <td className="num" style={{ fontWeight: 600 }}>
                    {formatQty(sumBy(group.rows, (r) => r.qty))}
                  </td>
                  <td className="num" style={{ fontWeight: 600 }}>
                    {formatINR(sumBy(group.rows, (r) => r.value))}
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
                  {formatQty(sumBy(rows, (r) => r.qty))}
                </td>
                <td className="num" style={{ fontWeight: 700 }}>
                  {formatINR(sumBy(rows, (r) => r.value))}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="helper-text" style={{ marginTop: 8 }}>
        Wastage is valued at the billing rate. Sources: grading rejects, packing damage and
        RTV waste after re-inspection.
      </p>
    </>
  )
}
