import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import { useAuth } from '../../../lib/auth'
import type {
  Regrade,
  StockAdjustment,
  StockAdjustmentResult,
  StockAdjustmentsResponse,
  StockCurrent,
  StockGrade,
  StockLot,
  StockLotsResponse,
  StockRow,
  StockVsIndentResponse,
} from '../../../lib/apiTypes'
import { formatDate, formatDateTime, formatINR, formatQty } from '../../../lib/format'

const GRADES: StockGrade[] = ['A', 'B', 'U']

function TypePill({ source }: { source: StockAdjustment['source'] }) {
  return source === 'count' ? (
    <span className="pill pill-blue">Count</span>
  ) : (
    <span className="pill pill-amber">Adjustment</span>
  )
}

/** Signed delta with a sign and colour so a shrinkage reads at a glance. */
function Delta({ value }: { value: string }) {
  const n = Number(value)
  const color = n < 0 ? '#a13232' : n > 0 ? 'var(--ok-text)' : 'var(--text-muted)'
  const sign = n > 0 ? '+' : ''
  return <span style={{ color, fontWeight: 600 }}>{sign}{formatQty(value)}</span>
}

export default function StockPage() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  // STK manual adjustment is Admin only (route needs Full); the Supervisor's
  // STK=Write is blocked server-side, so hide the control for non-Admins.
  const isAdmin = user?.permissions.STK === 'full'

  const stockQuery = useQuery({
    queryKey: ['stock-current'],
    queryFn: () => api<StockCurrent>('/api/v1/stock/current'),
  })
  const stock = stockQuery.data?.stock ?? []

  const historyQuery = useQuery({
    queryKey: ['stock-adjustments'],
    queryFn: () => api<StockAdjustmentsResponse>('/api/v1/stock/adjustments'),
  })
  const history = historyQuery.data?.adjustments ?? []

  const [itemId, setItemId] = useState('')
  const [grade, setGrade] = useState<StockGrade>('A')
  const [delta, setDelta] = useState('')
  const [reason, setReason] = useState('')
  const [done, setDone] = useState<string | null>(null)

  const adjust = useMutation({
    mutationFn: () =>
      api<StockAdjustmentResult>('/api/v1/stock/adjustments', {
        method: 'POST',
        body: { itemId, grade, delta, reason: reason.trim() },
      }),
    onSuccess: (res) => {
      const name = stock.find((s) => s.itemId === itemId)?.nameEn ?? 'item'
      setDone(`${name} · grade ${res.grade}: ${res.systemQty} → ${res.newQty}`)
      setDelta('')
      setReason('')
      void queryClient.invalidateQueries({ queryKey: ['stock-current'] })
      void queryClient.invalidateQueries({ queryKey: ['stock-adjustments'] })
    },
  })

  const canSubmit = itemId !== '' && delta.trim() !== '' && Number(delta) !== 0 && reason.trim() !== ''

  // Re-grading: produce that CHANGED after it was graded — Grade A that sits
  // two days and becomes Grade B. Distinct from an adjustment, which corrects a
  // count that was always wrong, and distinct from a grading correction, which
  // re-splits the same batch on the same day. Conflating them would leave the
  // reports unable to tell a typo from produce going over.
  //
  // Supervisor-level (GRD Write), not Admin: the person who sees the produce
  // soften is the one on the floor.
  const mayRegrade = user?.permissions.GRD === 'write' || user?.permissions.GRD === 'full'
  const [rgItem, setRgItem] = useState('')
  const [rgFrom, setRgFrom] = useState('A')
  const [rgTo, setRgTo] = useState('B')
  const [rgQty, setRgQty] = useState('')
  const [rgReason, setRgReason] = useState('')
  const [rgDone, setRgDone] = useState<string | null>(null)
  const [rgError, setRgError] = useState<string | null>(null)

  const regrades = useQuery({
    queryKey: ['stock-regrades'],
    queryFn: () => api<{ regrades: Regrade[] }>('/api/v1/stock/regrades'),
  })

  const regrade = useMutation({
    mutationFn: () =>
      api<{ qty: string; fromGrade: string; toGrade: string }>('/api/v1/stock/regrade', {
        body: { itemId: rgItem, fromGrade: rgFrom, toGrade: rgTo, qty: rgQty.trim(), reason: rgReason.trim() },
      }),
    onError: (e) => setRgError(e instanceof Error ? e.message : 'The re-grade could not be saved'),
    onSuccess: (res) => {
      const name = stock.find((s) => s.itemId === rgItem)?.nameEn ?? 'item'
      setRgError(null)
      setRgDone(`${name}: ${res.qty} moved from grade ${res.fromGrade} to ${res.toGrade === 'reject' ? 'waste' : res.toGrade}.`)
      setRgQty('')
      setRgReason('')
      void queryClient.invalidateQueries()
    },
  })

  const canRegrade =
    rgItem !== '' && rgFrom !== rgTo && rgQty.trim() !== '' && Number(rgQty) > 0 && rgReason.trim() !== ''

  return (
    <>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              {/* The table stacks items with different bases — 30 avocados sit
                  directly above 50 kg of tomato. Without this column the two
                  numbers look comparable and are not. */}
              <th>Unit</th>
              <th className="num">Grade A</th>
              <th className="num">Grade B</th>
              <th className="num">Ungraded</th>
              <th className="num">Packed</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {stockQuery.isPending && (
              <tr><td colSpan={7} className="muted">Loading…</td></tr>
            )}
            {!stockQuery.isPending && stock.length === 0 && (
              <tr><td colSpan={7} className="muted">No stock on hand.</td></tr>
            )}
            {stock.map((row) => (
              <tr key={row.itemId}>
                <td>{row.nameEn}</td>
                <td className="muted">{row.baseUom}</td>
                <td className="num">{row.byGrade.A ? formatQty(row.byGrade.A) : '—'}</td>
                <td className="num">{row.byGrade.B ? formatQty(row.byGrade.B) : '—'}</td>
                <td className="num">{row.byGrade.U ? formatQty(row.byGrade.U) : '—'}</td>
                <td className="num muted">{row.byGrade.P ? formatQty(row.byGrade.P) : '—'}</td>
                <td className="num" style={{ fontWeight: 700 }}>{formatQty(row.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="helper-text" style={{ marginTop: 8 }}>
        On-hand stock is the ledger sum per item and grade. Packed stock is reserved against work
        orders. Correct a physical mismatch with a manual adjustment; field staff verify stock with
        the mobile count.
      </p>

      <VsIndentSection />

      {isAdmin && (
        <section style={{ marginTop: 24 }}>
          <h2 style={{ marginBottom: 4 }}>Manual adjustment</h2>
          <p className="helper-text" style={{ marginTop: 0 }}>
            Admin only. Posts a compensating ledger entry for the item and grade; the reason is
            recorded and audited.
          </p>
          <div className="toolbar">
            <label className="field">
              Item
              <select
                className="input"
                value={itemId}
                onChange={(e) => setItemId(e.target.value)}
                style={{ width: 200 }}
              >
                <option value="">Select…</option>
                {stock.map((s) => (
                  <option key={s.itemId} value={s.itemId}>{s.nameEn}</option>
                ))}
              </select>
            </label>
            <label className="field">
              Grade
              <select
                className="input"
                value={grade}
                onChange={(e) => setGrade(e.target.value as StockGrade)}
                style={{ width: 110 }}
              >
                {GRADES.map((g) => (
                  <option key={g} value={g}>{g === 'U' ? 'Ungraded' : `Grade ${g}`}</option>
                ))}
              </select>
            </label>
            <label className="field">
              Change (± {stock.find((s) => s.itemId === itemId)?.baseUom ?? 'unit'})
              <input
                className="input"
                type="number"
                step="0.1"
                placeholder="e.g. -5 or 12"
                value={delta}
                onChange={(e) => setDelta(e.target.value)}
                style={{ width: 130, textAlign: 'right' }}
              />
            </label>
            <label className="field" style={{ flex: 1, minWidth: 220 }}>
              Reason
              <input
                className="input"
                type="text"
                placeholder="Why is this adjustment needed?"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <button
              className="btn-primary"
              type="button"
              disabled={!canSubmit || adjust.isPending}
              onClick={() => { setDone(null); adjust.mutate() }}
            >
              {adjust.isPending ? 'Posting…' : 'Post adjustment'}
            </button>
          </div>
          {adjust.error instanceof Error && <div className="alert-error">{adjust.error.message}</div>}
          {done && (
            <div className="alert-success" role="status">Adjustment posted — {done}</div>
          )}
        </section>
      )}

      <section style={{ marginTop: 24 }}>
        {mayRegrade && (
          /* Re-grading, not adjusting. An adjustment corrects a count that was
             always wrong; this records produce that CHANGED — and the reports
             need to be able to tell those apart. */
          <div className="panel" style={{ marginBottom: 18 }}>
            <h2 style={{ marginBottom: 4 }}>Produce changed grade</h2>
            <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
              For stock that has deteriorated since it was graded — Grade A that has softened
              to B, or gone over entirely. It moves the quantity between grades and keeps who,
              when and why. Stock already packed for an order is not touched.
            </p>
            {rgError && <div className="alert-error">{rgError}</div>}
            {rgDone && <div className="alert-success">{rgDone}</div>}
            <div className="form-grid">
              <label className="field">
                Item
                <select className="input" value={rgItem} onChange={(e) => setRgItem(e.target.value)}>
                  <option value="">Pick an item…</option>
                  {stock.map((s) => (
                    <option key={s.itemId} value={s.itemId}>
                      {s.nameEn}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                From
                <select className="input" value={rgFrom} onChange={(e) => setRgFrom(e.target.value)}>
                  <option value="A">Grade A</option>
                  <option value="B">Grade B</option>
                  <option value="U">Ungraded</option>
                </select>
              </label>
              <label className="field">
                To
                <select className="input" value={rgTo} onChange={(e) => setRgTo(e.target.value)}>
                  <option value="B">Grade B</option>
                  <option value="A">Grade A</option>
                  <option value="U">Ungraded</option>
                  <option value="reject">Waste</option>
                </select>
              </label>
              <label className="field">
                Quantity ({stock.find((s) => s.itemId === rgItem)?.baseUom ?? 'unit'})
                <input
                  className="input"
                  type="number"
                  min="0"
                  step="0.001"
                  value={rgQty}
                  onChange={(e) => setRgQty(e.target.value)}
                />
              </label>
              <label className="field">
                Why
                <input
                  className="input"
                  value={rgReason}
                  onChange={(e) => setRgReason(e.target.value)}
                  placeholder="two days in the bay, softening"
                />
              </label>
            </div>
            <button
              className="btn-primary"
              type="button"
              disabled={!canRegrade || regrade.isPending}
              onClick={() => regrade.mutate()}
            >
              {regrade.isPending ? 'Saving…' : 'Record the change'}
            </button>

            {(regrades.data?.regrades.length ?? 0) > 0 && (
              <div className="table-wrap" style={{ marginTop: 14 }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Item</th>
                      <th>Change</th>
                      <th className="num">Qty</th>
                      <th>Why</th>
                      <th>By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(regrades.data?.regrades ?? []).map((r) => (
                      <tr key={r.id}>
                        <td className="muted">{formatDateTime(r.at)}</td>
                        <td>{r.nameEn}</td>
                        <td>
                          <span className="chip">{r.fromGrade}</span> →{' '}
                          <span className="chip">{r.toGrade === 'reject' ? 'waste' : r.toGrade}</span>
                        </td>
                        <td className="num">{formatQty(r.qty)}</td>
                        <td className="muted">{r.reason}</td>
                        <td className="muted">{r.by || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <h2 style={{ marginBottom: 4 }}>Adjustments &amp; counts</h2>
        <p className="helper-text" style={{ marginTop: 0 }}>
          Recent manual adjustments and physical counts (last 30 days).
        </p>
        {historyQuery.error instanceof Error && (
          <div className="alert-error">{historyQuery.error.message}</div>
        )}
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Item</th>
                <th>Grade</th>
                <th>Type</th>
                <th className="num">System</th>
                <th className="num">Counted</th>
                <th className="num">Change</th>
                <th>Reason</th>
                <th>By</th>
              </tr>
            </thead>
            <tbody>
              {historyQuery.isPending && (
                <tr><td colSpan={9} className="muted">Loading…</td></tr>
              )}
              {!historyQuery.isPending && history.length === 0 && (
                <tr><td colSpan={9} className="muted">No adjustments or counts yet.</td></tr>
              )}
              {history.map((a) => (
                <tr key={a.id}>
                  <td className="muted">{formatDateTime(a.at)}</td>
                  <td>{a.nameEn}</td>
                  <td>{a.grade === 'U' ? 'Ungraded' : a.grade}</td>
                  <td><TypePill source={a.source} /></td>
                  <td className="num">{formatQty(a.systemQty)}</td>
                  <td className="num">{a.countedQty !== null ? formatQty(a.countedQty) : '—'}</td>
                  <td className="num"><Delta value={a.delta} /></td>
                  <td>{a.reason}</td>
                  <td className="muted">{a.by ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <StockLotsSection items={stock} />
    </>
  )
}

/**
 * Stock vs indent (FR-STK-07): the day's pipeline per item — requirement,
 * stocked-in, graded-usable, packed, dispatched, and the remaining shortfall.
 * Refreshes with the fulfilment date so it can be read at each stage of the day.
 */
function VsIndentSection() {
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10))
  const q = useQuery({
    queryKey: ['stock-vs-indent', date],
    queryFn: () => api<StockVsIndentResponse>(`/api/v1/stock/vs-indent?date=${date}`),
    enabled: date !== '',
  })
  const rows = q.data?.rows ?? []
  return (
    <section style={{ marginTop: 24 }}>
      <h2 style={{ marginBottom: 4 }}>Stock vs indent</h2>
      <p className="helper-text" style={{ marginTop: 0 }}>
        The day's pipeline per item: what the order needs, stocked-in, graded-usable, packed,
        dispatched, and the remaining shortfall (requirement minus graded-usable).
      </p>
      <div className="toolbar">
        <label className="field">
          Fulfilment date
          <input className="input" type="date" value={date}
            onChange={(e) => setDate(e.target.value)} style={{ width: 160 }} />
        </label>
      </div>
      {q.error instanceof Error && <div className="alert-error">{q.error.message}</div>}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Required</th>
              <th className="num">Stocked-in</th>
              <th className="num">Graded usable</th>
              <th className="num">Packed</th>
              <th className="num">Dispatched</th>
              <th className="num">Shortfall</th>
            </tr>
          </thead>
          <tbody>
            {q.isPending && <tr><td colSpan={7} className="muted">Loading…</td></tr>}
            {!q.isPending && rows.length === 0 && (
              <tr><td colSpan={7} className="muted">No indent for this date.</td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.itemId}>
                <td>{r.nameEn}</td>
                <td className="num">{formatQty(r.requirement)}</td>
                <td className="num">{formatQty(r.stockedIn)}</td>
                <td className="num">
                  {formatQty(r.gradedUsable)}
                  {Number(r.reserved) > 0 && (
                    <span
                      className="muted"
                      style={{ marginLeft: 4, fontSize: 12 }}
                      title="Graded stock already claimed by open work orders"
                    >
                      ({formatQty(r.reserved)} reserved)
                    </span>
                  )}
                </td>
                <td className="num">{formatQty(r.packed)}</td>
                <td className="num">{formatQty(r.dispatched)}</td>
                <td className="num" style={{ fontWeight: 600, color: Number(r.shortfall) > 0 ? '#a13232' : undefined }}>
                  {formatQty(r.shortfall)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/**
 * Stock lot view (FR-STK-11): each received lot (a stock-in) with its grade
 * split, rate, date, vendor, linked indent and excess flag. "Remaining" is the
 * graded-good yield (A + B once graded, else the received qty) — consumption
 * draws from the item+grade pool, not the lot, so the current on-hand pool is
 * shown alongside. Vendor and date filters narrow the list.
 */
function StockLotsSection({ items }: { items: StockRow[] }) {
  const [itemId, setItemId] = useState('')
  const [vendor, setVendor] = useState('')
  const [date, setDate] = useState('')

  const lotsQuery = useQuery({
    queryKey: ['stock-lots', itemId],
    queryFn: () => api<StockLotsResponse>(`/api/v1/stock/lots?item=${itemId}`),
    enabled: itemId !== '',
  })
  const allLots = lotsQuery.data?.lots ?? []
  const onHand = lotsQuery.data?.onHand

  const vendors = [...new Map(allLots.map((l) => [l.vendorId, l.vendorName])).entries()]
  const lots = allLots
    .filter((l) => (vendor ? l.vendorId === vendor : true))
    .filter((l) => (date ? l.date === date : true))

  return (
    <section style={{ marginTop: 24 }}>
      <h2 style={{ marginBottom: 4 }}>Stock lots</h2>
      <p className="helper-text" style={{ marginTop: 0 }}>
        Each received lot with its grade split, rate, date, vendor and the indent it serves.
        Remaining is the graded-good yield; consumption draws from the pooled on-hand stock below.
      </p>
      <div className="toolbar">
        <label className="field">
          Item
          <select className="input" value={itemId}
            onChange={(e) => { setItemId(e.target.value); setVendor(''); setDate('') }}
            style={{ width: 200 }}>
            <option value="">Select…</option>
            {items.map((s) => <option key={s.itemId} value={s.itemId}>{s.nameEn}</option>)}
          </select>
        </label>
        <label className="field">
          Vendor
          <select className="input" value={vendor} onChange={(e) => setVendor(e.target.value)}
            disabled={itemId === '' || vendors.length === 0} style={{ width: 180 }}>
            <option value="">All vendors</option>
            {vendors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="field">
          Date
          <input className="input" type="date" value={date}
            onChange={(e) => setDate(e.target.value)} disabled={itemId === ''} style={{ width: 160 }} />
        </label>
        {onHand && itemId !== '' && (
          <span className="chip" style={{ marginLeft: 'auto' }}>
            on hand: {formatQty(onHand.total)} (A {formatQty(onHand.A ?? '0')} · B {formatQty(onHand.B ?? '0')} · U {formatQty(onHand.U ?? '0')})
          </span>
        )}
      </div>

      {lotsQuery.error instanceof Error && <div className="alert-error">{lotsQuery.error.message}</div>}

      {itemId !== '' && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Vendor</th>
                <th className="num">Received</th>
                <th className="num">Rate</th>
                <th className="num">A</th>
                <th className="num">B</th>
                <th className="num">Reject</th>
                <th className="num">Remaining</th>
                <th>Indent</th>
              </tr>
            </thead>
            <tbody>
              {lotsQuery.isPending && <tr><td colSpan={9} className="muted">Loading…</td></tr>}
              {!lotsQuery.isPending && lots.length === 0 && (
                <tr><td colSpan={9} className="muted">No lots match.</td></tr>
              )}
              {lots.map((l) => <LotRow key={l.lotId} lot={l} />)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function LotRow({ lot }: { lot: StockLot }) {
  return (
    <tr>
      <td>{formatDate(lot.date)}</td>
      <td>{lot.vendorName}</td>
      <td className="num">
        {formatQty(lot.received)}
        {lot.isExcess && (
          <span className="pill pill-amber" style={{ marginLeft: 6 }}
            title={`${formatQty(lot.excessQty)} over the indent requirement went to general stock`}>
            +{formatQty(lot.excessQty)} excess
          </span>
        )}
      </td>
      <td className="num">{formatINR(lot.rate)}</td>
      <td className="num">{lot.graded ? formatQty(lot.gradeA) : '—'}</td>
      <td className="num">{lot.graded ? formatQty(lot.gradeB) : '—'}</td>
      <td className="num muted">{lot.graded ? formatQty(lot.reject) : '—'}</td>
      <td className="num" style={{ fontWeight: 600 }}>
        {formatQty(lot.remaining)}
        {!lot.graded && <span className="muted" style={{ fontWeight: 400 }}> (ungraded)</span>}
      </td>
      <td>
        {lot.indents.length === 0
          ? <span className="muted">—</span>
          : lot.indents.map((i) => <span key={i.indentId} className="pill pill-blue" style={{ marginRight: 4 }}>{i.channel}</span>)}
      </td>
    </tr>
  )
}
