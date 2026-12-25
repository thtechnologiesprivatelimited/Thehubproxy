import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { api } from '../../../lib/api'
import { useAuth } from '../../../lib/auth'
import type { DispatchSummary, Driver, SegregationStore } from '../../../lib/apiTypes'
import { useDateFilter } from '../../../lib/dateFilter'
import { formatQty } from '../../../lib/format'
import { DispatchNav } from '../components/DispatchNav'

function TripStatusPill({ status }: { status: string }) {
  if (status === 'confirmed') return <span className="pill pill-green">Confirmed</span>
  if (status === 'draft') return <span className="pill pill-brand">Draft</span>
  return <span className="pill pill-brand">{status}</span>
}

/** Crates/boxes counter for a store row on the trip being built. */
function Stepper({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const n = Number(value) || 0
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <button
        className="btn-secondary"
        type="button"
        style={{ padding: '2px 9px', fontSize: 13 }}
        disabled={disabled || n <= 0}
        onClick={() => onChange(String(Math.max(n - 1, 0)))}
        aria-label={`Decrease ${label}`}
      >
        −
      </button>
      <input
        className="input"
        type="number"
        min="0"
        step="1"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: 58, padding: '3px 6px', textAlign: 'right' }}
        aria-label={label}
      />
      <button
        className="btn-secondary"
        type="button"
        style={{ padding: '2px 9px', fontSize: 13 }}
        disabled={disabled}
        onClick={() => onChange(String(n + 1))}
        aria-label={`Increase ${label}`}
      >
        +
      </button>
    </span>
  )
}

interface StorePick {
  crates: string
  boxes: string
}

export default function DispatchPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { dayParam: date } = useDateFilter()
  const [showForm, setShowForm] = useState(false)
  const [driverUserId, setDriverUserId] = useState('')
  const [vehicleNumber, setVehicleNumber] = useState('')
  const [gate, setGate] = useState('')
  const [picks, setPicks] = useState<Record<string, StorePick>>({})
  const [createNote, setCreateNote] = useState<string | null>(null)

  // Switching the global date clears any in-progress trip selection / note from
  // the previous day (previously handled by the per-page date input's onChange).
  useEffect(() => {
    setPicks({})
    setCreateNote(null)
  }, [date])

  const dispatchesQuery = useQuery({
    queryKey: ['dispatches', date],
    queryFn: () => api<{ dispatches: DispatchSummary[] }>(`/api/v1/dispatches?date=${date}`),
  })
  const dispatches = dispatchesQuery.data?.dispatches ?? []

  const driversQuery = useQuery({
    queryKey: ['drivers'],
    queryFn: () => api<{ drivers: Driver[] }>('/api/v1/drivers'),
    enabled: showForm,
  })
  const drivers = driversQuery.data?.drivers ?? []

  const segQuery = useQuery({
    queryKey: ['segregation', date],
    queryFn: () => api<{ stores: SegregationStore[] }>(`/api/v1/segregation?date=${date}`),
    enabled: showForm,
  })
  const segStores = segQuery.data?.stores ?? []

  const createTrip = useMutation({
    mutationFn: (body: {
      fulfilmentDate: string
      driverUserId: string
      vehicleNumber: string
      gate: string
      stores: { storeId: string; crates: number; boxes: number }[]
    }) => api<{ id: string; lines: number }>('/api/v1/dispatches', { body }),
    onSuccess: (res) => {
      setCreateNote(
        `Trip ${res.id} created with ${res.lines} line${res.lines === 1 ? '' : 's'} — confirm it at the gate once loaded.`,
      )
      setDriverUserId('')
      setVehicleNumber('')
      setGate('')
      setPicks({})
      setShowForm(false)
      void queryClient.invalidateQueries({ queryKey: ['dispatches'] })
    },
  })

  // FR-DSP-09 / TC-DSP-08: a confirmed trip has posted stock movements, so it
  // cannot be edited — only reversed by an audit-logged Admin correction. The
  // endpoint existed and was correct with zero callers, which left step 2 of
  // the case unperformable from any screen. DSP: Full, so Admin only; a
  // Supervisor never sees the control and is refused server-side anyway.
  const { user } = useAuth()
  const isAdmin = user?.permissions.DSP === 'full'
  const [correctError, setCorrectError] = useState<string | null>(null)

  const correctTrip = useMutation({
    mutationFn: (vars: { id: string; reason: string }) =>
      api<{ ok: boolean; reversedAccounts: number }>(
        `/api/v1/dispatches/${vars.id}/admin-correct`,
        { body: { reason: vars.reason } },
      ),
    onSuccess: (res, vars) => {
      setCorrectError(null)
      setCreateNote(
        `Trip ${vars.id} corrected — ${res.reversedAccounts} ledger account(s) reversed. ` +
          'Its stores are free to dispatch again.',
      )
      void queryClient.invalidateQueries({ queryKey: ['dispatches'] })
      void queryClient.invalidateQueries({ queryKey: ['segregation'] })
    },
    onError: (e) => setCorrectError(e instanceof Error ? e.message : 'Correction failed'),
  })

  const confirmTrip = useMutation({
    mutationFn: (id: string) => api<{ ok: boolean }>(`/api/v1/dispatches/${id}/confirm`, { body: {} }),
    onSuccess: (_res, id) => {
      setCreateNote(`Trip ${id} confirmed — it is on the road.`)
      void queryClient.invalidateQueries({ queryKey: ['dispatches'] })
    },
  })

  function togglePick(storeId: string) {
    setPicks((prev) => {
      const next = { ...prev }
      if (next[storeId]) delete next[storeId]
      else next[storeId] = { crates: '0', boxes: '0' }
      return next
    })
  }

  function setPick(storeId: string, patch: Partial<StorePick>) {
    setPicks((prev) => {
      const current = prev[storeId]
      if (!current) return prev
      return { ...prev, [storeId]: { ...current, ...patch } }
    })
  }

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    createTrip.mutate({
      fulfilmentDate: date,
      driverUserId,
      vehicleNumber: vehicleNumber.trim(),
      gate: gate.trim(),
      stores: Object.entries(picks).map(([storeId, pick]) => ({
        storeId,
        crates: Number(pick.crates) || 0,
        boxes: Number(pick.boxes) || 0,
      })),
    })
  }

  const pickedCount = Object.keys(picks).length
  const canCreate =
    driverUserId !== '' && vehicleNumber.trim() !== '' && pickedCount > 0 && !createTrip.isPending

  return (
    <>
      <DispatchNav />

      <div className="toolbar">
        <span className="toolbar-spacer" />
        <button
          className="btn-primary"
          type="button"
          onClick={() => {
            createTrip.reset()
            setCreateNote(null)
            setShowForm((v) => !v)
          }}
        >
          {showForm ? 'Close' : 'New trip'}
        </button>
      </div>

      {createNote && (
        <p style={{ margin: '0 0 12px' }}>
          <span className="pill pill-green">Done</span>{' '}
          <span className="muted">{createNote}</span>
        </p>
      )}

      {showForm && (
        <form className="panel" onSubmit={onCreate}>
          <p className="panel-title">New trip — {date}</p>

          {createTrip.error instanceof Error && (
            <div className="alert-error">{createTrip.error.message}</div>
          )}

          <div className="form-grid">
            <label className="field">
              Driver
              <select
                className="input"
                value={driverUserId}
                onChange={(e) => setDriverUserId(e.target.value)}
                required
              >
                <option value="">Select driver</option>
                {drivers.map((d) => (
                  <option key={d.userId} value={d.userId}>
                    {d.name}
                    {d.expiringSoon ? ' — licence expiring' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Vehicle number
              <input
                className="input"
                value={vehicleNumber}
                onChange={(e) => setVehicleNumber(e.target.value)}
                placeholder="KA01 AB 1234"
                required
              />
            </label>
            <label className="field">
              Gate
              <input
                className="input"
                value={gate}
                onChange={(e) => setGate(e.target.value)}
                placeholder="Gate 1"
                required
              />
            </label>
          </div>

          <p className="section-title" style={{ margin: '14px 0 4px' }}>Stores on this trip</p>
          <p className="helper-text" style={{ margin: '0 0 8px' }}>
            Only segregation-complete stores can be dispatched — picking a pending store is
            rejected at create.
          </p>

          {segQuery.isPending && <p className="muted" style={{ margin: 0 }}>Loading stores…</p>}
          {segQuery.error instanceof Error && (
            <div className="alert-error">{segQuery.error.message}</div>
          )}
          {!segQuery.isPending && segStores.length === 0 && (
            <p className="muted" style={{ margin: 0 }}>
              No segregated stores for this date yet — the trip can be built once segregation
              starts.
            </p>
          )}

          {segStores.length > 0 && (
            <div className="table-wrap" style={{ background: 'var(--bg)' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: 36 }} aria-label="Pick" />
                    <th>Store</th>
                    <th>Segregation</th>
                    <th className="num">Lines</th>
                    <th>Crates</th>
                    <th>Boxes</th>
                  </tr>
                </thead>
                <tbody>
                  {segStores.map((store) => {
                    const pick = picks[store.storeId]
                    return (
                      <tr key={store.storeId}>
                        <td>
                          <input
                            type="checkbox"
                            checked={pick !== undefined}
                            onChange={() => togglePick(store.storeId)}
                            aria-label={`Include ${store.storeCode} on the trip`}
                          />
                        </td>
                        <td>{store.storeCode}</td>
                        <td>
                          {store.complete ? (
                            <span className="pill pill-green">Complete</span>
                          ) : (
                            <span className="pill pill-amber">Pending</span>
                          )}
                        </td>
                        <td className="num">{store.lines.length}</td>
                        <td>
                          <Stepper
                            label={`Crates for ${store.storeCode}`}
                            value={pick?.crates ?? '0'}
                            disabled={pick === undefined}
                            onChange={(v) => setPick(store.storeId, { crates: v })}
                          />
                        </td>
                        <td>
                          <Stepper
                            label={`Boxes for ${store.storeCode}`}
                            value={pick?.boxes ?? '0'}
                            disabled={pick === undefined}
                            onChange={(v) => setPick(store.storeId, { boxes: v })}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={!canCreate}>
              {createTrip.isPending
                ? 'Creating…'
                : `Create trip${pickedCount > 0 ? ` (${pickedCount} store${pickedCount === 1 ? '' : 's'})` : ''}`}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {dispatchesQuery.error instanceof Error && (
        <div className="alert-error">{dispatchesQuery.error.message}</div>
      )}
      {correctError && <div className="alert-error">{correctError}</div>}
      {confirmTrip.error instanceof Error && (
        <div className="alert-error">{confirmTrip.error.message}</div>
      )}

      <h2 className="section-title">Trips — {date}</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Driver</th>
              <th>Vehicle</th>
              <th>Stores</th>
              <th className="num">Crates</th>
              <th className="num">Boxes</th>
              <th className="num">Qty</th>
              <th>Status</th>
              <th style={{ width: 100 }} aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {dispatchesQuery.isPending && (
              <tr>
                <td colSpan={8} className="muted">Loading…</td>
              </tr>
            )}
            {!dispatchesQuery.isPending && dispatches.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  No trips for this date yet — create one once stores are segregation-complete.
                </td>
              </tr>
            )}
            {dispatches.map((d) => (
              <tr key={d.id} className="row-link" onClick={() => navigate(`/dispatch/${d.id}`)}>
                <td>{d.driverName}{d.driverPhone ? <span className="muted"> · {d.driverPhone}</span> : null}</td>
                <td className="muted">{d.vehicleNumber}</td>
                <td className="muted">{d.stores?.length ? d.stores.join(', ') : '—'}</td>
                <td className="num">{d.crates ?? 0}</td>
                <td className="num">{d.boxes ?? 0}</td>
                <td className="num">{d.totalQty ? formatQty(d.totalQty) : '—'}</td>
                <td>
                  <TripStatusPill status={d.status} />
                </td>
                <td>
                  {d.status === 'draft' && (
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      disabled={confirmTrip.isPending}
                      onClick={(e) => {
                        e.stopPropagation()
                        confirmTrip.mutate(d.id)
                      }}
                    >
                      Confirm
                    </button>
                  )}
                  {d.status === 'confirmed' && isAdmin && (
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      disabled={correctTrip.isPending}
                      title="Reverse this confirmed trip's stock and crate movements. Audit-logged; the stores can then be dispatched again."
                      onClick={(e) => {
                        e.stopPropagation()
                        const reason = window.prompt(
                          'Reason for correcting this confirmed trip? Its ledger movements will be reversed.',
                        )
                        if (reason && reason.trim()) {
                          correctTrip.mutate({ id: d.id, reason: reason.trim() })
                        }
                      }}
                    >
                      Correct
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
