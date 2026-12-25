import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, API_BASE, getAccessToken } from '../../../lib/api'
import type { Channel } from '../../../lib/apiTypes'
import { useDateFilter } from '../../../lib/dateFilter'
import { formatQty } from '../../../lib/format'

/** One row of the dispatch report: ordered (from the indent) vs the manually
 *  entered dispatched and shortage. */
interface ReportRow {
  storeId: string
  itemId: string
  storeCode: string
  itemName: string
  category: string
  channel: string
  baseUom: string
  ordered: string
  dispatched: string
  shortage: string
}

type Sort = '' | 'az' | 'qty' | 'category'

/**
 * Transport — the day's dispatch report: what each store ordered against what
 * actually went out on the trucks, and the shortage between them. Filter by
 * channel and category, sort, and download the table as Excel or PDF.
 */
export default function TransportReportPage() {
  const { dayParam: date } = useDateFilter()
  const queryClient = useQueryClient()
  const [channel, setChannel] = useState('')
  const [category, setCategory] = useState('')
  const [sort, setSort] = useState<Sort>('')
  const [error, setError] = useState<string | null>(null)
  // Edits held until saved, keyed by store+item.
  const [draft, setDraft] = useState<Record<string, { dispatched: string; shortage: string }>>({})
  const [savedKey, setSavedKey] = useState<string | null>(null)

  const rowKey = (r: ReportRow) => `${r.storeId}/${r.itemId}`

  const save = useMutation({
    mutationFn: ({ r, d }: { r: ReportRow; d: { dispatched: string; shortage: string } }) =>
      api<{ ok: boolean }>('/api/v1/dispatches/report/entry', {
        body: { date, storeId: r.storeId, itemId: r.itemId, dispatched: d.dispatched, shortage: d.shortage },
      }),
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not save'),
    onSuccess: (_res, v) => {
      setError(null)
      setSavedKey(rowKey(v.r))
      setDraft((prev) => {
        const next = { ...prev }
        delete next[rowKey(v.r)]
        return next
      })
      void queryClient.invalidateQueries({ queryKey: ['dispatch-report'] })
    },
  })

  const valueOf = (r: ReportRow, field: 'dispatched' | 'shortage') =>
    draft[rowKey(r)]?.[field] ?? r[field]
  const edit = (r: ReportRow, field: 'dispatched' | 'shortage', v: string) => {
    setSavedKey(null)
    setDraft((prev) => {
      const cur = prev[rowKey(r)] ?? { dispatched: r.dispatched, shortage: r.shortage }
      return { ...prev, [rowKey(r)]: { ...cur, [field]: v } }
    })
  }

  const params = useMemo(() => {
    const p = new URLSearchParams({ date })
    if (channel) p.set('channel', channel)
    if (category) p.set('category', category)
    if (sort) p.set('sort', sort)
    return p.toString()
  }, [date, channel, category, sort])

  const query = useQuery({
    queryKey: ['dispatch-report', date, channel, category, sort],
    queryFn: () => api<{ rows: ReportRow[] }>(`/api/v1/dispatches/report?${params}`),
  })
  const rows = query.data?.rows ?? []

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const channels = channelsQuery.data?.channels ?? []

  const categoriesQuery = useQuery({
    queryKey: ['item-categories'],
    queryFn: () => api<{ categories: string[] }>('/api/v1/items/categories'),
  })
  const categories = categoriesQuery.data?.categories ?? []

  // Streams the export with the bearer token — a plain <a href> cannot set an
  // Authorization header, and the download carries whatever the filters show.
  const download = async (format: 'xlsx' | 'pdf') => {
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/api/v1/dispatches/report?${params}&export=${format}`, {
        headers: { ...(getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {}) },
      })
      if (!res.ok) throw new Error(`Download failed (${res.status})`)
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `dispatch-${date}.${format}`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed')
    }
  }

  return (
    <>
      <div className="title-row">
        <h2 className="page-title">Dispatch</h2>
        <span className="muted">Ordered vs dispatched per store — with shortages</span>
        <span className="toolbar-spacer" />
        <select className="input" style={{ maxWidth: 160 }} value={channel} onChange={(e) => setChannel(e.target.value)} aria-label="Filter by channel">
          <option value="">All channels</option>
          {channels.map((c) => (
            <option key={c.id} value={c.name}>{c.name}</option>
          ))}
        </select>
        <select className="input" style={{ maxWidth: 150 }} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select className="input" style={{ maxWidth: 130 }} value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
          <option value="">Store</option>
          <option value="az">A–Z</option>
          <option value="qty">Quantity</option>
          <option value="category">Category</option>
        </select>
        <button className="btn-secondary" type="button" onClick={() => void download('xlsx')}>Excel</button>
        <button className="btn-secondary" type="button" onClick={() => void download('pdf')}>PDF</button>
      </div>

      {error && <div className="alert-error">{error}</div>}
      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}
      {query.isPending && <p className="muted">Loading…</p>}

      {query.data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Store</th>
                <th>Item</th>
                <th>Category</th>
                <th>Channel</th>
                <th className="num">Ordered</th>
                <th className="num">Dispatched</th>
                <th className="num">Shortage</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const key = rowKey(r)
                const dirty = draft[key] !== undefined
                return (
                  <tr key={key}>
                    <td className="muted">{r.storeCode}</td>
                    <td>{r.itemName}</td>
                    <td className="muted">{r.category}</td>
                    <td className="muted">{r.channel || '—'}</td>
                    <td className="num">{formatQty(r.ordered)} <span className="muted">{r.baseUom}</span></td>
                    {/* Dispatched and shortage are entered by hand. */}
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      <input
                        className="input"
                        type="number"
                        min="0"
                        step="0.001"
                        style={{ width: 82, textAlign: 'right' }}
                        value={valueOf(r, 'dispatched')}
                        onChange={(e) => edit(r, 'dispatched', e.target.value)}
                        aria-label={`Dispatched for ${r.itemName} at ${r.storeCode}`}
                      />
                      <span className="muted"> {r.baseUom}</span>
                    </td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      <input
                        className="input"
                        type="number"
                        min="0"
                        step="0.001"
                        style={{ width: 82, textAlign: 'right' }}
                        value={valueOf(r, 'shortage')}
                        onChange={(e) => edit(r, 'shortage', e.target.value)}
                        aria-label={`Shortage for ${r.itemName} at ${r.storeCode}`}
                      />
                      <span className="muted"> {r.baseUom}</span>
                    </td>
                    <td className="num">
                      {dirty ? (
                        <button
                          className="btn-primary"
                          type="button"
                          style={{ padding: '3px 10px', fontSize: 12 }}
                          disabled={save.isPending}
                          onClick={() => save.mutate({ r, d: draft[key] })}
                        >
                          Save
                        </button>
                      ) : savedKey === key ? (
                        <span className="pill pill-green">Saved</span>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="muted" style={{ textAlign: 'center', padding: 18 }}>
                    No indent for this day — nothing to dispatch yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
