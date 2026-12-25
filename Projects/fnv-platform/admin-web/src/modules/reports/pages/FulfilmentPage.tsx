import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { FulfilmentReport } from '../../../lib/apiTypes'
import { downloadCsv } from '../../../lib/csv'
import { formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { ReportsNav } from '../components/ReportsNav'

/**
 * The day-close fulfilment report (developer request #12).
 *
 * At close the Admin needs one answer: was every order served? The arithmetic
 * already existed in the fill-rate report, but spread across a table nobody
 * opens at close time and with no verdict — "is the day complete?" was a
 * question you answered by reading rows and doing the subtraction yourself.
 *
 * So this is the same arithmetic with the two things it lacked: a per-row
 * shortfall, and a Complete / Incomplete verdict for the day as a whole.
 * Worst rows first, because the point of the report is what went wrong.
 */
export default function FulfilmentPage() {
  const { dayParam } = useDateFilter()

  const query = useQuery({
    queryKey: ['fulfilment', dayParam],
    queryFn: () => api<FulfilmentReport>(`/api/v1/days/${dayParam}/fulfilment`),
  })
  const report = query.data
  const rows = report?.rows ?? []
  const complete = report?.status === 'complete'
  const nothingOrdered = report?.status === 'nothing_ordered'

  function exportCsv() {
    downloadCsv(
      `fulfilment_${dayParam}.csv`,
      ['channel', 'store', 'item', 'uom', 'ordered', 'delivered', 'shortfall', 'fill_pct'],
      rows.map((r) => [
        r.channel,
        r.storeCode,
        r.nameEn,
        r.uom,
        r.ordered,
        r.delivered,
        r.shortfall,
        r.fillPct,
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

      {report && (
        <div className="panel">
          <p className="panel-title" style={{ margin: 0 }}>
            <span
              className={`pill ${nothingOrdered ? 'pill-brand' : complete ? 'pill-green' : 'pill-red'}`}
            >
              {nothingOrdered ? 'Nothing ordered' : complete ? 'Complete' : 'Incomplete'}
            </span>{' '}
            {dayParam}
          </p>
          <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
            {nothingOrdered
              ? 'No indent demand landed for this date, so there is nothing to fulfil. Check the date if you expected orders.'
              : complete
                ? `Every ordered line was delivered in full across ${report.totalRows} item/store rows.`
                : `${report.shortRows} of ${report.totalRows} item/store rows fell short.`}
            {report.openQuarantine > 0 && (
              <>
                {' '}
                {report.openQuarantine} imported line
                {report.openQuarantine === 1 ? '' : 's'} {report.openQuarantine === 1 ? 'is' : 'are'}{' '}
                still unmapped, so that demand was never ordered — it is not counted in the rows
                below.
              </>
            )}
            {!report.dayClosed && ' The day is not closed yet, so these figures can still move.'}
          </p>
          {Object.keys(report.shortByChannel).length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
              {Object.entries(report.shortByChannel).map(([channel, n]) => (
                <span key={channel} className="chip">
                  {channel}: {n} short
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Channel</th>
              <th>Store</th>
              <th>Item</th>
              <th className="num">Ordered</th>
              <th className="num">Delivered</th>
              <th className="num">Short by</th>
              <th className="num">Fill rate</th>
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
                <td colSpan={7} className="muted">
                  Nothing was ordered for {dayParam}.
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const short = Number(r.shortfall) > 0
              return (
                <tr key={`${r.channel}/${r.storeCode}/${r.itemId}`}>
                  <td>{r.channel}</td>
                  <td className="muted">{r.storeCode}</td>
                  <td>{r.nameEn}</td>
                  <td className="num">
                    {formatQty(r.ordered)} {r.uom}
                  </td>
                  <td className="num">{formatQty(r.delivered)}</td>
                  {/* Only the shortfall is coloured. Colouring the fill rate too
                      would put two reds on one row for one fact. */}
                  <td className="num">
                    {short ? (
                      <span className="pill pill-red">{formatQty(r.shortfall)}</span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="num">{r.fillPct}%</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
