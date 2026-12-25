import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, API_BASE, ApiError, getAccessToken } from '../../../lib/api'
import type { KhataEntry, Vendor } from '../../../lib/apiTypes'
import { formatDate, formatINR } from '../../../lib/format'
import { KhataNav } from '../components/KhataNav'

// The khata XLSX is streamed by the real backend (excelize); mock mode has no
// server to build it, so there the same rows download as a client-side CSV.
const MOCK = import.meta.env.VITE_MOCK_AUTH === '1'

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** Range label for the download filename, mirroring the server's naming. */
function rangeLabel(from: string, to: string): string {
  if (from && to) return `${from}_${to}`
  if (from) return `from-${from}`
  if (to) return `to-${to}`
  return 'all'
}

/** Client-side CSV built from the already-loaded, already-filtered entries. */
function downloadKhataCsv(name: string, entries: KhataEntry[], from: string, to: string): void {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const header = ['Date', 'Type', 'Delta', 'Running Balance']
  const rows = entries.map((e) => [e.ts, e.type, e.delta, e.runningBalance])
  const csv = [header, ...rows].map((r) => r.map(esc).join(',')).join('\n')
  triggerDownload(new Blob([csv], { type: 'text/csv' }), `khata-${name}-${rangeLabel(from, to)}.csv`)
}

/** Ledger entry type in plain words, decorated from meta. */
function entryLabel(entry: KhataEntry): string {
  const meta = entry.meta ?? {}
  switch (entry.type) {
    case 'opening_balance':
      return 'Opening balance'
    // The backend posts the credit with ref_type "stock_in" (stk.confirmStockIn);
    // "stock_in_credit" is only the mock server's spelling. Match both so the row
    // reads as a stock receipt against the real API and the mock alike.
    case 'stock_in':
    case 'stock_in_credit': {
      if (meta.grn) return `Stock received (${meta.grn})`
      const qty = meta.qty as string | undefined
      const rate = meta.rate as string | undefined
      if (qty && rate) return `Stock received on credit (${qty} × ₹${rate})`
      return 'Stock received on credit'
    }
    case 'purchase_correction':
      return meta.note ? `Purchase correction (${meta.note})` : 'Purchase correction'
    case 'vendor_payment': {
      const mode = meta.mode === 'upi' ? 'UPI' : meta.mode === 'bank' ? 'Bank' : 'Cash'
      return meta.reference ? `Payment (${mode} · ${meta.reference})` : `Payment (${mode})`
    }
    case 'khata_adjustment':
      return meta.reason ? `Adjustment (${meta.reason})` : 'Adjustment'
    case 'rate_correction':
      return meta.note ? `Rate correction (${meta.note})` : 'Rate correction'
    default:
      return 'Entry'
  }
}

const EMPTY_PAYMENT = { amount: '', mode: 'upi', reference: '', note: '', date: '' }
const EMPTY_ADJUSTMENT = { direction: 'credit', amount: '', reason: '' }

export default function VendorKhataPage() {
  const { id } = useParams<{ id: string }>()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [activeForm, setActiveForm] = useState<'payment' | 'adjustment' | null>(null)
  const [payment, setPayment] = useState(EMPTY_PAYMENT)
  const [adjustment, setAdjustment] = useState(EMPTY_ADJUSTMENT)
  const [exportError, setExportError] = useState<string | null>(null)

  const vendorsQuery = useQuery({
    queryKey: ['vendors'],
    queryFn: () => api<{ vendors: Vendor[] }>('/api/v1/vendors'),
  })
  const vendor = vendorsQuery.data?.vendors.find((v) => v.id === id)

  const khataQuery = useQuery({
    queryKey: ['vendors', id, 'khata', from, to],
    queryFn: () => {
      const params = new URLSearchParams()
      if (from) params.set('from', from)
      if (to) params.set('to', to)
      const query = params.toString()
      return api<{ balance: string; entries: KhataEntry[] }>(
        `/api/v1/vendors/${id}/khata${query ? `?${query}` : ''}`,
      )
    },
    enabled: id !== undefined,
  })
  const entries = khataQuery.data?.entries ?? []
  const balance = Number(khataQuery.data?.balance ?? vendor?.balance ?? 0)
  // A vendor can only be removed once the khata is fully settled (₹0).
  const settled = Math.abs(balance) < 0.005

  function afterMutation() {
    void queryClient.invalidateQueries({ queryKey: ['vendors'] })
    void queryClient.invalidateQueries({ queryKey: ['khata'] })
  }

  // Export the khata book honouring the current from/to window — the same
  // filter the on-screen ledger uses, so the file matches what's shown.
  async function onExport() {
    setExportError(null)
    const name = (vendor?.name ?? id ?? 'vendor').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
    if (MOCK) {
      downloadKhataCsv(name || 'vendor', entries, from, to)
      return
    }
    try {
      const params = new URLSearchParams({ export: 'xlsx' })
      if (from) params.set('from', from)
      if (to) params.set('to', to)
      const token = getAccessToken()
      const res = await fetch(`${API_BASE}/api/v1/vendors/${id}/khata?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error(`Export failed (HTTP ${res.status})`)
      triggerDownload(await res.blob(), `khata-${name || 'vendor'}-${rangeLabel(from, to)}.xlsx`)
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Export failed')
    }
  }

  const recordPayment = useMutation({
    mutationFn: (body: typeof EMPTY_PAYMENT) => {
      const payload: Record<string, unknown> = { amount: body.amount, mode: body.mode }
      if (body.reference) payload.reference = body.reference
      if (body.note) payload.note = body.note
      if (body.date) payload.date = body.date
      return api<{ id: string }>(`/api/v1/vendors/${id}/payments`, { body: payload })
    },
    onSuccess: () => {
      setPayment(EMPTY_PAYMENT)
      setActiveForm(null)
      afterMutation()
    },
  })

  const recordAdjustment = useMutation({
    mutationFn: (body: typeof EMPTY_ADJUSTMENT) =>
      api<{ id: string }>(`/api/v1/vendors/${id}/adjustments`, { body }),
    onSuccess: () => {
      setAdjustment(EMPTY_ADJUSTMENT)
      setActiveForm(null)
      afterMutation()
    },
  })

  // Remove a settled vendor. One with no khata history is hard-deleted; one
  // with a (now zero) history is deactivated instead — the backend 409s on
  // delete to keep the ledger intact, so we archive it out of the pickers.
  const removeVendor = useMutation({
    mutationFn: async (): Promise<{ archived: boolean }> => {
      try {
        await api<{ ok: boolean }>(`/api/v1/vendors/${id}`, { method: 'DELETE' })
        return { archived: false }
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          await api<{ ok: boolean }>(`/api/v1/vendors/${id}`, {
            method: 'PATCH',
            body: { status: 'inactive' },
          })
          return { archived: true }
        }
        throw e
      }
    },
    onSuccess: () => {
      afterMutation()
      navigate('/khata/vendors')
    },
  })

  function onRemove() {
    if (
      !window.confirm(
        `Remove vendor "${vendor?.name ?? ''}"? The khata is settled (₹0). A vendor with no history is deleted; one with a settled history is deactivated (archived) so the record is kept for audit.`,
      )
    )
      return
    removeVendor.mutate()
  }

  function onPay(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    recordPayment.mutate(payment)
  }

  function onAdjust(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    recordAdjustment.mutate(adjustment)
  }

  return (
    <>
      <KhataNav />
      <Link className="back-link" to="/khata/vendors">← All vendors</Link>

      <div className="title-row">
        <h2 className="page-title">{vendor?.name ?? 'Vendor khata'}</h2>
        {vendor && (
          <>
            <span className={`pill ${vendor.type === 'farm' ? 'pill-green' : 'pill-brand'}`}>
              {vendor.type === 'farm' ? 'Farm' : 'Mandi'}
            </span>
            <span className="muted">{vendor.phone}</span>
          </>
        )}
      </div>

      <div className="metric-grid">
        <div className="metric-card">
          <p className="metric-label">Current balance</p>
          <p className={`metric-value ${balance < 0 ? 'delta-neg' : ''}`}>
            {formatINR(Math.abs(balance))}
          </p>
          <p className="metric-sub">{balance < 0 ? 'advance with vendor' : 'payable to vendor'}</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Opening balance</p>
          <p className="metric-value">{formatINR(vendor?.openingBalance ?? 0)}</p>
          <p className="metric-sub">when the khata was opened</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Entries shown</p>
          <p className="metric-value">{entries.length}</p>
          <p className="metric-sub">{from || to ? 'in the selected range' : 'all time'}</p>
        </div>
      </div>

      <div className="toolbar">
        <label className="field">
          From
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          To
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        {(from || to) && (
          <button
            className="btn-secondary"
            type="button"
            style={{ alignSelf: 'flex-end' }}
            onClick={() => {
              setFrom('')
              setTo('')
            }}
          >
            Clear
          </button>
        )}
        <button
          className="btn-secondary"
          type="button"
          style={{ alignSelf: 'flex-end' }}
          onClick={() => void onExport()}
        >
          {MOCK ? 'Export CSV' : 'Export XLSX'}
        </button>
        <span className="toolbar-spacer" />
        <button
          className="btn-primary"
          type="button"
          onClick={() => setActiveForm(activeForm === 'payment' ? null : 'payment')}
        >
          Record payment
        </button>
        <button
          className="btn-secondary"
          type="button"
          onClick={() => setActiveForm(activeForm === 'adjustment' ? null : 'adjustment')}
        >
          Adjustment
        </button>
        <button
          className="btn-secondary"
          type="button"
          onClick={onRemove}
          disabled={!settled || removeVendor.isPending}
          title={
            settled
              ? 'Delete this vendor, or archive it if it has khata history'
              : 'Settle the khata to ₹0 before removing this vendor'
          }
          style={settled ? { color: '#B3261E', borderColor: '#B3261E' } : undefined}
        >
          {removeVendor.isPending ? 'Removing…' : 'Delete vendor'}
        </button>
      </div>

      {exportError && <div className="alert-error">{exportError}</div>}
      {removeVendor.error instanceof Error && (
        <div className="alert-error">{removeVendor.error.message}</div>
      )}

      {activeForm === 'payment' && (
        <form className="panel" onSubmit={onPay}>
          <p className="panel-title">Record payment</p>
          {recordPayment.error instanceof Error && (
            <div className="alert-error">{recordPayment.error.message}</div>
          )}
          <div className="form-grid">
            <label className="field">
              Amount ₹
              <input
                className="input"
                type="number"
                min="0.01"
                step="0.01"
                value={payment.amount}
                onChange={(e) => setPayment({ ...payment, amount: e.target.value })}
                required
              />
            </label>
            <label className="field">
              Mode
              <select
                className="input"
                value={payment.mode}
                onChange={(e) => setPayment({ ...payment, mode: e.target.value })}
              >
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="bank">Bank</option>
              </select>
            </label>
            <label className="field">
              Reference
              <input
                className="input"
                value={payment.reference}
                onChange={(e) => setPayment({ ...payment, reference: e.target.value })}
                placeholder="UTR-991"
              />
            </label>
            <label className="field">
              Date
              <input
                className="input"
                type="date"
                value={payment.date}
                onChange={(e) => setPayment({ ...payment, date: e.target.value })}
              />
              <span className="helper-text">Leave blank for today.</span>
            </label>
            <label className="field field-wide">
              Note
              <input
                className="input"
                value={payment.note}
                onChange={(e) => setPayment({ ...payment, note: e.target.value })}
                placeholder="Weekly settlement"
              />
            </label>
          </div>
          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={recordPayment.isPending}>
              {recordPayment.isPending ? 'Recording…' : 'Record payment'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setActiveForm(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {activeForm === 'adjustment' && (
        <form className="panel" onSubmit={onAdjust}>
          <p className="panel-title">Khata adjustment</p>
          {recordAdjustment.error instanceof Error && (
            <div className="alert-error">{recordAdjustment.error.message}</div>
          )}
          <div className="form-grid">
            <label className="field">
              Direction
              <select
                className="input"
                value={adjustment.direction}
                onChange={(e) => setAdjustment({ ...adjustment, direction: e.target.value })}
              >
                <option value="credit">Credit (we owe more)</option>
                <option value="debit">Debit (we owe less)</option>
              </select>
            </label>
            <label className="field">
              Amount ₹
              <input
                className="input"
                type="number"
                min="0.01"
                step="0.01"
                value={adjustment.amount}
                onChange={(e) => setAdjustment({ ...adjustment, amount: e.target.value })}
                required
              />
            </label>
            <label className="field">
              Reason
              <input
                className="input"
                value={adjustment.reason}
                onChange={(e) => setAdjustment({ ...adjustment, reason: e.target.value })}
                placeholder="Crate deposit returned"
                required
              />
              <span className="helper-text">Mandatory — shows on the ledger entry.</span>
            </label>
          </div>
          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={recordAdjustment.isPending}>
              {recordAdjustment.isPending ? 'Saving…' : 'Save adjustment'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setActiveForm(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <h2 className="section-title">Khata book</h2>
      {khataQuery.error instanceof Error && (
        <div className="alert-error">{khataQuery.error.message}</div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Entry</th>
              <th className="num">Amount</th>
              <th className="num">Running balance</th>
            </tr>
          </thead>
          <tbody>
            {khataQuery.isPending && (
              <tr>
                <td colSpan={4} className="muted">Loading…</td>
              </tr>
            )}
            {!khataQuery.isPending && entries.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">No entries in this period.</td>
              </tr>
            )}
            {entries.map((entry, i) => {
              const delta = Number(entry.delta)
              const running = Number(entry.runningBalance)
              const note = entry.meta?.note
              return (
                <tr key={`${entry.ts}-${i}`}>
                  <td>{formatDate(entry.ts)}</td>
                  <td>
                    {entryLabel(entry)}
                    {note && entry.type === 'vendor_payment' && (
                      <span className="muted"> — {note}</span>
                    )}
                  </td>
                  <td className={`num ${delta < 0 ? 'delta-neg' : 'delta-pos'}`}>
                    {delta < 0 ? '−' : '+'}
                    {formatINR(Math.abs(delta))}
                  </td>
                  <td className="num">
                    {running < 0 ? (
                      <span className="delta-neg">{formatINR(running)}</span>
                    ) : (
                      formatINR(running)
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
