import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { apiForm } from '../../../lib/api'
import { formatINR, formatQty } from '../../../lib/format'

/** One reconciled line: what the marketplace ordered vs accepted vs what we sent. */
interface ReconItem {
  code: string
  itemName: string
  category: string
  ordered: number
  sent: number
  accepted: number
  unfulfilled: number
  returned: number
  fillRate: number
  landingRate: number
  revenue: number
  cost: number
  profit: number
  gmvLoss: number
  matched: boolean
}
interface Bucket {
  label: string
  ordered: number
  accepted: number
  returned: number
  revenue: number
  cost: number
  profit: number
  gmvLoss: number
}
interface Totals {
  ordered: number
  accepted: number
  unfulfilled: number
  returned: number
  fillRate: number
  revenue: number
  cost: number
  profit: number
  gmvLoss: number
}
interface ReconResult {
  totals: Totals
  byCategory: Bucket[]
  items: ReconItem[]
}

/**
 * Reports → Reconcile. Upload the marketplace GRN (Blinkit / Flipkart) and,
 * optionally, our own dispatch export, and turn the two into an insight: how
 * much we could not fulfil, how much came back, and the real profit after cost.
 */
export default function ReconcilePage() {
  const grnRef = useRef<HTMLInputElement>(null)
  const dispatchRef = useRef<HTMLInputElement>(null)
  const [grnName, setGrnName] = useState('')
  const [dispatchName, setDispatchName] = useState('')

  const run = useMutation<ReconResult, Error, void>({
    mutationFn: async () => {
      const grn = grnRef.current?.files?.[0]
      if (!grn) throw new Error('Choose the marketplace GRN file first')
      const form = new FormData()
      form.append('grn', grn)
      const disp = dispatchRef.current?.files?.[0]
      if (disp) form.append('dispatch', disp)
      return apiForm<ReconResult>('/api/v1/reports/reconcile', form)
    },
  })
  const result = run.data

  return (
    <>
      <div className="title-row">
        <h2 className="page-title">Reconcile</h2>
        <span className="muted">Marketplace GRN vs our dispatch — fulfilment, returns and P&amp;L</span>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <div className="upload-grid">
          <label className="upload-slot">
            <span className="upload-label">
              Marketplace GRN <span className="req">required</span>
            </span>
            <input
              ref={grnRef}
              type="file"
              accept=".xlsx,.xls"
              onChange={(e) => setGrnName(e.target.files?.[0]?.name ?? '')}
            />
            <span className="muted">{grnName || 'Blinkit / Flipkart GRN report (.xlsx)'}</span>
          </label>
          <label className="upload-slot">
            <span className="upload-label">
              Our dispatch report <span className="opt">optional</span>
            </span>
            <input
              ref={dispatchRef}
              type="file"
              accept=".xlsx,.xls"
              onChange={(e) => setDispatchName(e.target.files?.[0]?.name ?? '')}
            />
            <span className="muted">{dispatchName || 'Adds the "returned" figure'}</span>
          </label>
          <button
            className="btn-primary"
            type="button"
            style={{ alignSelf: 'end' }}
            disabled={run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending ? 'Reconciling…' : 'Reconcile'}
          </button>
        </div>
        {run.error && <div className="alert-error" style={{ marginTop: 10 }}>{run.error.message}</div>}
      </div>

      {result && <ReconResultView result={result} />}

      <style>{styles}</style>
    </>
  )
}

function ReconResultView({ result }: { result: ReconResult }) {
  const t = result.totals
  const profitTone = t.profit >= 0 ? 'pos' : 'neg'
  return (
    <>
      <div className="kpi-grid">
        <Kpi label="Ordered" value={formatQty(t.ordered)} sub="marketplace PO" />
        <Kpi label="Accepted" value={formatQty(t.accepted)} sub="on GRN" tone="pos" />
        <Kpi label="Unfulfilled" value={formatQty(t.unfulfilled)} sub="ordered − accepted" tone="neg" />
        <Kpi label="Returned" value={formatQty(t.returned)} sub="sent − accepted" tone="neg" />
        <Kpi label="Fill rate" value={`${t.fillRate.toFixed(1)}%`} sub="accepted / ordered" />
        <Kpi label="Revenue" value={formatINR(t.revenue)} sub="accepted × landing rate" />
        <Kpi label="Cost" value={formatINR(t.cost)} sub="buy + pack + labour + transit" />
        <Kpi label="Profit" value={formatINR(t.profit)} sub={profitTone === 'pos' ? 'net margin' : 'net loss'} tone={profitTone} />
        <Kpi label="GMV loss" value={formatINR(t.gmvLoss)} sub="marketplace shortfall" tone="neg" />
      </div>

      <div className="chart-row">
        <div className="card chart-card">
          <h3 className="chart-title">Fill rate</h3>
          <Donut pct={t.fillRate} />
        </div>
        <div className="card chart-card wide">
          <h3 className="chart-title">Profit by category</h3>
          <CategoryBars buckets={result.byCategory} />
        </div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <h3 className="chart-title" style={{ padding: '10px 14px 0' }}>By item</h3>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Item</th>
                <th>Category</th>
                <th className="num">Ordered</th>
                <th className="num">Accepted</th>
                <th className="num">Unfulfilled</th>
                <th className="num">Returned</th>
                <th className="num">Fill %</th>
                <th className="num">Revenue</th>
                <th className="num">Cost</th>
                <th className="num">Profit</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((it) => (
                <tr key={it.code}>
                  <td className="muted">{it.code}</td>
                  <td>
                    {it.itemName}
                    {!it.matched && <span className="pill pill-amber" style={{ marginLeft: 6 }}>unmatched</span>}
                  </td>
                  <td className="muted">{it.category || '—'}</td>
                  <td className="num">{formatQty(it.ordered)}</td>
                  <td className="num">{formatQty(it.accepted)}</td>
                  <td className="num" style={{ color: it.unfulfilled > 0 ? 'var(--danger, #c0392b)' : undefined }}>
                    {formatQty(it.unfulfilled)}
                  </td>
                  <td className="num" style={{ color: it.returned > 0 ? 'var(--danger, #c0392b)' : undefined }}>
                    {formatQty(it.returned)}
                  </td>
                  <td className="num">{it.fillRate.toFixed(0)}%</td>
                  <td className="num">{formatINR(it.revenue)}</td>
                  <td className="num">{formatINR(it.cost)}</td>
                  <td className="num" style={{ fontWeight: 600, color: it.profit >= 0 ? 'var(--success, #1e7e34)' : 'var(--danger, #c0392b)' }}>
                    {formatINR(it.profit)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'pos' | 'neg' }) {
  return (
    <div className={'kpi' + (tone ? ' kpi-' + tone : '')}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  )
}

/** A single-value donut for the overall fill rate. Pure inline SVG. */
function Donut({ pct }: { pct: number }) {
  const r = 54
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, pct))
  const dash = (clamped / 100) * c
  const color = clamped >= 95 ? '#1e7e34' : clamped >= 80 ? '#d68910' : '#c0392b'
  return (
    <div className="donut-wrap">
      <svg viewBox="0 0 140 140" width="150" height="150">
        <circle cx="70" cy="70" r={r} fill="none" stroke="var(--border, #e5e7eb)" strokeWidth="16" />
        <circle
          cx="70"
          cy="70"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="16"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${c - dash}`}
          transform="rotate(-90 70 70)"
        />
        <text x="70" y="66" textAnchor="middle" fontSize="26" fontWeight="700" fill="var(--text, #111)">
          {clamped.toFixed(0)}%
        </text>
        <text x="70" y="88" textAnchor="middle" fontSize="11" fill="var(--muted, #888)">
          accepted
        </text>
      </svg>
    </div>
  )
}

/** Horizontal profit-by-category bars, signed around zero. Inline SVG. */
function CategoryBars({ buckets }: { buckets: Bucket[] }) {
  const rows = [...buckets].sort((a, b) => b.profit - a.profit)
  if (rows.length === 0) return <p className="muted" style={{ padding: 14 }}>No categories.</p>
  const max = Math.max(1, ...rows.map((b) => Math.abs(b.profit)))
  const rowH = 30
  const h = rows.length * rowH + 10
  const labelW = 120
  const zeroX = labelW + 10
  const barMax = 260
  return (
    <svg viewBox={`0 0 ${zeroX + barMax + 90} ${h}`} width="100%" height={h}>
      {rows.map((b, i) => {
        const y = i * rowH + 8
        const w = (Math.abs(b.profit) / max) * barMax
        const pos = b.profit >= 0
        return (
          <g key={b.label}>
            <text x={labelW} y={y + 15} textAnchor="end" fontSize="12" fill="var(--text, #111)">
              {b.label.length > 16 ? b.label.slice(0, 15) + '…' : b.label}
            </text>
            <rect
              x={zeroX}
              y={y + 4}
              width={w}
              height={rowH - 12}
              rx="3"
              fill={pos ? '#1e7e34' : '#c0392b'}
              opacity="0.85"
            />
            <text x={zeroX + w + 6} y={y + 15} fontSize="11" fill="var(--muted, #666)">
              {formatINR(b.profit)}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

const styles = `
.upload-grid { display: grid; grid-template-columns: 1fr 1fr auto; gap: 16px; align-items: end; }
.upload-slot { display: flex; flex-direction: column; gap: 5px; font-size: 13px; }
.upload-label { font-weight: 600; }
.upload-label .req { color: #c0392b; font-weight: 500; font-size: 11px; }
.upload-label .opt { color: #888; font-weight: 500; font-size: 11px; }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-top: 14px; }
.kpi { background: var(--card, #fff); border: 1px solid var(--border, #e5e7eb); border-radius: 10px; padding: 12px 14px; }
.kpi-label { font-size: 12px; color: var(--muted, #888); text-transform: uppercase; letter-spacing: .3px; }
.kpi-value { font-size: 22px; font-weight: 700; margin-top: 3px; }
.kpi-sub { font-size: 11px; color: var(--muted, #999); margin-top: 2px; }
.kpi-pos .kpi-value { color: #1e7e34; }
.kpi-neg .kpi-value { color: #c0392b; }
.chart-row { display: grid; grid-template-columns: minmax(200px, 260px) 1fr; gap: 12px; margin-top: 12px; }
.chart-card { padding: 12px 14px; }
.chart-title { margin: 0 0 6px; font-size: 14px; }
.donut-wrap { display: flex; justify-content: center; align-items: center; padding: 8px 0; }
@media (max-width: 720px) { .upload-grid, .chart-row { grid-template-columns: 1fr; } }
`
