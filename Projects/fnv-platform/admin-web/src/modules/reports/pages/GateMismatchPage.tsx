import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, apiForm } from '../../../lib/api'
import type { GateMismatchReport, StockInRow } from '../../../lib/apiTypes'
import { downloadCsv } from '../../../lib/csv'
import { formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { ReportsNav } from '../components/ReportsNav'
import { MediaViewer } from '../../../components/MediaViewer'

/**
 * Goods-in gate mismatches (developer request #6).
 *
 * The client's reason for the whole feature: "stops a buyer recording the full
 * list while buying less". This is where that shows up — every receipt where
 * the count at the gate disagreed with what was recorded, worst shortfall
 * first.
 *
 * Both names are on the row on purpose. A single short delivery is a bad day; a
 * run of them against one buyer is the thing worth acting on, and that only
 * reads as a pattern when you can see whose name repeats.
 */
export default function GateMismatchPage() {
  const { rangeParams, from, to, dayParam } = useDateFilter()
  const queryClient = useQueryClient()

  // The receipts still waiting for a check. Without this the gate could only be
  // completed from the mobile app by somebody who did NOT key the receipt — so
  // a warehouse where one person does the receiving had no way to clear the
  // queue at all, and the whole control just blocked stock from entering.
  const pending = useQuery({
    queryKey: ['stock-ins', dayParam],
    queryFn: () => api<{ stockIns: StockInRow[] }>(`/api/v1/stock-ins?date=${dayParam}`),
  })
  const waiting = (pending.data?.stockIns ?? []).filter((r) => !r.gated && r.status === 'draft')

  const [counted, setCounted] = useState<Record<string, string>>({})
  const [note, setNote] = useState<Record<string, string>>({})

  const gate = useMutation({
    mutationFn: async (r: StockInRow) => {
      const form = new FormData()
      form.append('verifiedQty', (counted[r.id] ?? r.qty).trim())
      form.append('note', (note[r.id] ?? '').trim())
      await apiForm(`/api/v1/stock-ins/${r.id}/gate`, form)
      // Confirming is the second half of the same act: the receipt only enters
      // stock once somebody has counted it.
      await api<{ ok: boolean }>(`/api/v1/stock-ins/${r.id}/confirm`, { body: {} })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stock-ins'] })
      void queryClient.invalidateQueries({ queryKey: ['gate-mismatches'] })
    },
  })

  const query = useQuery({
    queryKey: ['gate-mismatches', from, to],
    queryFn: () =>
      api<GateMismatchReport>(
        `/api/v1/stock-ins/gate-mismatches${rangeParams ? `?${rangeParams}` : ''}`,
      ),
  })
  const report = query.data
  const rows = report?.rows ?? []

  function exportCsv() {
    downloadCsv(
      `gate-mismatches_${from ?? 'all'}_${to ?? 'all'}.csv`,
      ['date', 'item', 'vendor', 'recorded', 'verified', 'difference', 'buyer', 'gated_by', 'note'],
      rows.map((r) => [
        r.fulfilmentDate,
        r.nameEn,
        r.vendorName,
        r.recordedQty,
        r.verifiedQty,
        r.difference,
        r.buyerName ?? '',
        r.gatedByName ?? '',
        r.note,
      ]),
    )
  }

  return (
    <>
      <ReportsNav />

      <div className="toolbar">
        <span className="toolbar-spacer" />
        <button
          className="btn-secondary"
          type="button"
          onClick={exportCsv}
          disabled={rows.length === 0}
        >
          Download CSV
        </button>
      </div>

      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}
      {gate.error instanceof Error && <div className="alert-error">{gate.error.message}</div>}

      <h2 className="section-title" style={{ marginTop: 4 }}>
        Waiting for a gate check{waiting.length > 0 ? ` · ${waiting.length}` : ''}
      </h2>
      <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
        Nothing enters stock until someone counts it. Enter what actually arrived — the
        counted figure is what goes into stock, and any difference is flagged below.
        Whoever recorded a receipt cannot verify it themselves.
      </p>
      <div className="table-wrap" style={{ marginBottom: 18 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Vendor</th>
              <th className="num">Recorded</th>
              <th className="num" style={{ width: 130 }}>Counted</th>
              <th>What you saw</th>
              <th style={{ width: 150 }} aria-label="Action" />
            </tr>
          </thead>
          <tbody>
            {pending.isPending && (
              <tr>
                <td colSpan={6} className="muted">Loading…</td>
              </tr>
            )}
            {!pending.isPending && waiting.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  Nothing waiting for {dayParam} — every receipt has been through the gate.
                </td>
              </tr>
            )}
            {waiting.map((r) => (
              <tr key={r.id}>
                <td>{r.nameEn}</td>
                <td className="muted">{r.vendorName}</td>
                <td className="num">{formatQty(r.qty)}</td>
                <td className="num">
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.001"
                    style={{ width: 110, textAlign: 'right' }}
                    placeholder={r.qty}
                    value={counted[r.id] ?? ''}
                    onChange={(e) => setCounted({ ...counted, [r.id]: e.target.value })}
                    aria-label={`Counted quantity for ${r.nameEn}`}
                  />
                </td>
                <td>
                  <input
                    className="input"
                    style={{ minWidth: 180 }}
                    placeholder="optional"
                    value={note[r.id] ?? ''}
                    onChange={(e) => setNote({ ...note, [r.id]: e.target.value })}
                    aria-label={`Note for ${r.nameEn}`}
                  />
                </td>
                <td>
                  {r.recordedByMe ? (
                    /* Hidden rather than disabled-with-a-403: this person keyed
                       the receipt, so the server will refuse them. */
                    <span className="muted" style={{ fontSize: 12 }}>
                      You recorded this
                    </span>
                  ) : (
                    <button
                      className="btn-primary"
                      type="button"
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      disabled={gate.isPending}
                      onClick={() => gate.mutate(r)}
                    >
                      {gate.isPending ? 'Saving…' : 'Verify & confirm'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="section-title">Counts that disagreed</h2>

      {report && (
        <div className="panel">
          <p className="panel-title" style={{ margin: 0 }}>
            {rows.length === 0 ? (
              <span className="pill pill-green">Every count matched</span>
            ) : (
              <span className="pill pill-red">
                {rows.length} receipt{rows.length === 1 ? '' : 's'} disagreed
              </span>
            )}
          </p>
          <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
            {rows.length === 0
              ? 'Every receipt that went through the goods-in gate matched what was recorded for it.'
              : `${report.shortRows} came in short of what was recorded and ${report.overRows} came in over. ` +
                'The quantity counted at the gate is what entered stock; the difference is what was claimed but not received.'}
          </p>
        </div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Item</th>
              <th>Vendor</th>
              <th className="num">Recorded</th>
              <th className="num">Counted</th>
              <th className="num">Difference</th>
              <th>Bought by</th>
              <th>Checked in by</th>
              <th>At the gate</th>
            </tr>
          </thead>
          <tbody>
            {query.isPending && (
              <tr>
                <td colSpan={9} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {!query.isPending && rows.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">
                  No mismatches in this period.
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const short = Number(r.difference) < 0
              return (
                <tr key={r.stockInId}>
                  <td className="muted">{r.fulfilmentDate}</td>
                  <td>{r.nameEn}</td>
                  <td className="muted">{r.vendorName}</td>
                  <td className="num">{formatQty(r.recordedQty)}</td>
                  <td className="num">{formatQty(r.verifiedQty)}</td>
                  <td className="num">
                    {/* Short is the case that matters; an overage is worth
                        seeing but is not somebody taking stock. */}
                    <span className={`pill ${short ? 'pill-red' : 'pill-amber'}`}>
                      {formatQty(r.difference)}
                    </span>
                  </td>
                  <td>{r.buyerName ?? <span className="muted">—</span>}</td>
                  <td>{r.gatedByName ?? <span className="muted">—</span>}</td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {r.hasProof && (
                        <MediaViewer
                          mediaId={r.stockInId}
                          kind="gate_proof"
                          label="View photo"
                          path={`/api/v1/stock-ins/${r.stockInId}/proof`}
                        />
                      )}
                      {r.note && (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {r.note}
                        </span>
                      )}
                      {!r.hasProof && !r.note && <span className="muted">—</span>}
                    </div>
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
