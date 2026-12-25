import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { LossReport } from '../../../lib/apiTypes'
import { downloadCsv } from '../../../lib/csv'
import { formatINR } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { ReportsNav } from '../components/ReportsNav'

export default function LossPage() {
  const { dayParam: date } = useDateFilter()

  const lossQuery = useQuery({
    queryKey: ['loss', date],
    queryFn: () => api<LossReport>(`/api/v1/loss?date=${date}`),
  })
  const loss = lossQuery.data
  const channels = loss?.channels ?? []

  function exportCsv() {
    downloadCsv(
      `loss_${date}.csv`,
      ['date', 'channel', 'item', 'damage_loss', 'not_sent_value'],
      channels.map((c) => [date, c.channel, c.nameEn ?? '', c.damageLoss, c.notSentValue]),
    )
  }

  return (
    <>
      <ReportsNav />

      <div className="toolbar">
        <span className="toolbar-spacer" />
        {loss?.status && (
          <span
            className={loss.status === 'final' ? 'pill pill-green' : 'pill pill-amber'}
            title={loss.status === 'final'
              ? 'All RTV windows elapsed — the loss is final'
              : 'An RTV window is still open — later returns can still change this'}
          >
            {loss.status === 'final' ? 'Final' : 'Provisional'}
          </span>
        )}
        {loss &&
          (loss.closed ? (
            <span className="pill pill-green">Day closed</span>
          ) : (
            <span className="pill pill-amber">Day open</span>
          ))}
        <button
          className="btn-secondary"
          type="button"
          onClick={exportCsv}
          disabled={channels.length === 0}
        >
          Download CSV
        </button>
      </div>

      {lossQuery.error instanceof Error && (
        <div className="alert-error">{lossQuery.error.message}</div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Channel</th>
              <th>Item</th>
              <th className="num">Damage loss</th>
              <th className="num">Not-sent value</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {lossQuery.isPending && (
              <tr>
                <td colSpan={5} className="muted">Loading…</td>
              </tr>
            )}
            {!lossQuery.isPending && channels.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">No loss recorded for this date — a clean day.</td>
              </tr>
            )}
            {channels.map((c) => (
              <tr key={`${c.channel}-${c.nameEn ?? ''}`}>
                <td>
                  <span className="chip">{c.channel}</span>
                </td>
                <td>{c.nameEn ?? '—'}</td>
                <td className="num">{formatINR(c.damageLoss)}</td>
                <td className="num">{formatINR(c.notSentValue)}</td>
                <td className="num" style={{ fontWeight: 600 }}>
                  {formatINR(Number(c.damageLoss) + Number(c.notSentValue))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="helper-text" style={{ marginTop: 8 }}>
        The day is closed and reopened from Returns &amp; loss — this view is read-only.
      </p>
    </>
  )
}
