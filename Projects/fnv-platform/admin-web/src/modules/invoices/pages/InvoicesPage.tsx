import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { InvoiceSummary, PoSummary } from '../../../lib/apiTypes'
import { formatDate, formatINR } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'

function InvoiceStatusPill({ status }: { status: string }) {
  if (status === 'issued') return <span className="pill pill-green">Issued</span>
  if (status === 'draft') return <span className="pill pill-brand">Draft</span>
  return <span className="pill pill-brand">{status}</span>
}

export default function InvoicesPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { rangeParams, dayParam, from, to, label } = useDateFilter()
  const [channel, setChannel] = useState('')
  const [store, setStore] = useState('')
  const [showPicker, setShowPicker] = useState(false)

  // The invoice LIST follows the global date filter (a range, or all-time).
  const invoicesQuery = useQuery({
    queryKey: ['invoices', from, to, channel, store],
    queryFn: () => {
      const qs = new URLSearchParams(rangeParams)
      if (channel) qs.set('channel', channel)
      if (store) qs.set('store', store)
      const q = qs.toString()
      return api<{ invoices: InvoiceSummary[] }>(`/api/v1/invoices${q ? `?${q}` : ''}`)
    },
  })
  const invoices = invoicesQuery.data?.invoices ?? []

  // Cutting an invoice is per-day, so the PO picker uses a single day (the
  // most recent of the selection).
  const posQuery = useQuery({
    queryKey: ['pos', dayParam],
    queryFn: () => api<{ pos: PoSummary[] }>(`/api/v1/pos?date=${dayParam}`),
    enabled: showPicker,
  })
  const pos = posQuery.data?.pos ?? []

  const createInvoice = useMutation({
    mutationFn: (poId: string) =>
      api<{ id: string; grandTotal: string }>(`/api/v1/invoices/from-po/${poId}`, { body: {} }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
      navigate(`/invoices/${res.id}`)
    },
  })

  return (
    <>
      <div className="toolbar">
        <label className="field">
          Channel
          <input
            className="input"
            type="text"
            placeholder="code, e.g. BLK"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            style={{ width: 120 }}
          />
        </label>
        <label className="field">
          Store
          <input
            className="input"
            type="text"
            placeholder="store code"
            value={store}
            onChange={(e) => setStore(e.target.value)}
            style={{ width: 150 }}
          />
        </label>
        <span className="toolbar-spacer" />
        <button
          className="btn-primary"
          type="button"
          onClick={() => {
            createInvoice.reset()
            setShowPicker((v) => !v)
          }}
        >
          {showPicker ? 'Close' : 'New invoice'}
        </button>
      </div>

      {showPicker && (
        <div className="panel">
          <p className="panel-title">New invoice — pick the channel PO</p>
          {createInvoice.error instanceof Error && (
            <div className="alert-error">{createInvoice.error.message}</div>
          )}
          <p className="helper-text" style={{ margin: '0 0 8px' }}>
            An invoice is cut from a PO once its store has a confirmed dispatch — the billable
            breakdown is built from the trip and its returns.
          </p>
          {posQuery.error instanceof Error && (
            <div className="alert-error">{posQuery.error.message}</div>
          )}
          <div className="table-wrap" style={{ background: 'var(--bg)' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>PO</th>
                  <th>Channel</th>
                  <th>Store</th>
                  <th className="num">Lines</th>
                  <th style={{ width: 130 }} aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {posQuery.isPending && (
                  <tr>
                    <td colSpan={5} className="muted">Loading…</td>
                  </tr>
                )}
                {!posQuery.isPending && pos.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">No channel POs for this date.</td>
                  </tr>
                )}
                {pos.map((po) => (
                  <tr key={po.id}>
                    <td>{po.id}</td>
                    <td>
                      <span className="chip">{po.channel}</span>
                    </td>
                    <td className="muted">{po.storeCode}</td>
                    <td className="num">{po.lines}</td>
                    <td>
                      <button
                        className="btn-secondary"
                        type="button"
                        style={{ padding: '3px 10px', fontSize: 12 }}
                        disabled={createInvoice.isPending}
                        onClick={() => createInvoice.mutate(po.id)}
                      >
                        {createInvoice.isPending && createInvoice.variables === po.id
                          ? 'Creating…'
                          : 'Create invoice'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {invoicesQuery.error instanceof Error && (
        <div className="alert-error">{invoicesQuery.error.message}</div>
      )}

      <h2 className="section-title">Invoices — {label}</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Number</th>
              <th>Status</th>
              <th>Channel</th>
              <th>Store</th>
              <th>Date</th>
              <th className="num">Grand total</th>
            </tr>
          </thead>
          <tbody>
            {invoicesQuery.isPending && (
              <tr>
                <td colSpan={6} className="muted">Loading…</td>
              </tr>
            )}
            {!invoicesQuery.isPending && invoices.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No invoices in this range yet — cut one from a channel PO.
                </td>
              </tr>
            )}
            {invoices.map((inv) => (
              <tr key={inv.id} className="row-link" onClick={() => navigate(`/invoices/${inv.id}`)}>
                <td>{inv.number ?? <span className="muted">Draft</span>}</td>
                <td>
                  <InvoiceStatusPill status={inv.status} />
                </td>
                <td>
                  <span className="chip">{inv.channel}</span>
                </td>
                <td className="muted">{inv.storeCode}</td>
                <td className="muted">{formatDate(inv.date)}</td>
                <td className="num" style={{ fontWeight: 600 }}>
                  {formatINR(inv.totals.grandTotal)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
