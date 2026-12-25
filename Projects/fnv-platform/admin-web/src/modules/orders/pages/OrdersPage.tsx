import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api, API_BASE, getAccessToken } from '../../../lib/api'
import type {
  ChannelStore,
  Indent,
  Item,
  RequirementItem,
  RequirementStoreLine,
} from '../../../lib/apiTypes'
import { formatDateTime, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { OrdersNav } from '../components/OrdersNav'

function StatusPill({ status }: { status: string }) {
  if (status === 'imported') return <span className="pill pill-green">Imported</span>
  if (status === 'needs_review') return <span className="pill pill-amber">Needs review</span>
  return <span className="pill pill-brand">{status}</span>
}

// Download the original imported file (kept in import_files). The bytes need
// the Bearer token, so a bare href can't do it — fetch as a blob, then save it
// under the server-provided filename.
async function downloadIndentFile(indentId: string): Promise<void> {
  const token = getAccessToken()
  const res = await fetch(`${API_BASE}/api/v1/indents/${indentId}/file`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`)
  const cd = res.headers.get('Content-Disposition') ?? ''
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd)
  const filename = match ? decodeURIComponent(match[1]) : `indent-${indentId}.xlsx`
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export default function OrdersPage() {
  const { dayParam: date } = useDateFilter()
  const [downloadError, setDownloadError] = useState<string | null>(null)
  // FR-IND-10: which stores make up an item's requirement. The consolidated
  // row answers "how much"; a buyer's next question is always "for whom".
  const queryClient = useQueryClient()
  const [drillItem, setDrillItem] = useState<string | null>(null)
  // Corrections to an imported order line. A marketplace sending 8510 where it
  // meant 85 used to have no remedy short of re-importing the whole day.
  const [qtyDraft, setQtyDraft] = useState<Record<string, string>>({})
  const [lineNote, setLineNote] = useState<string[] | null>(null)
  const [lineError, setLineError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  // The line whose item/store is being changed. A separate panel rather than
  // more columns: the drill-down is already dense, and re-pointing a line is a
  // deliberate correction rather than routine typing.
  const [movingLine, setMovingLine] = useState<RequirementStoreLine | null>(null)
  // FR-IND-14: the full import summary in one place — the counts lived on the
  // import screen and the user/time on this one, so no view showed all six.
  const [openSummary, setOpenSummary] = useState<string | null>(null)

  const requirementsQuery = useQuery({
    queryKey: ['requirements', date],
    queryFn: () =>
      api<{ items: RequirementItem[]; openQuarantine: number }>(`/api/v1/requirements?date=${date}`),
  })
  const indentsQuery = useQuery({
    queryKey: ['indents', date],
    queryFn: () => api<{ indents: Indent[] }>(`/api/v1/indents?date=${date}`),
  })

  const drillQuery = useQuery({
    queryKey: ['requirement-lines', date, drillItem],
    queryFn: () =>
      api<{ lines: RequirementStoreLine[] }>(
        `/api/v1/requirements/lines?date=${date}&itemId=${drillItem}`,
      ),
    enabled: drillItem !== null,
  })

  // Both corrections invalidate everything: the requirement, the drill-down and
  // the day's buy list all derive from this one row.
  function afterLineChange(notes: unknown) {
    setLineError(null)
    setLineNote(Array.isArray(notes) ? (notes as string[]) : null)
    setConfirmDelete(null)
    void queryClient.invalidateQueries()
  }

  const editLine = useMutation({
    mutationFn: (l: RequirementStoreLine) =>
      api<{ notes?: string[] }>(`/api/v1/order-lines/${l.id}`, {
        method: 'PATCH',
        body: { orderedQty: (qtyDraft[l.id] ?? l.qty).trim() },
      }),
    onError: (e: unknown) => setLineError(e instanceof Error ? e.message : 'The order could not be changed'),
    onSuccess: (res: { notes?: string[] }) => afterLineChange(res.notes),
  })

  const moveLine = useMutation({
    mutationFn: (v: { line: RequirementStoreLine; itemId?: string; storeId?: string }) =>
      api<{ notes?: string[] }>(`/api/v1/order-lines/${v.line.id}`, {
        method: 'PATCH',
        body: { ...(v.itemId ? { itemId: v.itemId } : {}), ...(v.storeId ? { storeId: v.storeId } : {}) },
      }),
    onError: (e: unknown) => setLineError(e instanceof Error ? e.message : 'The order could not be moved'),
    onSuccess: (res: { notes?: string[] }) => {
      setMovingLine(null)
      afterLineChange(res.notes)
    },
  })

  const removeLine = useMutation({
    mutationFn: (l: RequirementStoreLine) =>
      api<{ notes?: string[] }>(`/api/v1/order-lines/${l.id}`, { method: 'DELETE' }),
    onError: (e: unknown) => setLineError(e instanceof Error ? e.message : 'The order could not be removed'),
    onSuccess: (res: { notes?: string[] }) => afterLineChange(res.notes),
  })

  const reqItems = requirementsQuery.data?.items ?? []
  const openQuarantine = requirementsQuery.data?.openQuarantine ?? 0
  const allIndents = indentsQuery.data?.indents ?? []
  const [orderSearch, setOrderSearch] = useState('')
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const needle = orderSearch.trim().toLowerCase()
  const indents =
    needle === ''
      ? allIndents
      : allIndents.filter((ind) =>
          [ind.channelCode, ind.source, ind.status, ind.createdByName ?? '']
            .some((f) => f.toLowerCase().includes(needle)),
        )

  // Deleting an order removes its POs and lines and rebuilds the day's buying
  // plan. There is no undo, so the button asks first and names what goes.
  const deleteIndent = useMutation({
    mutationFn: (id: string) =>
      api<{ deleted: boolean; pos: number; poLines: number }>(`/api/v1/indents/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      setDeleteError(null)
      void queryClient.invalidateQueries({ queryKey: ['indents', date] })
      void queryClient.invalidateQueries({ queryKey: ['requirements', date] })
    },
    onError: (e) => setDeleteError(e instanceof Error ? e.message : 'Delete failed'),
  })

  // Channel columns are the union of every byChannel key, in stable order.
  const channelCodes = [...new Set(reqItems.flatMap((it) => Object.keys(it.byChannel)))].sort()

  return (
    <>
      <OrdersNav />

      <div className="toolbar">
        <span className="toolbar-spacer" />
        <Link className="btn-secondary" to="/orders/manual">
          Create manual indent
        </Link>
        <Link className="btn-primary" to="/orders/import">
          Import order file
        </Link>
      </div>

      {downloadError && <div className="alert-error">{downloadError}</div>}

      {lineNote && lineNote.length > 0 && (
        /* Page level, NOT inside the drill-down. Re-pointing a line moves it to
           another item, so the panel it was corrected in no longer contains it
           — and the note explaining that the CHANNEL CODE is still mapped
           elsewhere would vanish at the exact moment it matters. */
        <div className="alert-warn">
          {lineNote.map((n) => (
            <div key={n}>{n}</div>
          ))}
        </div>
      )}

      {openQuarantine > 0 && (
        <div className="alert-warn">
          {openQuarantine} order {openQuarantine === 1 ? 'row is' : 'rows are'} waiting in
          quarantine — channel items we couldn&rsquo;t match.{' '}
          <Link to={`/orders/quarantine?date=${date}`}>Resolve pending items →</Link>
        </div>
      )}

      <h2 className="section-title">Requirement — what the channels ordered</h2>
      {requirementsQuery.error instanceof Error && (
        <div className="alert-error">{requirementsQuery.error.message}</div>
      )}
      <div className="table-wrap" style={{ marginBottom: 24 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              {channelCodes.map((code) => (
                <th className="num" key={code}>
                  {code}
                </th>
              ))}
              <th className="num">Total</th>
              <th>UOM</th>
            </tr>
          </thead>
          <tbody>
            {requirementsQuery.isPending && (
              <tr>
                <td colSpan={channelCodes.length + 3} className="muted">Loading…</td>
              </tr>
            )}
            {!requirementsQuery.isPending && reqItems.length === 0 && (
              <tr>
                <td colSpan={channelCodes.length + 3} className="muted">
                  No orders imported for this date yet.
                </td>
              </tr>
            )}
            {reqItems.flatMap((it) => [
              <tr
                key={it.itemId}
                onClick={() => setDrillItem((cur) => (cur === it.itemId ? null : it.itemId))}
                style={{ cursor: 'pointer' }}
                title="Show the stores behind this requirement"
              >
                <td>
                  <span className="muted" style={{ marginRight: 4 }}>
                    {drillItem === it.itemId ? '▾' : '▸'}
                  </span>
                  {it.nameEn}
                  {it.nameHi && <span className="muted"> · {it.nameHi}</span>}
                </td>
                {channelCodes.map((code) => (
                  <td className="num" key={code}>
                    {it.byChannel[code] !== undefined ? formatQty(it.byChannel[code]) : '—'}
                  </td>
                ))}
                <td className="num" style={{ fontWeight: 600 }}>
                  {formatQty(it.totalQty)}
                </td>
                <td className="muted">{it.baseUom}</td>
              </tr>,
              drillItem === it.itemId ? (
                <tr key={`${it.itemId}-drill`}>
                  <td colSpan={channelCodes.length + 3} style={{ background: 'var(--bg-muted)' }}>
                    {drillQuery.isPending && <span className="muted">Loading stores…</span>}
                    {drillQuery.error instanceof Error && (
                      <div className="alert-error">{drillQuery.error.message}</div>
                    )}
                    {lineError && <div className="alert-error">{lineError}</div>}
                    {drillQuery.data && drillQuery.data.lines.length === 0 && (
                      <span className="muted">No store lines for this item.</span>
                    )}
                    {drillQuery.data && drillQuery.data.lines.length > 0 && (
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Channel</th><th>Store</th>
                            <th className="num" style={{ width: 130 }}>Ordered</th><th>UOM</th>
                            <th className="num">In {it.baseUom}</th>
                            <th style={{ width: 230 }} aria-label="Actions" />
                          </tr>
                        </thead>
                        <tbody>
                          {drillQuery.data.lines.map((l) => {
                            const draft = qtyDraft[l.id] ?? l.qty
                            const changed = draft.trim() !== l.qty
                            return (
                              <tr key={l.id}>
                                <td><span className="chip">{l.channelCode}</span></td>
                                <td>
                                  {l.storeCode}
                                  {l.storeName && <span className="muted"> · {l.storeName}</span>}
                                </td>
                                <td className="num">
                                  <input
                                    className="input"
                                    type="number"
                                    min="0"
                                    step="0.001"
                                    style={{ width: 110, textAlign: 'right' }}
                                    value={draft}
                                    onChange={(e) =>
                                      setQtyDraft({ ...qtyDraft, [l.id]: e.target.value })
                                    }
                                    aria-label={`Ordered quantity for ${l.storeCode}`}
                                  />
                                </td>
                                <td className="muted">{l.uom}</td>
                                <td className="num">{formatQty(l.baseQty)}</td>
                                <td>
                                  <button
                                    className="btn-primary"
                                    type="button"
                                    style={{ padding: '3px 10px', fontSize: 12 }}
                                    disabled={!changed || editLine.isPending}
                                    onClick={() => editLine.mutate(l)}
                                  >
                                    Save
                                  </button>{' '}
                                  {/* Two-step, because a deleted order line is
                                      demand that silently stops existing. */}
                                  <button
                                    className="btn-secondary"
                                    type="button"
                                    style={{ padding: '3px 10px', fontSize: 12 }}
                                    disabled={removeLine.isPending}
                                    onClick={() => {
                                      if (confirmDelete === l.id) removeLine.mutate(l)
                                      else {
                                        setLineError(null)
                                        setConfirmDelete(l.id)
                                      }
                                    }}
                                  >
                                    {confirmDelete === l.id ? 'Confirm' : 'Cancel line'}
                                  </button>{' '}
                                  <button
                                    className="btn-secondary"
                                    type="button"
                                    style={{ padding: '3px 10px', fontSize: 12 }}
                                    onClick={() => {
                                      setLineError(null)
                                      setMovingLine(movingLine?.id === l.id ? null : l)
                                    }}
                                  >
                                    {movingLine?.id === l.id ? 'Close' : 'Move'}
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                          {movingLine && drillQuery.data.lines.some((l) => l.id === movingLine.id) ? (
                            <tr>
                              <td colSpan={6}>
                                <MoveLinePanel
                                  line={movingLine}
                                  pending={moveLine.isPending}
                                  onApply={(patch) =>
                                    moveLine.mutate({ line: movingLine, ...patch })
                                  }
                                />
                              </td>
                            </tr>
                          ) : null}
                        </tbody>
                      </table>
                    )}
                  </td>
                </tr>
              ) : null,
            ])}
          </tbody>
        </table>
      </div>

      <h2 className="section-title">Indents — files imported for this date</h2>
      {indentsQuery.error instanceof Error && (
        <div className="alert-error">{indentsQuery.error.message}</div>
      )}
      {deleteError !== null && <div className="alert-error">{deleteError}</div>}
      {allIndents.length > 1 && (
        /* Only once there is more than one order to tell apart. */
        <label className="field" style={{ maxWidth: 320, marginBottom: 8 }}>
          Search orders
          <input
            className="input"
            value={orderSearch}
            onChange={(e) => setOrderSearch(e.target.value)}
            placeholder="Channel, source, status or who imported it"
          />
        </label>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Channel</th>
              <th>Source</th>
              <th>Status</th>
              <th className="num">Matched</th>
              <th className="num">Quarantined</th>
              <th>Created</th>
              <th>File</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {indentsQuery.isPending && (
              <tr>
                <td colSpan={8} className="muted">Loading…</td>
              </tr>
            )}
            {!indentsQuery.isPending && indents.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  {allIndents.length === 0
                    ? 'No indents for this date.'
                    : `No orders match “${orderSearch.trim()}”.`}
                </td>
              </tr>
            )}
            {indents.flatMap((ind) => [
              <tr key={ind.id}>
                <td>
                  <span className="chip">{ind.channelCode}</span>
                </td>
                <td>
                  <button
                    className="btn-secondary"
                    type="button"
                    style={{ padding: '2px 8px', fontSize: 12 }}
                    onClick={() => setOpenSummary((cur) => (cur === ind.id ? null : ind.id))}
                    title="Show the full import summary"
                  >
                    {openSummary === ind.id ? '▾' : '▸'} {ind.source}
                  </button>
                </td>
                <td>
                  <StatusPill status={ind.status} />
                </td>
                <td className="num">{ind.summary.matched}</td>
                <td className="num">
                  {ind.openQuarantine > 0 ? (
                    <Link to={`/orders/quarantine?date=${date}`} className="delta-pos">
                      {ind.summary.quarantined}
                    </Link>
                  ) : (
                    ind.summary.quarantined
                  )}
                </td>
                <td className="muted">
                  {formatDateTime(ind.createdAt)}
                  {ind.createdByName ? ` · ${ind.createdByName}` : ''}
                </td>
                <td>
                  {ind.source === 'manual' ? (
                    <span className="muted">—</span>
                  ) : (
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      onClick={() => {
                        setDownloadError(null)
                        downloadIndentFile(ind.id).catch((e) =>
                          setDownloadError(e instanceof Error ? e.message : 'Download failed'),
                        )
                      }}
                    >
                      Download
                    </button>
                  )}
                </td>
                <td>
                  <button
                    className="btn-secondary"
                    type="button"
                    style={{ padding: '3px 10px', fontSize: 12, color: 'var(--danger, #A32D2D)' }}
                    disabled={deleteIndent.isPending}
                    title="Remove this order, its POs and its lines, and rebuild the buying plan"
                    onClick={() => {
                      // Names the order and the day, because the page shows one
                      // date at a time and two channels' files look alike.
                      const ok = window.confirm(
                        `Delete the ${ind.channelCode} ${ind.source} order for ${date}?\n\n` +
                          'Its POs and order lines go with it and the buying plan is rebuilt. ' +
                          'This cannot be undone.',
                      )
                      if (ok) deleteIndent.mutate(ind.id)
                    }}
                  >
                    Delete
                  </button>
                </td>
              </tr>,
              openSummary === ind.id ? (
                <tr key={`${ind.id}-summary`}>
                  <td colSpan={8} style={{ background: 'var(--bg-muted)' }}>
                    <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                      <span><strong>{ind.summary.rowsRead ?? '—'}</strong> <span className="muted">rows read</span></span>
                      <span><strong>{ind.summary.matched}</strong> <span className="muted">matched</span></span>
                      <span><strong>{ind.summary.quarantined}</strong> <span className="muted">quarantined</span></span>
                      <span><strong>{ind.summary.autoCreated ?? 0}</strong> <span className="muted">auto-created</span></span>
                      <span><strong>{ind.summary.rejected?.length ?? 0}</strong> <span className="muted">rejected</span></span>
                      <span className="muted">
                        by {ind.createdByName || '—'} · {formatDateTime(ind.createdAt)}
                      </span>
                    </div>
                    {ind.summary.rejected && ind.summary.rejected.length > 0 && (
                      <table className="table" style={{ marginTop: 8 }}>
                        <thead><tr><th className="num">Row</th><th>Why it was rejected</th></tr></thead>
                        <tbody>
                          {ind.summary.rejected.map((r, i) => (
                            <tr key={i}>
                              <td className="num">{r.RowNumber}</td>
                              <td>{r.Reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </td>
                </tr>
              ) : null,
            ])}
          </tbody>
        </table>
      </div>
    </>
  )
}

/**
 * Re-point an order line at a different item, or move it to another store.
 *
 * Both are corrections to TODAY'S order and nothing more. Re-pointing does not
 * re-map the channel code — tomorrow's file still lands where the mapping says
 * — and the server says so in its response; this panel repeats it up front so
 * nobody discovers it by watching the same wrong line arrive again.
 *
 * The store list is the line's own channel only. A store belongs to exactly one
 * channel, so moving across channels would put one marketplace's order inside
 * another's indent, which every screen downstream reads by channel.
 */
function MoveLinePanel({
  line,
  pending,
  onApply,
}: {
  line: RequirementStoreLine
  pending: boolean
  onApply: (patch: { itemId?: string; storeId?: string }) => void
}) {
  const [q, setQ] = useState('')
  const [storeId, setStoreId] = useState(line.storeId)

  const itemsQuery = useQuery({
    queryKey: ['items', 'move-search', q],
    enabled: q.trim().length > 1,
    queryFn: () => api<{ items: Item[] }>(`/api/v1/items?q=${encodeURIComponent(q.trim())}`),
  })
  const storesQuery = useQuery({
    queryKey: ['channel-stores', line.channelId],
    queryFn: () => api<{ stores: ChannelStore[] }>(`/api/v1/channels/${line.channelId}/stores`),
  })
  const stores = storesQuery.data?.stores ?? []

  return (
    <div className="panel" style={{ margin: 0 }}>
      <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
        Correcting <strong>{line.itemName}</strong> on {line.storeCode}. Changing the item fixes
        this order only — <code>{line.channelCode}</code> stays mapped where it is, so the next
        file will match it there again.
      </p>
      <div className="form-grid">
        <label className="field">
          Point it at another item
          <input
            className="input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by name or code…"
          />
          {itemsQuery.data && q.trim().length > 1 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              {itemsQuery.data.items.slice(0, 6).map((it) => (
                <button
                  key={it.id}
                  className="btn-secondary"
                  type="button"
                  style={{ padding: '3px 10px', fontSize: 12 }}
                  disabled={pending || it.id === line.itemId}
                  onClick={() => onApply({ itemId: it.id })}
                >
                  {it.nameEn}{' '}
                  <span className="muted" style={{ fontSize: 11 }}>
                    {it.productCode}
                  </span>
                </button>
              ))}
              {itemsQuery.data.items.length === 0 && (
                <span className="muted" style={{ fontSize: 12 }}>
                  Nothing matches &ldquo;{q.trim()}&rdquo;.
                </span>
              )}
            </div>
          )}
        </label>

        <label className="field">
          Move it to another {line.channel} store
          <select
            className="input"
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
          >
            {stores.map((st) => (
              <option key={st.id} value={st.id}>
                {st.storeCode} {st.name ? `· ${st.name}` : ''}
              </option>
            ))}
          </select>
          <button
            className="btn-primary"
            type="button"
            style={{ marginTop: 6 }}
            disabled={pending || storeId === line.storeId}
            onClick={() => onApply({ storeId })}
          >
            {pending ? 'Moving…' : 'Move to this store'}
          </button>
        </label>
      </div>
    </div>
  )
}
