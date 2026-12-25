import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../../../lib/api'
import { formatINR } from '../../../lib/format'
import { useAuth } from '../../../lib/auth'
import { useDateFilter } from '../../../lib/dateFilter'
import { KhataNav } from '../components/KhataNav'

/**
 * What is owed for goods that have actually arrived, and the Admin releasing it.
 *
 * Cash at the mandi never reaches this screen — the buyer has already handed
 * over notes. This is the credit half, where the client's rule is that money
 * leaves only after somebody has seen the goods.
 *
 * The amount is computed from the GATE, not from the purchase: a buyer
 * recording 100 and a gatekeeper counting 90 produces a payment of 90. Paying
 * the claim is the hole the whole goods-in control exists to close.
 */
type Payable = {
  purchaseId: string
  vendorId: string
  vendorName: string
  fulfilmentDate: string
  receivedValue: string
  paid: string
  due: string
  linesAwaiting: number
  openTickets: number
  releasable: boolean
  blockedBecause: string
}

const MODES = ['bank', 'upi', 'cash'] as const

export default function PayablesPage() {
  const { user } = useAuth()
  // Payables is day-scoped like the rest of the admin, but money owed is not a
  // property of a day: a purchase received on the 8th is still owed on the 2nd
  // of the next month. The endpoint has always accepted an empty date to mean
  // "every date" — the screen just never sent one, so choosing All time in the
  // top bar still narrowed to a single day and the page looked empty.
  const { dayParam, isAll, label, setPreset } = useDateFilter()
  const dateParam = isAll ? '' : dayParam
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<string>('bank')
  const [reference, setReference] = useState<Record<string, string>>({})
  const [saved, setSaved] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null)

  // Releasing is VND Full. Showing the button to somebody who will get a 403 is
  // the "Close day" mistake: a control that looks available and never works
  // makes the operator doubt the data, not the button.
  const mayRelease = user?.permissions.VND === 'full'

  const query = useQuery({
    queryKey: ['payables', dateParam],
    queryFn: () => api<{ payables: Payable[] }>(`/api/v1/payables?date=${dateParam}`),
  })
  const rows = query.data?.payables ?? []

  const release = useMutation({
    mutationFn: (p: Payable) =>
      api<{ amount: string }>(`/api/v1/purchases/${p.purchaseId}/release-payment`, {
        body: { mode, reference: (reference[p.purchaseId] ?? '').trim() },
      }),
    onError: (e, p) =>
      setRowError({
        id: p.purchaseId,
        message: e instanceof Error ? e.message : 'The payment could not be released',
      }),
    onSuccess: (res, p) => {
      setRowError(null)
      setSaved(`${formatINR(res.amount)} released to ${p.vendorName}.`)
      void queryClient.invalidateQueries()
    },
  })

  const totalDue = rows.reduce((sum, r) => sum + Number(r.due), 0)

  return (
    <>
      <KhataNav />

      <div className="toolbar">
        <span className="muted" style={{ fontSize: 13 }}>
          Paying in
        </span>
        {MODES.map((m) => (
          <button
            key={m}
            className={mode === m ? 'btn-primary' : 'btn-secondary'}
            type="button"
            style={{ padding: '3px 10px', fontSize: 12 }}
            onClick={() => setMode(m)}
          >
            {m}
          </button>
        ))}
        <span className="toolbar-spacer" />
        <span className="chip">{formatINR(String(totalDue))} outstanding</span>
      </div>

      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        Goods that have passed the gate and are not yet paid for. The amount is what actually
        arrived, at the rate it was bought — not what the purchase claimed. A delivery with an
        open problem cannot be paid until the problem is decided, because paying would answer
        by accident a question somebody is still asking.
      </p>

      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}
      {saved && <div className="alert-success">{saved}</div>}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Vendor</th>
              <th className="num">Arrived, valued</th>
              <th className="num">Paid</th>
              <th className="num">Due</th>
              <th>Reference</th>
              <th style={{ width: 150 }} aria-label="Action" />
            </tr>
          </thead>
          <tbody>
            {query.isPending && (
              <tr>
                <td colSpan={7} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {!query.isPending && rows.length === 0 && (
              <tr>
                {/* An empty screen has to say WHY it is empty. Read against one
                    day, this table is blank on any day nothing happened to
                    arrive — which looks identical to owing nobody anything. */}
                <td colSpan={7} className="muted">
                  {isAll ? (
                    'Nothing is awaiting payment.'
                  ) : (
                    <>
                      Nothing that arrived on {label.toLowerCase()} is still unpaid. Money owed is
                      not tied to a day —{' '}
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ padding: '2px 8px', fontSize: 12 }}
                        onClick={() => setPreset('all')}
                      >
                        show all dates
                      </button>
                    </>
                  )}
                </td>
              </tr>
            )}
            {rows.map((p) => (
              <tr key={p.purchaseId}>
                <td className="muted">{p.fulfilmentDate}</td>
                <td>
                  <Link to={`/khata/vendors/${p.vendorId}`}>{p.vendorName}</Link>
                  {p.linesAwaiting > 0 && (
                    /* Not a block — just the truth about the figure: only part
                       of this purchase has turned up so far. */
                    <div className="muted" style={{ fontSize: 12 }}>
                      {p.linesAwaiting} line{p.linesAwaiting === 1 ? '' : 's'} still to arrive
                    </div>
                  )}
                </td>
                <td className="num">{formatINR(p.receivedValue)}</td>
                <td className="num">{Number(p.paid) > 0 ? formatINR(p.paid) : <span className="muted">—</span>}</td>
                <td className="num">
                  <strong>{formatINR(p.due)}</strong>
                </td>
                <td>
                  <input
                    className="input"
                    style={{ minWidth: 140 }}
                    placeholder="UTR / cheque no."
                    value={reference[p.purchaseId] ?? ''}
                    onChange={(e) => setReference({ ...reference, [p.purchaseId]: e.target.value })}
                    aria-label={`Payment reference for ${p.vendorName}`}
                    disabled={!p.releasable}
                  />
                </td>
                <td>
                  {!p.releasable ? (
                    <span className="muted" style={{ fontSize: 12 }}>
                      {p.blockedBecause}
                      {p.openTickets > 0 && (
                        <>
                          {' '}
                          <Link to="/reports/goods-in-tickets">Decide it →</Link>
                        </>
                      )}
                    </span>
                  ) : mayRelease ? (
                    <button
                      className="btn-primary"
                      type="button"
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      disabled={release.isPending}
                      onClick={() => release.mutate(p)}
                    >
                      {release.isPending ? 'Releasing…' : `Release ${formatINR(p.due)}`}
                    </button>
                  ) : (
                    <span className="muted" style={{ fontSize: 12 }}>
                      Only an Admin can release payment
                    </span>
                  )}
                  {rowError?.id === p.purchaseId && (
                    <div className="alert-error" style={{ marginTop: 6 }}>
                      {rowError.message}
                    </div>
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
