import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, API_BASE, getAccessToken } from '../../../lib/api'
import type { InvoiceDetail, InvoiceLine } from '../../../lib/apiTypes'
import { formatDate, formatINR, formatQty } from '../../../lib/format'

// The invoice PDF is a real-backend feature (streamed application/pdf); it has
// no mock-mode fixture, so the download button is hidden when VITE_MOCK_AUTH=1.
const MOCK_API = import.meta.env.VITE_MOCK_AUTH === '1'

// downloadInvoicePDF fetches the PDF with the bearer token (a plain <a href>
// can't set Authorization) and opens it in a new tab via a blob URL.
async function downloadInvoicePDF(id: string): Promise<void> {
  const token = getAccessToken()
  const res = await fetch(`${API_BASE}/api/v1/invoices/${id}/pdf`, {
    headers: {
      Accept: 'application/pdf',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  if (!res.ok) throw new Error(`PDF download failed (${res.status})`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank', 'noopener')
  // Revoke after the tab has had time to load the blob.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function InvoiceStatusPill({ status }: { status: string }) {
  if (status === 'issued') return <span className="pill pill-green">Issued</span>
  if (status === 'draft') return <span className="pill pill-brand">Draft</span>
  if (status === 'corrected') return <span className="pill pill-amber">Corrected</span>
  return <span className="pill pill-brand">{status}</span>
}

export default function InvoiceDetailPage() {
  const { id } = useParams<{ id: string }>()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const [editing, setEditing] = useState<{ lineId: string; value: string } | null>(null)
  const [confirmIssue, setConfirmIssue] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [pdfLoading, setPdfLoading] = useState(false)

  const invoiceQuery = useQuery({
    queryKey: ['invoice', id],
    queryFn: () => api<InvoiceDetail>(`/api/v1/invoices/${id}`),
    enabled: id !== undefined,
  })
  const invoice = invoiceQuery.data
  const isDraft = invoice?.status === 'draft'

  const patchLine = useMutation({
    mutationFn: ({ lineId, billableQty }: { lineId: string; billableQty: string }) =>
      api<{ ok: boolean }>(`/api/v1/invoices/${id}/lines/${lineId}`, {
        method: 'PATCH',
        body: { billableQty: Number(billableQty) },
      }),
    onSuccess: () => {
      setEditing(null)
      void queryClient.invalidateQueries({ queryKey: ['invoice', id] })
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
    },
  })

  const issue = useMutation({
    mutationFn: () => api<{ number: string }>(`/api/v1/invoices/${id}/issue`, { body: {} }),
    onSuccess: () => {
      setConfirmIssue(false)
      setEditing(null)
      void queryClient.invalidateQueries({ queryKey: ['invoice', id] })
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
    },
  })

  // FR-INV-05: an issued invoice can't be edited; a correction spins up a
  // linked draft copy (original marked corrected) that opens for amendment.
  const correct = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/v1/invoices/${id}/correct`, { body: {} }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['invoice', id] })
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
      navigate(`/invoices/${res.id}`)
    },
  })

  function saveBillable(line: InvoiceLine, raw: string) {
    const value = raw.trim()
    if (value === '' || value === line.billableQty) {
      setEditing(null)
      return
    }
    patchLine.mutate({ lineId: line.id, billableQty: value })
  }

  return (
    <>
      <Link className="back-link" to="/invoices">
        ← All invoices
      </Link>

      {invoiceQuery.error instanceof Error && (
        <div className="alert-error">{invoiceQuery.error.message}</div>
      )}
      {invoiceQuery.isPending && <p className="muted">Loading…</p>}

      {invoice && (
        <>
          <div className="title-row">
            <h2 className="page-title">
              {invoice.number ?? `Draft invoice ${invoice.id}`}
            </h2>
            <InvoiceStatusPill status={invoice.status} />
            <span className="chip">{invoice.channel}</span>
            <span className="muted">
              {invoice.storeCode} · {formatDate(invoice.date)}
            </span>
            <span className="toolbar-spacer" />
            {/* Correcting an invoice moves it to `corrected` while keeping its
                permanent number, and getPDF has no status filter — it serves
                that invoice happily. Gating the download on `issued` alone hid
                it for exactly the invoices most likely to be asked for. Draft
                is still excluded: it has no number yet. */}
            {!MOCK_API && invoice.status !== 'draft' && (
              <button
                className="btn-secondary"
                type="button"
                disabled={pdfLoading}
                onClick={() => {
                  setPdfError(null)
                  setPdfLoading(true)
                  void downloadInvoicePDF(invoice.id)
                    .catch((err: unknown) =>
                      setPdfError(err instanceof Error ? err.message : 'PDF download failed'),
                    )
                    .finally(() => setPdfLoading(false))
                }}
              >
                {pdfLoading ? 'Preparing PDF…' : 'Download PDF'}
              </button>
            )}
            {invoice.status === 'issued' && (
              <button
                className="btn-secondary"
                type="button"
                disabled={correct.isPending}
                title="Create a linked corrective draft; this invoice stays immutable"
                onClick={() => correct.mutate()}
              >
                {correct.isPending ? 'Correcting…' : 'Correct'}
              </button>
            )}
            {isDraft && !confirmIssue && (
              <button
                className="btn-primary"
                type="button"
                onClick={() => {
                  issue.reset()
                  setConfirmIssue(true)
                }}
              >
                Issue invoice
              </button>
            )}
          </div>

          {pdfError && <div className="alert-error">{pdfError}</div>}
          {correct.error instanceof Error && <div className="alert-error">{correct.error.message}</div>}

          {/* Also shown once corrected: the number outlives the correction, and
              hiding it there removed the one identifier anyone reconciling
              against the marketplace would search for. */}
          {invoice.status !== 'draft' && (
            <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
              Issued as <strong style={{ color: 'var(--text)' }}>{invoice.number}</strong> — the
              number is permanent and quantities are locked.
            </p>
          )}

          {confirmIssue && (
            <div className="panel">
              <p className="panel-title">Issue this invoice?</p>
              {issue.error instanceof Error && (
                <div className="alert-error">{issue.error.message}</div>
              )}
              <div className="alert-warn" style={{ marginBottom: 10 }}>
                Numbering is permanent — issuing assigns the next FY invoice number and locks every
                billable quantity. This cannot be undone.
              </div>
              <div className="form-actions" style={{ marginTop: 0 }}>
                <button
                  className="btn-primary"
                  type="button"
                  disabled={issue.isPending}
                  onClick={() => issue.mutate()}
                >
                  {issue.isPending ? 'Issuing…' : 'Issue — numbering is permanent'}
                </button>
                <button
                  className="btn-secondary"
                  type="button"
                  onClick={() => setConfirmIssue(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {patchLine.error instanceof Error && (
            <div className="alert-error">{patchLine.error.message}</div>
          )}

          {isDraft && (
            <p className="muted" style={{ margin: '0 0 8px', fontSize: 12 }}>
              Click a billable quantity to override it — Enter saves, Escape cancels. Billable =
              dispatched − not sent − gate rejected − damaged.
            </p>
          )}

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Unit</th>
                  <th className="num">Dispatched</th>
                  <th className="num">Not sent</th>
                  <th className="num">Gate rejected</th>
                  <th className="num">Damaged</th>
                  <th className="num">Billable</th>
                  <th className="num">Rate</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((line) => (
                  <tr key={line.id}>
                    <td>{line.nameEn}</td>
                    {/* The unit belongs on screen for the same reason it now
                        prints on the PDF: these figures are packs, and the PDF
                        for this very invoice says so. Two documents describing
                        one line must not disagree about what the number is. */}
                    <td className="muted">{line.uom || '—'}</td>
                    <td className="num">{formatQty(line.dispatchedQty)}</td>
                    <td className="num">
                      {Number(line.notSentQty) !== 0 ? formatQty(line.notSentQty) : <span className="muted">—</span>}
                    </td>
                    <td className="num">
                      {Number(line.gateRejectedQty) !== 0 ? formatQty(line.gateRejectedQty) : <span className="muted">—</span>}
                    </td>
                    <td className="num">
                      {Number(line.damagedQty) !== 0 ? formatQty(line.damagedQty) : <span className="muted">—</span>}
                    </td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      {isDraft && editing?.lineId === line.id ? (
                        <input
                          className="input"
                          type="number"
                          min="0"
                          step="0.1"
                          autoFocus
                          value={editing.value}
                          disabled={patchLine.isPending}
                          onChange={(e) => setEditing({ lineId: line.id, value: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') saveBillable(line, editing.value)
                            if (e.key === 'Escape') setEditing(null)
                          }}
                          onBlur={() => setEditing(null)}
                          style={{ width: 84, padding: '3px 8px', textAlign: 'right' }}
                          aria-label={`Billable quantity for ${line.nameEn}`}
                        />
                      ) : isDraft ? (
                        <button
                          type="button"
                          onClick={() => {
                            patchLine.reset()
                            setEditing({ lineId: line.id, value: line.billableQty })
                          }}
                          title="Click to override the billable quantity"
                          style={{
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            padding: 0,
                            font: 'inherit',
                            fontWeight: 600,
                            textDecoration: 'underline dotted',
                            textUnderlineOffset: 3,
                          }}
                        >
                          {formatQty(line.billableQty)}
                        </button>
                      ) : (
                        <span style={{ fontWeight: 600 }}>{formatQty(line.billableQty)}</span>
                      )}
                      {line.overridden && (
                        <>
                          {' '}
                          <span className="pill pill-amber">Overridden</span>
                        </>
                      )}
                    </td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      {formatINR(line.rate)} <span className="chip">Grade {line.grade}</span>
                    </td>
                    <td className="num">{formatINR(line.amount)}</td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={8} style={{ textAlign: 'right', fontWeight: 650 }}>
                    Grand total
                  </td>
                  <td className="num" style={{ fontWeight: 700 }}>
                    {formatINR(invoice.totals.grandTotal)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}
