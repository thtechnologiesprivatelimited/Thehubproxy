import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import { useDateFilter } from '../../../lib/dateFilter'

/**
 * The day told in times rather than quantities.
 *
 * The dashboard's pipeline answers how much — ordered, bought, graded, packed,
 * dispatched. It has never carried a single timestamp, so it cannot answer the
 * question somebody actually asks at 9am, which is whether the morning is
 * running late and where it stopped.
 *
 * Nothing here is estimated. A stage that has not started shows a dash, because
 * "we did not measure this" is a true thing to say and a plausible-looking
 * fabricated time is not.
 */
type Stage = {
  key: string
  label: string
  startedAt: string | null
  endedAt: string | null
  minutes: number | null
  done: number
  total: number
}

type Trip = {
  dispatchId: string
  driverName: string
  vehicle: string
  departedAt: string | null
  returnedAt: string | null
  minutes: number | null
  stores: number
  stillOut: boolean
}

/** "06:12" — the clock time, which is what somebody comparing to now wants. */
function clock(ts: string | null): string {
  if (!ts) return '—'
  const d = new Date(ts.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return ts.slice(11, 16)
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function duration(mins: number | null): string {
  if (mins === null) return '—'
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  return `${h}h ${mins % 60}m`
}

export default function TodayProgressPage() {
  const { dayParam } = useDateFilter()
  const query = useQuery({
    queryKey: ['day-progress', dayParam],
    queryFn: () =>
      api<{ date: string; stages: Stage[]; trips: Trip[] }>(
        `/api/v1/analytics/day-progress?date=${dayParam}`,
      ),
  })
  const stages = query.data?.stages ?? []
  const trips = query.data?.trips ?? []

  return (
    <>
      <h2 className="section-title" style={{ marginTop: 4 }}>
        How the day ran
      </h2>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        When each stage started and finished on {dayParam}. A stage still in progress has no
        finish time — packing is only finished when the last work order is, not when the
        fastest packer goes home.
      </p>

      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}

      <div className="table-wrap" style={{ marginBottom: 24 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Stage</th>
              <th>Started</th>
              <th>Finished</th>
              <th className="num">Took</th>
              <th className="num">Done</th>
              <th>Progress</th>
            </tr>
          </thead>
          <tbody>
            {query.isPending && (
              <tr>
                <td colSpan={6} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {stages.map((s) => {
              const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0
              const running = s.startedAt !== null && s.endedAt === null
              return (
                <tr key={s.key}>
                  <td>
                    <strong>{s.label}</strong>
                  </td>
                  <td className="muted">{clock(s.startedAt)}</td>
                  <td>
                    {running ? (
                      <span className="pill pill-amber">still going</span>
                    ) : (
                      <span className="muted">{clock(s.endedAt)}</span>
                    )}
                  </td>
                  <td className="num">{duration(s.minutes)}</td>
                  <td className="num">
                    {s.total > 0 ? (
                      `${s.done} / ${s.total}`
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    {/* A bar rather than a number alone: the useful reading is
                        "goods-in is a quarter done at 9am", which is a shape. */}
                    <div
                      style={{
                        background: 'var(--bg-muted)',
                        borderRadius: 4,
                        height: 10,
                        width: 140,
                        overflow: 'hidden',
                      }}
                      role="img"
                      aria-label={`${pct}% complete`}
                    >
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: pct === 100 ? 'var(--brand)' : 'var(--warning, #8A5A00)',
                        }}
                      />
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <h2 className="section-title">Trips</h2>
      <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
        How long each van was out. A trip that has left and not come back shows as still out —
        which is the one worth looking at.
      </p>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Driver</th>
              <th>Vehicle</th>
              <th className="num">Stores</th>
              <th>Left</th>
              <th>Back</th>
              <th className="num">Took</th>
            </tr>
          </thead>
          <tbody>
            {!query.isPending && trips.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No trips went out on this date.
                </td>
              </tr>
            )}
            {trips.map((t) => (
              <tr key={t.dispatchId}>
                <td>{t.driverName || <span className="muted">—</span>}</td>
                <td className="muted">{t.vehicle || '—'}</td>
                <td className="num">{t.stores}</td>
                <td className="muted">{clock(t.departedAt)}</td>
                <td>
                  {t.stillOut ? (
                    <span className="pill pill-amber">still out</span>
                  ) : (
                    <span className="muted">{clock(t.returnedAt)}</span>
                  )}
                </td>
                <td className="num">{duration(t.minutes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
