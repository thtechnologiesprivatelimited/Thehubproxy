import { Fragment, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import { formatQty } from '../../../lib/format'
import { MediaViewer } from '../../../components/MediaViewer'

/**
 * What arrived that disagreed with what was bought, and what the Admin does
 * about it.
 *
 * The gatekeeper records what physically happened and is never asked to judge
 * it — they mark the problem and move to the next pallet. This is the other
 * half: a different person, later, deciding the commercial consequence.
 *
 * The decision never touches the count. The gate is recorded once, because a
 * re-enterable one lets somebody verify 90, see the flag, and re-verify 100 to
 * clear it. What a decision can do is move stock back out and cancel the debt
 * (a rejection), or settle (an acceptance) — always as fresh compensating
 * entries, never by editing what was recorded.
 */
type Ticket = {
  id: string
  stockInId: string
  itemId: string
  nameEn: string
  vendorId: string
  vendorName: string
  fulfilmentDate: string
  kind: string
  expectedQty: string
  receivedQty: string
  damagedQty: string
  difference: string
  uom: string
  remarks: string
  raisedBy: string
  raisedAt: string
  status: string
  decision: string | null
  decisionNote: string
  decidedBy: string | null
  decidedAt: string | null
  photos: number
}

type Photo = { mediaId: string; filename: string; mime: string }

const KIND_LABEL: Record<string, string> = {
  shortage: 'Short',
  excess: 'Over',
  damaged: 'Damaged',
  wrong_item: 'Wrong item',
  quality: 'Poor quality',
  other: 'Other',
}

/**
 * Only two of the five move anything, and the descriptions say which — an Admin
 * choosing between them is deciding what happens to real stock and real money,
 * and "accept" versus "reject" is not self-explanatory at 6am.
 */
const DECISIONS: { value: string; label: string; hint: string }[] = [
  {
    value: 'accept_received',
    label: 'Accept what arrived',
    hint: 'Nothing moves. The stock is already in and the vendor is owed for exactly it.',
  },
  {
    value: 'accept_shortage',
    label: 'Accept the shortage',
    hint: 'Nothing moves. We were short, we keep what came, and we pay for what came.',
  },
  {
    value: 'reject_delivery',
    label: 'Reject the delivery',
    hint: 'The goods leave. Stock comes back out and the vendor is no longer owed for it.',
  },
  {
    value: 'return_goods',
    label: 'Return the goods',
    hint: 'The goods leave. Stock comes back out and the vendor is no longer owed for it.',
  },
  {
    value: 'request_replacement',
    label: 'Ask for a replacement',
    hint: 'Nothing moves now. The vendor is expected to send more; record that separately when it arrives.',
  },
]

export default function GoodsInTicketsPage() {
  const queryClient = useQueryClient()
  const [openOnly, setOpenOnly] = useState(true)
  const [deciding, setDeciding] = useState<string | null>(null)
  const [choice, setChoice] = useState<Record<string, string>>({})
  const [note, setNote] = useState<Record<string, string>>({})
  const [saved, setSaved] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null)

  const query = useQuery({
    queryKey: ['goods-in-tickets', openOnly],
    queryFn: () =>
      api<{ tickets: Ticket[] }>(`/api/v1/goods-in-tickets${openOnly ? '?status=open' : ''}`),
  })
  const tickets = query.data?.tickets ?? []

  const decide = useMutation({
    mutationFn: (t: Ticket) =>
      api<{ ok: boolean; stockReversed: string }>(`/api/v1/goods-in-tickets/${t.id}/decide`, {
        body: { decision: choice[t.id], note: (note[t.id] ?? '').trim() },
      }),
    onError: (e, t) =>
      setRowError({
        id: t.id,
        message: e instanceof Error ? e.message : 'The decision could not be saved',
      }),
    onSuccess: (res, t) => {
      setRowError(null)
      setDeciding(null)
      // Saying what moved matters: a rejection quietly removing 50 kg from
      // stock is the kind of thing an Admin should be told about while they
      // still remember choosing it.
      setSaved(
        Number(res.stockReversed) > 0
          ? `${t.nameEn} decided — ${formatQty(res.stockReversed)} ${t.uom} taken back out of stock and off the vendor's khata.`
          : `${t.nameEn} decided. Stock and khata are unchanged; they already matched what arrived.`,
      )
      void queryClient.invalidateQueries()
    },
  })

  return (
    <>
      <div className="toolbar">
        <label className="field" style={{ margin: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={openOnly}
              onChange={(e) => setOpenOnly(e.target.checked)}
            />
            Only what still needs a decision
          </span>
        </label>
      </div>

      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        Raised at the gate when what arrived disagreed with what was bought. The goods are
        already in stock — what waits here is the money. Accepting changes nothing, because
        the vendor was credited for what actually turned up; rejecting or returning takes the
        stock back out and cancels the debt.
      </p>

      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}
      {saved && <div className="alert-success">{saved}</div>}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Item</th>
              <th>Vendor</th>
              <th>Problem</th>
              <th className="num">Expected</th>
              <th className="num">Arrived</th>
              <th className="num">Damaged</th>
              <th className="num">Difference</th>
              <th>Raised by</th>
              <th style={{ width: 170 }} aria-label="Action" />
            </tr>
          </thead>
          <tbody>
            {query.isPending && (
              <tr>
                <td colSpan={10} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {!query.isPending && tickets.length === 0 && (
              <tr>
                <td colSpan={10} className="muted">
                  {openOnly
                    ? 'Nothing is waiting on a decision — every delivery matched, or has been settled.'
                    : 'No goods-in problems have been raised.'}
                </td>
              </tr>
            )}
            {tickets.map((t) => {
              const short = Number(t.difference) < 0
              const isOpen = t.status === 'open'
              return (
                <Fragment key={t.id}>
                  <tr>
                    <td className="muted">{t.fulfilmentDate}</td>
                    <td>{t.nameEn}</td>
                    <td className="muted">{t.vendorName}</td>
                    <td>
                      <span className={`pill ${isOpen ? 'pill-red' : 'pill-green'}`}>
                        {KIND_LABEL[t.kind] ?? t.kind}
                      </span>
                    </td>
                    <td className="num">
                      {formatQty(t.expectedQty)} {t.uom}
                    </td>
                    <td className="num">{formatQty(t.receivedQty)}</td>
                    <td className="num">
                      {Number(t.damagedQty) > 0 ? formatQty(t.damagedQty) : <span className="muted">—</span>}
                    </td>
                    <td className="num">
                      <span className={`pill ${short ? 'pill-red' : 'pill-amber'}`}>
                        {formatQty(t.difference)}
                      </span>
                    </td>
                    <td className="muted">{t.raisedBy || '—'}</td>
                    <td>
                      {isOpen ? (
                        <button
                          className="btn-primary"
                          type="button"
                          style={{ padding: '3px 10px', fontSize: 12 }}
                          onClick={() => {
                            setRowError(null)
                            setDeciding(deciding === t.id ? null : t.id)
                          }}
                        >
                          {deciding === t.id ? 'Close' : 'Decide'}
                        </button>
                      ) : (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {DECISIONS.find((d) => d.value === t.decision)?.label ?? t.decision}
                          {t.decidedBy ? ` · ${t.decidedBy}` : ''}
                        </span>
                      )}
                    </td>
                  </tr>

                  {(t.remarks || t.photos > 0) && (
                    <tr>
                      <td colSpan={10} style={{ paddingTop: 0 }}>
                        <div
                          style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}
                        >
                          {t.remarks && (
                            <span className="muted" style={{ fontSize: 13 }}>
                              “{t.remarks}”
                            </span>
                          )}
                          {t.photos > 0 && <TicketPhotos ticketId={t.id} count={t.photos} />}
                        </div>
                      </td>
                    </tr>
                  )}

                  {deciding === t.id && (
                    <tr>
                      <td colSpan={10} style={{ background: 'var(--bg-muted)' }}>
                        {rowError?.id === t.id && (
                          <div className="alert-error" style={{ marginBottom: 8 }}>
                            {rowError.message}
                          </div>
                        )}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {DECISIONS.map((d) => (
                            <label
                              key={d.value}
                              style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
                            >
                              <input
                                type="radio"
                                name={`decision-${t.id}`}
                                checked={choice[t.id] === d.value}
                                onChange={() => setChoice({ ...choice, [t.id]: d.value })}
                                style={{ marginTop: 3 }}
                              />
                              <span>
                                <strong>{d.label}</strong>
                                <div className="muted" style={{ fontSize: 12 }}>
                                  {d.hint}
                                </div>
                              </span>
                            </label>
                          ))}
                        </div>
                        <label className="field" style={{ maxWidth: 460, marginTop: 10 }}>
                          Note (what you agreed with the vendor)
                          <input
                            className="input"
                            value={note[t.id] ?? ''}
                            onChange={(e) => setNote({ ...note, [t.id]: e.target.value })}
                            placeholder="optional, but it is what anyone reading this later will have"
                          />
                        </label>
                        <button
                          className="btn-primary"
                          type="button"
                          style={{ marginTop: 8 }}
                          disabled={!choice[t.id] || decide.isPending}
                          onClick={() => decide.mutate(t)}
                        >
                          {decide.isPending ? 'Saving…' : 'Record this decision'}
                        </button>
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

/** The gatekeeper's photographs, so the Admin can look before deciding. */
function TicketPhotos({ ticketId, count }: { ticketId: string; count: number }) {
  const [open, setOpen] = useState(false)
  const query = useQuery({
    queryKey: ['goods-in-tickets', ticketId, 'photos'],
    enabled: open,
    queryFn: () => api<{ photos: Photo[] }>(`/api/v1/goods-in-tickets/${ticketId}/photos`),
  })
  if (!open) {
    return (
      <button
        className="btn-secondary"
        type="button"
        style={{ padding: '2px 8px', fontSize: 12 }}
        onClick={() => setOpen(true)}
      >
        {count} photo{count === 1 ? '' : 's'}
      </button>
    )
  }
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {(query.data?.photos ?? []).map((p, i) => (
        <MediaViewer
          key={p.mediaId}
          mediaId={p.mediaId}
          kind="gate_proof"
          label={`Photo ${i + 1}`}
          path={`/api/v1/goods-in-tickets/${ticketId}/photos/${p.mediaId}`}
        />
      ))}
      {query.isPending && <span className="muted">Loading…</span>}
    </div>
  )
}
