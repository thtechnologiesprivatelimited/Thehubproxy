import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../../../lib/api'
import type {
  DayPipeline,
  ExpiringDriver,
  OutstandingRow,
  PipelineStage,
  PurchaseProgressRow,
  RequirementItem,
} from '../../../lib/apiTypes'
import { formatDate, formatINR, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'

/**
 * The day at a glance, entirely from live queries.
 *
 * The warehouse runs one pipeline a day — ordered, bought, graded, packed,
 * dispatched — and the only question worth answering at a glance is where it
 * has stalled. So the stages lead, drawn to scale against what was ordered:
 * the shape of the bars IS the answer, before anyone reads a number.
 *
 * Every figure comes from the same endpoints the detail screens use, so a
 * number here and the number on the screen it links to cannot disagree.
 */

function sum(values: (string | null | undefined)[]): number {
  return values.reduce<number>((total, v) => total + (Number(v) || 0), 0)
}

/** Stage colours run cool→warm along the pipeline so progress reads left to right. */
const STAGE_TONE: Record<PipelineStage['key'], string> = {
  ordered: 'var(--text-secondary, #5A625F)',
  bought: '#1B5E9E',
  graded: '#7A5AA6',
  packed: '#B5761F',
  dispatched: 'var(--brand, #0F6E56)',
}

/**
 * Where the day is stuck: the largest fall between consecutive stages. That
 * gap is the work queued at the later stage, which is exactly the thing a
 * supervisor can act on. Buying MORE than was ordered is normal (buffer), so
 * negative gaps are clamped rather than reported as progress.
 */
function bottleneck(stages: PipelineStage[]): { stage: PipelineStage; gap: number } | null {
  let worst: { stage: PipelineStage; gap: number } | null = null
  for (let i = 1; i < stages.length; i++) {
    const gap = Math.max(Number(stages[i - 1].qty) - Number(stages[i].qty), 0)
    if (gap > 0 && (!worst || gap > worst.gap)) worst = { stage: stages[i], gap }
  }
  return worst
}

interface MetricProps {
  label: string
  value: string
  sub: string
  to?: string
  pending?: boolean
}

function Metric({ label, value, sub, to, pending }: MetricProps) {
  const body = (
    <>
      <p className="metric-label">{label}</p>
      <p className="metric-value">{pending ? '—' : value}</p>
      <p className="metric-sub">{pending ? 'loading…' : sub}</p>
    </>
  )
  if (!to) return <div className="metric-card">{body}</div>
  return (
    <Link className="metric-card" to={to} style={{ textDecoration: 'none', color: 'inherit' }}>
      {body}
    </Link>
  )
}

export default function DashboardPage() {
  // The day comes from the app-wide date filter in the top bar, so the
  // dashboard moves in lock-step with every other screen.
  const { dayParam: date } = useDateFilter()

  const pipeline = useQuery({
    queryKey: ['day-pipeline', date],
    queryFn: () => api<DayPipeline>(`/api/v1/analytics/day-pipeline?date=${date}`),
  })
  const requirement = useQuery({
    queryKey: ['requirements', date],
    queryFn: () =>
      api<{ items: RequirementItem[]; openQuarantine: number }>(
        `/api/v1/requirements?date=${date}`,
      ),
  })
  const progress = useQuery({
    queryKey: ['purchase-progress', date],
    queryFn: () =>
      api<{ progress: PurchaseProgressRow[] }>(`/api/v1/purchases/progress?date=${date}`),
  })
  const khata = useQuery({
    queryKey: ['khata-outstanding'],
    queryFn: () => api<{ outstanding: OutstandingRow[] }>('/api/v1/khata/outstanding'),
  })
  // Supplementary and permission-gated (DSP): if it fails, the card just
  // stays hidden rather than surfacing an error on the dashboard.
  const licences = useQuery({
    queryKey: ['drivers-expiring'],
    queryFn: () => api<{ drivers: ExpiringDriver[] }>('/api/v1/drivers/expiring'),
    retry: false,
  })

  const stages = pipeline.data?.stages ?? []
  const items = requirement.data?.items ?? []
  const openQuarantine = requirement.data?.openQuarantine ?? 0
  const rows = progress.data?.progress ?? []
  const vendors = khata.data?.outstanding ?? []
  const expiringLicences = licences.data?.drivers ?? []

  // Say "kg" when every item really is kg, and fall back to the neutral
  // "units" only when the day genuinely mixes bases — a summed total across
  // kg and pack counts has no single unit and must not claim one.
  const bases = new Set(items.map((i) => i.baseUom))
  const unit = bases.size === 1 ? [...bases][0] : 'units'

  const ordered = Number(stages.find((s) => s.key === 'ordered')?.qty ?? 0)
  const bought = Number(stages.find((s) => s.key === 'bought')?.qty ?? 0)
  const money = pipeline.data?.money ?? { spend: '0', wasteValue: '0', stockValue: '0' }
  const worstVendor = pipeline.data?.worstWasteVendor
  const stuck = bottleneck(stages)
  const rejected = Number(pipeline.data?.rejected ?? 0)

  const owed = sum(vendors.map((v) => v.balance))
  const owedTo = vendors.filter((v) => Number(v.balance) > 0).length

  // Worst-covered first: the buyer's attention belongs on what is still short.
  const shortFirst = [...rows]
    .filter((r) => Number(r.required) > 0)
    .sort((a, b) => Number(b.remaining) - Number(a.remaining))
  const stillToBuy = shortFirst.filter((r) => Number(r.remaining) > 0).length

  const anyError = [pipeline, requirement, progress, khata].find((q) => q.error instanceof Error)

  return (
    <>
      {anyError?.error instanceof Error && (
        <div className="alert-error">{anyError.error.message}</div>
      )}

      <h2 className="section-title">Today&rsquo;s pipeline · {formatDate(date)}</h2>

      {pipeline.isPending && <p className="muted">Loading…</p>}

      {!pipeline.isPending && ordered === 0 && (
        <div className="placeholder">
          <h2>Nothing ordered for this date</h2>
          <p>
            Import an order file for {formatDate(date)} from{' '}
            <Link to="/orders/import">Orders &amp; imports</Link>, then generate the buying list.
          </p>
        </div>
      )}

      {ordered > 0 && (
        <>
          <div className="panel">
            {stages.map((s) => {
              const qty = Number(s.qty)
              const width = ordered > 0 ? Math.min((100 * qty) / ordered, 100) : 0
              return (
                <div
                  key={s.key}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}
                >
                  <span style={{ width: 92, fontWeight: 600, fontSize: 14 }}>{s.label}</span>
                  <span
                    className="num"
                    style={{ width: 108, textAlign: 'right', whiteSpace: 'nowrap' }}
                  >
                    {formatQty(s.qty)} {unit}
                  </span>
                  <span
                    aria-hidden
                    style={{
                      flex: 1,
                      height: 14,
                      borderRadius: 7,
                      background: 'var(--bg-muted, #EFF2F1)',
                      overflow: 'hidden',
                    }}
                  >
                    <span
                      style={{
                        display: 'block',
                        width: `${width}%`,
                        height: '100%',
                        background: STAGE_TONE[s.key],
                        transition: 'width .3s',
                      }}
                    />
                  </span>
                  <span style={{ width: 52, textAlign: 'right', fontSize: 13 }} className="muted">
                    {s.pct === null ? '—' : `${s.pct}%`}
                  </span>
                </div>
              )
            })}
          </div>

          {stuck && (
            <div className="alert-warn" style={{ marginTop: -4 }}>
              Held up before <strong>{stuck.stage.label.toLowerCase()}</strong> —{' '}
              {formatQty(stuck.gap)} {unit} still to move.{' '}
              {stuck.stage.key === 'bought' && <Link to="/purchase">Buying list →</Link>}
              {stuck.stage.key === 'graded' && <Link to="/grading">Grading →</Link>}
              {stuck.stage.key === 'packed' && <Link to="/packing">Packing board →</Link>}
              {stuck.stage.key === 'dispatched' && <Link to="/dispatch">Dispatch →</Link>}
            </div>
          )}
        </>
      )}

      {openQuarantine > 0 && (
        <div className="alert-warn">
          {openQuarantine} imported row{openQuarantine === 1 ? '' : 's'} could not be matched to an
          item and {openQuarantine === 1 ? 'is' : 'are'} excluded from this day&rsquo;s demand.{' '}
          <Link to="/orders/quarantine">Resolve them →</Link>
        </div>
      )}

      {expiringLicences.length > 0 && (
        <div className="alert-warn">
          {expiringLicences.length} driver licence{expiringLicences.length === 1 ? '' : 's'} due to
          expire —{' '}
          {expiringLicences
            .slice(0, 3)
            .map((d) => `${d.name} (${d.daysLeft <= 0 ? 'expired' : `${d.daysLeft}d left`})`)
            .join(', ')}
          {expiringLicences.length > 3 ? `, +${expiringLicences.length - 3} more` : ''}.{' '}
          <Link to="/dispatch/drivers">Renew licences →</Link>
        </div>
      )}

      <div className="metric-grid">
        <Metric
          label="Spent at mandi"
          value={formatINR(money.spend)}
          sub={
            Number(money.spend) > 0
              ? `${formatQty(bought)} ${unit} bought today`
              : 'no purchases recorded yet'
          }
          to="/purchase"
          pending={pipeline.isPending}
        />
        <Metric
          label="Wasted"
          value={formatINR(money.wasteValue)}
          sub={
            rejected > 0
              ? `${formatQty(rejected)} ${unit} rejected` +
                (worstVendor ? ` · worst: ${worstVendor.name}` : '')
              : 'nothing rejected today'
          }
          to="/grading"
          pending={pipeline.isPending}
        />
        <Metric
          label="Stock on hand"
          value={formatINR(money.stockValue)}
          sub="capital sitting in the building"
          to="/stock"
          pending={pipeline.isPending}
        />
        <Metric
          label="Khata outstanding"
          value={formatINR(owed)}
          sub={`owed to ${owedTo} vendor${owedTo === 1 ? '' : 's'}`}
          to="/khata"
          pending={khata.isPending}
        />
      </div>

      {worstVendor && Number(worstVendor.value) > 0 && (
        <p className="helper-text" style={{ marginTop: -6 }}>
          Most of today&rsquo;s waste came from <strong>{worstVendor.name}</strong> (
          {formatINR(worstVendor.value)}). <Link to="/reports">Vendor quality →</Link>
        </p>
      )}

      <h2 className="section-title">
        Least covered{stillToBuy > 0 ? ` · ${stillToBuy} still to buy` : ''}
      </h2>
      {progress.isPending && <p className="muted">Loading…</p>}
      {!progress.isPending && shortFirst.length === 0 && (
        <div className="placeholder">
          <h2>Nothing to buy</h2>
          <p>Generate the buying list from the purchase screen once orders are imported.</p>
        </div>
      )}
      {shortFirst.length > 0 && (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Required</th>
                  <th className="num">Bought</th>
                  <th className="num">Remaining</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {shortFirst.slice(0, 10).map((row) => {
                  const req = Number(row.required)
                  const got = Number(row.purchased)
                  const pct = req > 0 ? (100 * got) / req : 0
                  const done = Number(row.remaining) <= 0
                  return (
                    <tr key={row.itemId}>
                      <td>
                        {row.nameEn}
                        {row.nameHi && <span className="muted"> · {row.nameHi}</span>}
                      </td>
                      <td className="num">{formatQty(row.required)}</td>
                      <td className="num">{formatQty(row.purchased)}</td>
                      <td className="num">
                        {done ? <span className="muted">—</span> : formatQty(row.remaining)}
                      </td>
                      <td>
                        {done ? (
                          <span className="pill pill-green">Complete</span>
                        ) : got === 0 ? (
                          <span className="pill pill-amber">Not started</span>
                        ) : pct >= 80 ? (
                          <span className="pill pill-brand">On track</span>
                        ) : (
                          <span className="pill pill-amber">Short</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="helper-text">
            The {Math.min(shortFirst.length, 10)} least-covered of {shortFirst.length} items.{' '}
            <Link to="/purchase">Full buying list →</Link>
          </p>
        </>
      )}
    </>
  )
}
