import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import { useAuth } from '../../../lib/auth'
import type { CrateAssetType, CrateBalances, CrateMovementsResponse } from '../../../lib/apiTypes'
import { formatQty, formatDateTime } from '../../../lib/format'

interface VendorLite { id: string; name: string }
interface StoreLite { id: string; storeCode: string; name: string; channel: string }

function assetLabel(a: CrateAssetType): string {
  return a === 'crate' ? 'Crates' : 'Boxes'
}

/** ageing chip: green fresh, amber over a week, red over a fortnight. */
function Age({ days }: { days: number }) {
  const cls = days >= 14 ? 'pill-red' : days >= 7 ? 'pill-amber' : 'pill-green'
  return <span className={`pill ${cls}`}>{days}d</span>
}

export default function CratesPage() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const isAdmin = user?.permissions.CRT === 'full'

  const balancesQuery = useQuery({
    queryKey: ['crate-balances'],
    queryFn: () => api<CrateBalances>('/api/v1/crates/balances'),
  })
  const vendorSide = balancesQuery.data?.vendorSide ?? []
  const storeSide = balancesQuery.data?.storeSide ?? []

  // FR-CRT-05: the ledger behind the balances. The endpoint has always
  // existed; nothing called it, so a disputed balance had no drill-down.
  const movementsQuery = useQuery({
    queryKey: ['crate-movements'],
    queryFn: () => api<CrateMovementsResponse>('/api/v1/crates/movements'),
  })
  const movements = movementsQuery.data?.movements ?? []

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['crate-balances'] })
    void queryClient.invalidateQueries({ queryKey: ['crate-movements'] })
  }

  return (
    <>
      <h2 style={{ marginBottom: 4 }}>Vendor side — crates owed</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th>Vendor</th><th className="num">Crates owed</th><th>Ageing</th></tr>
          </thead>
          <tbody>
            {balancesQuery.isPending && <tr><td colSpan={3} className="muted">Loading…</td></tr>}
            {!balancesQuery.isPending && vendorSide.length === 0 && (
              <tr><td colSpan={3} className="muted">No crates outstanding with vendors.</td></tr>
            )}
            {vendorSide.map((v) => (
              <tr key={v.vendorId}>
                <td>{v.name}</td>
                <td className="num" style={{ fontWeight: 600 }}>{formatQty(v.crates)}</td>
                <td><Age days={v.ageDays} /></td>
              </tr>
            ))}
            {vendorSide.length > 0 && (
              <tr>
                <td style={{ fontWeight: 700 }}>Total outstanding</td>
                <td className="num" style={{ fontWeight: 700 }}>
                  {formatQty(vendorSide.reduce((sum, v) => sum + Number(v.crates), 0))}
                </td>
                <td />
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h2 style={{ marginTop: 24, marginBottom: 4 }}>Channel side — outstanding at stores</h2>
      <p className="helper-text" style={{ marginTop: 0 }}>
        Returned and adjusted (damaged / lost write-offs) are tracked apart from the outstanding balance.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Store</th><th>Channel</th><th>Asset</th>
              <th className="num">Outstanding</th><th className="num">Returned</th>
              <th className="num">Adjusted</th><th>Ageing</th>
            </tr>
          </thead>
          <tbody>
            {balancesQuery.isPending && <tr><td colSpan={7} className="muted">Loading…</td></tr>}
            {!balancesQuery.isPending && storeSide.length === 0 && (
              <tr><td colSpan={7} className="muted">No containers outstanding at stores.</td></tr>
            )}
            {storeSide.map((s) => (
              <tr key={`${s.storeId}-${s.assetType}`}>
                <td>{s.storeName}</td>
                <td><span className="pill pill-blue">{s.channel}</span></td>
                <td>{assetLabel(s.assetType)}</td>
                <td className="num" style={{ fontWeight: 600 }}>{formatQty(s.outstanding)}</td>
                <td className="num muted">{formatQty(s.returned)}</td>
                <td className="num muted">{Number(s.adjusted) !== 0 ? formatQty(s.adjusted) : '—'}</td>
                <td><Age days={s.ageDays} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isAdmin && <AdminControls balances={balancesQuery.data} onChange={refresh} />}

      <h2 style={{ marginTop: 24, marginBottom: 4 }}>Movement history</h2>
      <p className="helper-text" style={{ marginTop: 0 }}>
        Every crate and box movement behind the balances above, newest first —
        who moved it, when, and why.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>When</th><th>Party</th><th>Asset</th>
              <th className="num">Count</th><th>Direction</th><th>Reason</th><th>By</th>
            </tr>
          </thead>
          <tbody>
            {movementsQuery.isPending && <tr><td colSpan={7} className="muted">Loading…</td></tr>}
            {!movementsQuery.isPending && movements.length === 0 && (
              <tr><td colSpan={7} className="muted">No crate movements recorded yet.</td></tr>
            )}
            {movements.map((m, i) => (
              <tr key={`${m.ts}-${i}`}>
                <td className="muted">{formatDateTime(m.ts)}</td>
                <td>{m.party}<span className="muted" style={{ fontSize: 12 }}> · {m.side}</span></td>
                <td className="muted">{m.assetType}</td>
                <td className="num">{m.count}</td>
                <td>
                  {m.direction === 'back'
                    ? <span className="pill pill-green">Returned</span>
                    : <span className="pill pill-amber">Issued</span>}
                </td>
                <td className="muted">{m.reason}</td>
                <td className="muted">{m.by || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function AdminControls({ balances, onChange }: { balances: CrateBalances | undefined; onChange: () => void }) {
  return (
    <>
      <AdjustForm balances={balances} onDone={onChange} />
      <OpeningForm onDone={onChange} />
      <TareForm onDone={onChange} />
    </>
  )
}

/** Damaged / lost / found write-off against an existing balance (FR-CRT-09). */
function AdjustForm({ balances, onDone }: { balances: CrateBalances | undefined; onDone: () => void }) {
  // Each option encodes scope|id|assetType|label so we can post directly.
  const targets: { key: string; label: string }[] = [
    ...(balances?.vendorSide ?? []).map((v) => ({
      key: `vendor|${v.vendorId}|crate`, label: `${v.name} — crates (${v.crates})`,
    })),
    ...(balances?.storeSide ?? []).map((s) => ({
      key: `store|${s.storeId}|${s.assetType}`, label: `${s.storeName} — ${assetLabel(s.assetType).toLowerCase()} (${s.outstanding})`,
    })),
  ]
  const [target, setTarget] = useState('')
  const [adjustType, setAdjustType] = useState<'damaged' | 'lost' | 'found'>('damaged')
  const [count, setCount] = useState('')
  const [reason, setReason] = useState('')
  const [done, setDone] = useState<string | null>(null)

  const adjust = useMutation({
    mutationFn: () => {
      const [scope, id, assetType] = target.split('|')
      return api<{ ok: boolean }>('/api/v1/crates/adjustments', {
        method: 'POST',
        body: { scope, id, assetType, adjustType, count: Number(count), reason: reason.trim() },
      })
    },
    onSuccess: () => {
      setDone(`${adjustType} ${count} recorded`)
      setCount(''); setReason('')
      onDone()
    },
  })
  const canSubmit = target !== '' && Number(count) > 0 && reason.trim() !== ''

  return (
    <section style={{ marginTop: 24 }}>
      <h2 style={{ marginBottom: 4 }}>Adjustment (damaged / lost / found)</h2>
      <p className="helper-text" style={{ marginTop: 0 }}>
        Admin only. Writes a container off (or back onto) an outstanding balance; the reason is recorded and audited.
      </p>
      <div className="toolbar">
        <label className="field">
          Target
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)} style={{ width: 280 }}>
            <option value="">Select a balance…</option>
            {targets.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
        </label>
        <label className="field">
          Type
          <select className="input" value={adjustType}
            onChange={(e) => setAdjustType(e.target.value as 'damaged' | 'lost' | 'found')} style={{ width: 120 }}>
            <option value="damaged">Damaged</option>
            <option value="lost">Lost</option>
            <option value="found">Found</option>
          </select>
        </label>
        <label className="field">
          Count
          <input className="input" type="number" min="1" step="1" value={count}
            onChange={(e) => setCount(e.target.value)} style={{ width: 90, textAlign: 'right' }} />
        </label>
        <label className="field" style={{ flex: 1, minWidth: 200 }}>
          Reason
          <input className="input" type="text" placeholder="Why?" value={reason}
            onChange={(e) => setReason(e.target.value)} />
        </label>
        <button className="btn-primary" type="button" disabled={!canSubmit || adjust.isPending}
          onClick={() => { setDone(null); adjust.mutate() }}>
          {adjust.isPending ? 'Posting…' : 'Post adjustment'}
        </button>
      </div>
      {adjust.error instanceof Error && <div className="alert-error">{adjust.error.message}</div>}
      {done && <div className="alert-success" role="status">Adjustment posted — {done}</div>}
    </section>
  )
}

/** Go-live opening-balance seeding (FR-CRT-07). */
function OpeningForm({ onDone }: { onDone: () => void }) {
  const vendorsQuery = useQuery({
    queryKey: ['vendors-lite'],
    queryFn: () => api<{ vendors: VendorLite[] }>('/api/v1/vendors'),
  })
  const storesQuery = useQuery({
    queryKey: ['all-stores'],
    queryFn: async () => {
      const ch = await api<{ channels: { id: string; code: string }[] }>('/api/v1/channels')
      const lists = await Promise.all(
        ch.channels.map((c) =>
          api<{ stores: { id: string; storeCode: string; name: string }[] }>(`/api/v1/channels/${c.id}/stores`)
            .then((r) => r.stores.map((s) => ({ ...s, channel: c.code }) as StoreLite)),
        ),
      )
      return lists.flat()
    },
  })

  const [scope, setScope] = useState<'vendor' | 'store'>('store')
  const [id, setId] = useState('')
  const [assetType, setAssetType] = useState<CrateAssetType>('crate')
  const [count, setCount] = useState('')
  const [done, setDone] = useState<string | null>(null)

  const seed = useMutation({
    mutationFn: () =>
      api<{ seeded: number }>('/api/v1/crates/opening-balances', {
        method: 'POST',
        body: { entries: [{ scope, id, assetType, count: Number(count) }] },
      }),
    onSuccess: () => {
      setDone(`opening balance of ${count} seeded`)
      setCount(''); setId('')
      onDone()
    },
  })
  const canSubmit = id !== '' && Number(count) > 0
  const targets = scope === 'vendor'
    ? (vendorsQuery.data?.vendors ?? []).map((v) => ({ id: v.id, label: v.name }))
    : (storesQuery.data ?? []).map((s) => ({ id: s.id, label: `${s.name} (${s.channel})` }))

  return (
    <section style={{ marginTop: 24 }}>
      <h2 style={{ marginBottom: 4 }}>Opening balances (go-live)</h2>
      <p className="helper-text" style={{ marginTop: 0 }}>
        Admin only. Seeds a starting balance once; it combines with later movements. Re-seeding an
        already-seeded balance is rejected.
      </p>
      <div className="toolbar">
        <label className="field">
          Side
          <select className="input" value={scope}
            onChange={(e) => { setScope(e.target.value as 'vendor' | 'store'); setId(''); if (e.target.value === 'vendor') setAssetType('crate') }}
            style={{ width: 110 }}>
            <option value="store">Store</option>
            <option value="vendor">Vendor</option>
          </select>
        </label>
        <label className="field">
          {scope === 'vendor' ? 'Vendor' : 'Store'}
          <select className="input" value={id} onChange={(e) => setId(e.target.value)} style={{ width: 240 }}>
            <option value="">Select…</option>
            {targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        <label className="field">
          Asset
          <select className="input" value={assetType} disabled={scope === 'vendor'}
            onChange={(e) => setAssetType(e.target.value as CrateAssetType)} style={{ width: 120 }}>
            <option value="crate">Crates</option>
            <option value="insulated_box">Boxes</option>
          </select>
        </label>
        <label className="field">
          Count
          <input className="input" type="number" min="1" step="1" value={count}
            onChange={(e) => setCount(e.target.value)} style={{ width: 90, textAlign: 'right' }} />
        </label>
        <button className="btn-secondary" type="button" disabled={!canSubmit || seed.isPending}
          onClick={() => { setDone(null); seed.mutate() }}>
          {seed.isPending ? 'Seeding…' : 'Seed opening balance'}
        </button>
      </div>
      {seed.error instanceof Error && <div className="alert-error">{seed.error.message}</div>}
      {done && <div className="alert-success" role="status">Seeded — {done}</div>}
    </section>
  )
}

/**
 * FR-CRT-09: the crate tare the stock-in screen subtracts from a gross weight.
 * PUT /crates/tare existed and was audited but had no UI, so the figure could
 * only be changed in the database — and it decides every net receipt weight.
 */
function TareForm({ onDone }: { onDone: () => void }) {
  const [assetType, setAssetType] = useState('crate')
  const [tare, setTare] = useState('')

  const save = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>('/api/v1/crates/tare', {
        method: 'PUT',
        body: { assetType, tareWeightKg: tare.trim() },
      }),
    onSuccess: () => {
      setTare('')
      onDone()
    },
  })

  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <p className="panel-title">Container tare weight</p>
      <p className="helper-text" style={{ marginTop: 0 }}>
        Weight of one empty container. Stock-in subtracts it from the gross
        weight, so a change here affects every receipt weighed from now on —
        it is not applied retrospectively.
      </p>
      {save.error instanceof Error && <div className="alert-error">{save.error.message}</div>}
      <div className="form-grid">
        <label className="field">
          Container
          <select className="input" value={assetType} onChange={(e) => setAssetType(e.target.value)}>
            <option value="crate">Crate</option>
            <option value="insulated_box">Insulated box</option>
          </select>
        </label>
        <label className="field">
          Tare weight (kg)
          <input
            className="input"
            type="number"
            min="0"
            step="0.001"
            value={tare}
            onChange={(e) => setTare(e.target.value)}
            placeholder="1.5"
          />
        </label>
      </div>
      <div className="form-actions">
        <button
          className="btn-primary"
          type="button"
          disabled={!(Number(tare) > 0) || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? 'Saving…' : 'Save tare weight'}
        </button>
      </div>
    </div>
  )
}
