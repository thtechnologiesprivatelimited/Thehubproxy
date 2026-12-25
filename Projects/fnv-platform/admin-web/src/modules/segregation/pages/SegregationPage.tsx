import { Fragment, useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '../../../lib/api'
import type { SegregationLine, SegregationStore } from '../../../lib/apiTypes'
import { formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'

function LabelPill({ status }: { status?: 'printed' | 'queued' | 'none' }) {
  if (status === 'printed') return <span className="pill pill-green">Printed</span>
  if (status === 'queued') return <span className="pill pill-amber">Queued</span>
  return <span className="pill">No label</span>
}

function DeltaCell({ delta }: { delta: string }) {
  const d = Number(delta)
  if (!Number.isFinite(d) || d === 0) {
    return <td className="num muted">0</td>
  }
  // Short of the PO = red; over the PO = amber.
  const style = d < 0
    ? { color: '#a13232', fontWeight: 600 }
    : { color: 'var(--warn-text)', fontWeight: 600 }
  return (
    <td className="num" style={style}>
      {d > 0 ? `+${formatQty(delta)}` : formatQty(delta)}
    </td>
  )
}

export default function SegregationPage() {
  const queryClient = useQueryClient()

  const { dayParam: date } = useDateFilter()
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const [override, setOverride] = useState<{ storeId: string; message: string } | null>(null)
  const [reason, setReason] = useState('')
  const [splitting, setSplitting] = useState<{ lineId: string; fromStoreId: string } | null>(null)
  const [splitTo, setSplitTo] = useState('')
  const [splitQty, setSplitQty] = useState('')
  // Drill-down: pick a channel, then a store, then check off its items.
  const [channel, setChannel] = useState('')
  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null)

  // Changing the global date drops any open edit / override / drill-in state.
  useEffect(() => {
    setEditing(null)
    setOverride(null)
    setSelectedStoreId(null)
  }, [date])

  const segQuery = useQuery({
    queryKey: ['segregation', date],
    queryFn: () => api<{ stores: SegregationStore[] }>(`/api/v1/segregation?date=${date}`),
  })
  const stores = useMemo(() => segQuery.data?.stores ?? [], [segQuery.data])

  const channels = useMemo(
    () => [...new Set(stores.map((s) => s.channel).filter(Boolean))].sort(),
    [stores],
  )
  const visibleStores = useMemo(
    () => (channel ? stores.filter((s) => s.channel === channel) : stores),
    [stores, channel],
  )
  const selected = stores.find((s) => s.storeId === selectedStoreId) ?? null

  // A channel filter that no longer matches any store (date changed) resets.
  useEffect(() => {
    if (channel && !channels.includes(channel)) setChannel('')
  }, [channel, channels])

  const confirm = useMutation({
    mutationFn: ({ lineId, confirmedQty }: { lineId: string; confirmedQty: string | null }) =>
      api<SegregationLine>(`/api/v1/segregation/lines/${lineId}`, {
        method: 'PATCH',
        // Empty body = confirm at the packed quantity.
        body: confirmedQty === null ? {} : { confirmedQty },
      }),
    onSuccess: () => {
      setEditing(null)
      void queryClient.invalidateQueries({ queryKey: ['segregation', date] })
    },
  })

  const complete = useMutation({
    mutationFn: ({ storeId, overrideReason }: { storeId: string; overrideReason?: string }) =>
      api<{ complete: boolean }>(`/api/v1/segregation/stores/${storeId}/complete`, {
        body: overrideReason ? { date, overrideReason } : { date },
      }),
    onSuccess: () => {
      setOverride(null)
      setReason('')
      void queryClient.invalidateQueries({ queryKey: ['segregation', date] })
    },
    onError: (err, vars) => {
      // Pending lines + no reason → open the override panel for this store.
      if (err instanceof ApiError && err.status === 409 && !vars.overrideReason) {
        setOverride({ storeId: vars.storeId, message: err.message })
        setReason('')
      }
    },
  })

  const split = useMutation({
    mutationFn: ({ lineId, toStoreId, qty }: { lineId: string; toStoreId: string; qty: string }) =>
      api<{ ok: boolean }>(`/api/v1/segregation/lines/${lineId}/split`, {
        method: 'POST',
        body: { toStoreId, qty },
      }),
    onSuccess: () => {
      setSplitting(null)
      setSplitTo('')
      setSplitQty('')
      void queryClient.invalidateQueries({ queryKey: ['segregation', date] })
    },
  })

  function saveConfirm(line: SegregationLine, raw: string) {
    const value = raw.trim()
    confirm.mutate({ lineId: line.id, confirmedQty: value === '' ? null : value })
  }

  if (segQuery.error instanceof Error) {
    return <div className="alert-error">{segQuery.error.message}</div>
  }
  if (!segQuery.isPending && stores.length === 0) {
    return (
      <div className="placeholder">
        <h2>Nothing to segregate</h2>
        <p>No packed lines for this date yet — the store piles appear once packing starts.</p>
      </div>
    )
  }

  // ── Store detail: check off items and adjust quantities ──────────────────
  if (selected) {
    const pending = selected.lines.filter((l) => l.status !== 'confirmed').length
    return (
      <>
        <div className="toolbar" style={{ marginBottom: 12 }}>
          <button
            className="btn-secondary"
            type="button"
            style={{ padding: '4px 12px' }}
            onClick={() => setSelectedStoreId(null)}
          >
            ← Stores
          </button>
          <span className="panel-title" style={{ margin: 0 }}>{selected.storeCode}</span>
          {selected.channel && <span className="chip">{selected.channel}</span>}
          {selected.complete ? (
            <span className={selected.overrideReason ? 'pill pill-amber' : 'pill pill-green'}>
              {selected.overrideReason ? 'Complete (override)' : 'Complete'}
            </span>
          ) : pending > 0 ? (
            <span className="pill pill-amber">{pending} to check</span>
          ) : (
            <span className="pill pill-brand">All checked</span>
          )}
          <span className="toolbar-spacer" />
          {!selected.complete && (
            <button
              className="btn-primary"
              type="button"
              disabled={complete.isPending}
              onClick={() => {
                setOverride(null)
                complete.mutate({ storeId: selected.storeId })
              }}
            >
              Mark complete
            </button>
          )}
        </div>

        <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
          Tick each item as you double-check the pile. Click the confirmed quantity to adjust it —
          the figure flows straight into the dispatch report.
        </p>

        {confirm.error instanceof Error && <div className="alert-error">{confirm.error.message}</div>}
        {complete.error instanceof Error && override?.storeId !== selected.storeId && (
          <div className="alert-error">{complete.error.message}</div>
        )}

        {override?.storeId === selected.storeId && (
          <div style={{ marginBottom: 10 }}>
            <div className="alert-warn">{override.message}</div>
            <label className="field">
              Override reason
              <input
                className="input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. store confirmed the shortage on call"
                autoFocus
              />
            </label>
            <div className="form-actions">
              <button
                className="btn-primary"
                type="button"
                disabled={reason.trim() === '' || complete.isPending}
                onClick={() => complete.mutate({ storeId: selected.storeId, overrideReason: reason.trim() })}
              >
                {complete.isPending ? 'Completing…' : 'Complete with override'}
              </button>
              <button className="btn-secondary" type="button" onClick={() => setOverride(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 34 }} aria-label="Checked" />
                <th>Item</th>
                <th className="num">Packed</th>
                <th className="num">Packs</th>
                <th>Label</th>
                <th className="num">Confirmed</th>
                <th className="num">PO</th>
                <th className="num">Delta</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {selected.lines.map((line) => {
                const checked = line.status === 'confirmed'
                return (
                  <Fragment key={line.id}>
                    <tr style={checked ? { background: 'var(--ok-bg, #f2fbf4)' } : undefined}>
                      <td style={{ textAlign: 'center' }}>
                        {/* Checking a line confirms it at the current quantity. */}
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={checked || confirm.isPending}
                          title={checked ? 'Checked' : 'Double-checked — confirm this pile'}
                          onChange={() => confirm.mutate({ lineId: line.id, confirmedQty: null })}
                          aria-label={`Double-checked ${line.nameEn}`}
                          style={{ width: 17, height: 17, cursor: checked ? 'default' : 'pointer' }}
                        />
                      </td>
                      <td>{line.nameEn}</td>
                      <td className="num">{formatQty(line.packedQty)}</td>
                      <td className="num muted">{line.packCount ?? '—'}</td>
                      <td><LabelPill status={line.labelStatus} /></td>
                      <td className="num">
                        {editing?.id === line.id ? (
                          <input
                            className="input"
                            type="number"
                            min="0"
                            step="0.1"
                            autoFocus
                            value={editing.value}
                            disabled={confirm.isPending}
                            onChange={(e) => setEditing({ id: line.id, value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveConfirm(line, editing.value)
                              if (e.key === 'Escape') setEditing(null)
                            }}
                            onBlur={() => setEditing(null)}
                            style={{ width: 84, padding: '3px 8px', textAlign: 'right' }}
                            aria-label={`Confirmed quantity for ${line.nameEn}`}
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => setEditing({ id: line.id, value: line.confirmedQty ?? '' })}
                            title="Click to adjust — empty confirms at packed"
                            style={{
                              background: 'none', border: 'none', cursor: 'pointer', padding: 0,
                              font: 'inherit', textDecoration: 'underline dotted', textUnderlineOffset: 3,
                            }}
                          >
                            {line.confirmedQty !== null ? formatQty(line.confirmedQty) : '—'}
                          </button>
                        )}
                      </td>
                      <td className="num">{formatQty(line.poQty)}</td>
                      <DeltaCell delta={line.delta} />
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button
                          className="btn-secondary"
                          type="button"
                          style={{ padding: '3px 8px', fontSize: 12 }}
                          disabled={stores.length < 2}
                          title={stores.length < 2 ? 'Need another store to split to' : 'Move quantity to another store'}
                          onClick={() => {
                            setSplitting({ lineId: line.id, fromStoreId: selected.storeId })
                            setSplitTo('')
                            setSplitQty('')
                          }}
                        >
                          Split
                        </button>
                      </td>
                    </tr>
                    {splitting?.lineId === line.id && (
                      <tr>
                        <td colSpan={9} style={{ background: 'var(--bg-muted)' }}>
                          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                            <label className="field">
                              Move to
                              <select
                                className="input"
                                value={splitTo}
                                onChange={(e) => setSplitTo(e.target.value)}
                                style={{ width: 170 }}
                              >
                                <option value="">Select store…</option>
                                {stores
                                  .filter((s) => s.storeId !== selected.storeId)
                                  .map((s) => (
                                    <option key={s.storeId} value={s.storeId}>{s.storeCode}</option>
                                  ))}
                              </select>
                            </label>
                            <label className="field">
                              Qty
                              <input
                                className="input"
                                type="number"
                                min="0"
                                step="0.1"
                                value={splitQty}
                                onChange={(e) => setSplitQty(e.target.value)}
                                style={{ width: 90, textAlign: 'right' }}
                              />
                            </label>
                            <button
                              className="btn-primary"
                              type="button"
                              disabled={splitTo === '' || !(Number(splitQty) > 0) || split.isPending}
                              onClick={() => split.mutate({ lineId: line.id, toStoreId: splitTo, qty: splitQty })}
                            >
                              {split.isPending ? 'Splitting…' : 'Split'}
                            </button>
                            <button className="btn-secondary" type="button" onClick={() => setSplitting(null)}>
                              Cancel
                            </button>
                          </div>
                          {split.error instanceof Error && (
                            <div className="alert-error" style={{ marginTop: 8 }}>{split.error.message}</div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </>
    )
  }

  // ── Store list, filtered by channel ──────────────────────────────────────
  return (
    <>
      <div className="toolbar" style={{ marginBottom: 12 }}>
        <span className="helper-text" style={{ marginRight: 4 }}>Channel</span>
        <select
          className="input"
          style={{ maxWidth: 200 }}
          value={channel}
          onChange={(e) => setChannel(e.target.value)}
          aria-label="Filter by channel"
        >
          <option value="">All channels</option>
          {channels.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <span className="toolbar-spacer" />
        <span className="muted" style={{ fontSize: 12 }}>
          Pick a store to double-check its items.
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12 }}>
        {visibleStores.map((store) => {
          const pending = store.lines.filter((l) => l.status !== 'confirmed').length
          const total = store.lines.length
          return (
            <button
              key={store.storeId}
              type="button"
              className="panel"
              onClick={() => setSelectedStoreId(store.storeId)}
              style={{ margin: 0, textAlign: 'left', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="panel-title" style={{ margin: 0 }}>{store.storeCode}</span>
                {store.channel && <span className="chip">{store.channel}</span>}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {store.complete ? (
                  <span className={store.overrideReason ? 'pill pill-amber' : 'pill pill-green'}>
                    {store.overrideReason ? 'Complete (override)' : 'Complete'}
                  </span>
                ) : pending > 0 ? (
                  <span className="pill pill-amber">{pending} to check</span>
                ) : (
                  <span className="pill pill-brand">Ready</span>
                )}
                <span className="muted" style={{ fontSize: 12 }}>{total} item{total === 1 ? '' : 's'}</span>
              </div>
            </button>
          )
        })}
      </div>
    </>
  )
}
