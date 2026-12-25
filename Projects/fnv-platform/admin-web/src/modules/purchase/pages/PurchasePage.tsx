import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api, API_BASE, getAccessToken } from '../../../lib/api'
import { useAuth } from '../../../lib/auth'
import type {
  PlanLine,
  PurchaseCorrectionResult,
  PurchaseEntry,
  PurchaseEntryLine,
  PurchasePlan,
  TopItemsReport,
  VendorWasteReport,
} from '../../../lib/apiTypes'
import { formatDate, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'

const MOCK = import.meta.env.VITE_MOCK_AUTH === '1'

/**
 * How far back the shortfall hint looks, and the fill below which an item is
 * worth flagging. A badge on every line would be wallpaper; the items already
 * filling fully are exactly the ones needing no attention.
 */
const FILL_WINDOW_DAYS = 30
const FILL_ALERT_BELOW = 90

/** YYYY-MM-DD `days` away from `iso`, stepped through a Date so month ends and
 *  leap days fall out correctly. Midday avoids any DST/UTC edge. */
function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00`)
  d.setDate(d.getDate() + days)
  const month = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

/** The line's arithmetic in plain words for the expandable working row. */
function working(line: PlanLine): string {
  const i = line.inputs
  const uom = line.baseUom
  let s =
    `PO ${formatQty(i.poQty)} ${uom}` +
    ` + buffer ${i.bufferPct}%` +
    ` + wastage ${i.wastagePct}% (${i.wastageSrc})` +
    ` → gross ${formatQty(i.gross)} ${uom}` +
    ` − stock ${formatQty(i.usableStock)} ${uom}` +
    ` → net ${formatQty(i.net)} ${uom}`
  if (i.rounding && i.rounding !== 'none') {
    s += `; rounded ${i.rounding} = ${formatQty(line.computedQty)} ${uom}`
  }
  return s
}

/** Client-side CSV download used in mock mode (no backend to stream xlsx). */
function downloadMockCsv(date: string, lines: PlanLine[], channelCodes: string[]) {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const header = ['Item', 'Hindi', 'UOM', ...channelCodes, 'Computed', 'Adjusted', 'Final']
  const rows = lines.map((l) => [
    l.nameEn,
    l.nameHi,
    l.baseUom,
    ...channelCodes.map((c) => l.byChannel[c] ?? ''),
    l.computedQty,
    l.adjustedQty ?? '',
    l.finalQty,
  ])
  const csv = [header, ...rows].map((r) => r.map(esc).join(',')).join('\n')
  triggerDownload(new Blob([csv], { type: 'text/csv' }), `purchase-plan-${date}.csv`)
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export default function PurchasePage() {
  const queryClient = useQueryClient()

  const { dayParam: date } = useDateFilter()
  const [formula, setFormula] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)

  // Changing the global date clears the plan's formula note and any open
  // edit/expanded row (previously the date input's onChange).
  useEffect(() => {
    setFormula(null)
    setEditing(null)
    setExpanded(null)
  }, [date])

  const planQuery = useQuery({
    queryKey: ['purchase-plan', date],
    queryFn: () => api<PurchasePlan>(`/api/v1/purchase-plans/${date}`),
  })
  const lines = planQuery.data?.lines ?? []
  const plan = planQuery.data

  const generate = useMutation({
    mutationFn: () =>
      api<{ generated: number; formula: string }>(`/api/v1/purchase-plans/generate?date=${date}`, {
        method: 'POST',
      }),
    onSuccess: (res) => {
      setFormula(res.formula)
      void queryClient.invalidateQueries({ queryKey: ['purchase-plan', date] })
    },
  })

  const [releaseError, setReleaseError] = useState<string | null>(null)
  const release = useMutation({
    mutationFn: ({ release: on, force }: { release: boolean; force?: boolean }) =>
      api<{ ok: boolean }>(
        `/api/v1/purchase-plans/${date}/${on ? 'release' : 'withdraw'}`,
        { body: force ? { evenThoughIncomplete: true } : {} },
      ),
    onMutate: () => setReleaseError(null),
    onError: (e) => setReleaseError(e instanceof Error ? e.message : 'Could not change the release'),
    onSuccess: () => {
      setReleaseError(null)
      void queryClient.invalidateQueries({ queryKey: ['purchase-plan', date] })
    },
  })

  const adjust = useMutation({
    mutationFn: ({ lineId, adjustedQty }: { lineId: string; adjustedQty: string | null }) =>
      api<PlanLine>(`/api/v1/purchase-plans/${date}/lines/${lineId}`, {
        method: 'PATCH',
        body: { adjustedQty },
      }),
    onSuccess: () => {
      setEditing(null)
      void queryClient.invalidateQueries({ queryKey: ['purchase-plan', date] })
    },
  })

  // Purchase entries (FR-PUR-11): the recorded mandi buys for the day, each
  // with an Edit action (pre-stock-in) and an Admin-only Correct action.
  const { user } = useAuth()
  const isAdmin = user?.permissions.PUR === 'full'
  const [actionError, setActionError] = useState<string | null>(null)

  const entriesQuery = useQuery({
    queryKey: ['purchases', date],
    queryFn: () => api<{ purchases: PurchaseEntry[] }>(`/api/v1/purchases?date=${date}`),
  })
  const entries = entriesQuery.data?.purchases ?? []

  const invalidateEntries = () => {
    void queryClient.invalidateQueries({ queryKey: ['purchases', date] })
  }

  const editEntry = useMutation({
    mutationFn: (vars: { purchaseId: string; lineId: string; qty: string; rate: string; crates: number }) =>
      api<{ ok: boolean }>(`/api/v1/purchases/${vars.purchaseId}`, {
        method: 'PATCH',
        body: { lines: [{ lineId: vars.lineId, qty: vars.qty, rate: vars.rate, cratesTaken: vars.crates }] },
      }),
    onSuccess: () => {
      setActionError(null)
      invalidateEntries()
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Edit failed'),
  })

  const correctEntry = useMutation({
    mutationFn: (purchaseId: string) =>
      api<PurchaseCorrectionResult>(`/api/v1/purchases/${purchaseId}/admin-correct`, {
        method: 'POST',
        body: { reason: 'corrected from purchase screen' },
      }),
    onSuccess: () => {
      setActionError(null)
      invalidateEntries()
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Correction failed'),
  })

  // FR-PUR-11: reverse a pre-stock-in entry. The endpoint has always existed
  // and is audited, but nothing in admin or mobile called it, so a mistyped
  // entry could only be edited, never withdrawn. The backend 409s once a
  // stock-in is confirmed and points at the Admin correction instead.
  const voidEntry = useMutation({
    mutationFn: (vars: { purchaseId: string; reason: string }) =>
      api<{ ok: boolean }>(`/api/v1/purchases/${vars.purchaseId}/void`, {
        method: 'POST',
        body: { reason: vars.reason },
      }),
    onSuccess: () => {
      setActionError(null)
      invalidateEntries()
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Void failed'),
  })

  // FR-PUR-12: settle a provisional rate. Also unreachable from any UI, so a
  // line bought "rate to be confirmed" stayed provisional forever and the
  // khata never received its rate-correction entry.
  const finalizeRate = useMutation({
    mutationFn: (vars: { lineId: string; rate: string }) =>
      api<{ ok: boolean }>(`/api/v1/purchase-lines/${vars.lineId}/finalize-rate`, {
        method: 'POST',
        body: { rate: vars.rate },
      }),
    onSuccess: () => {
      setActionError(null)
      invalidateEntries()
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Finalize failed'),
  })

  // Vendor quality (grading waste) — ranks vendors by the share of their produce
  // that graded out as reject, so a buyer knows to buy extra buffer from the
  // wasteful ones. Served by the mock fixtures too, so the standalone preview
  // build shows the panel without a backend.
  const vendorWasteQuery = useQuery({
    queryKey: ['vendor-waste'],
    queryFn: () => api<VendorWasteReport>('/api/v1/analytics/vendor-waste'),
  })
  const vendorWaste = vendorWasteQuery.data?.vendors ?? []

  // Recent shortfall per item — how much of its demand actually went out over
  // the last month, ending the day before the one being planned so today's own
  // indent is not counted as history. Vendor waste says "buy extra from this
  // vendor"; this says "buy more of this item".
  const fillFrom = shiftIso(date, -FILL_WINDOW_DAYS)
  const fillTo = shiftIso(date, -1)
  const topItemsQuery = useQuery({
    queryKey: ['top-items-fill', fillFrom, fillTo],
    queryFn: () =>
      api<TopItemsReport>(`/api/v1/analytics/top-items?from=${fillFrom}&to=${fillTo}&limit=500`),
  })
  const fillByItem = new Map<string, { pct: number; short: number }>()
  for (const r of topItemsQuery.data?.rows ?? []) {
    if (r.fillPct === null) continue
    const pct = Number(r.fillPct)
    if (!Number.isFinite(pct) || pct >= FILL_ALERT_BELOW) continue
    fillByItem.set(r.itemId, {
      pct,
      short: Math.max(Number(r.demandedQty) - Number(r.soldQty), 0),
    })
  }
  const shortItemCount = lines.filter((l) => fillByItem.has(l.itemId)).length

  const channelCodes = [...new Set(lines.flatMap((l) => Object.keys(l.byChannel)))].sort()
  const activeFormula = formula ?? lines[0]?.inputs.formula ?? null
  const colCount = channelCodes.length + 6

  async function onExport() {
    setExportError(null)
    if (MOCK) {
      downloadMockCsv(date, lines, channelCodes)
      return
    }
    try {
      const token = getAccessToken()
      const res = await fetch(`${API_BASE}/api/v1/purchase-plans/${date}?export=xlsx`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error(`Export failed (HTTP ${res.status})`)
      triggerDownload(await res.blob(), `purchase-plan-${date}.xlsx`)
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Export failed')
    }
  }

  function saveAdjust(line: PlanLine, raw: string) {
    const value = raw.trim()
    adjust.mutate({ lineId: line.id, adjustedQty: value === '' ? null : value })
  }

  return (
    <>
      {/*
        Demand behind an unmapped code is demand this list DOES NOT CONTAIN.
        The count used to live only on the orders screen, which is no help to
        the person actually buying — twice this estate had a buyer working from
        a list that was quietly short. It belongs on the list itself.
      */}
      {/*
        The buyers' phones show nothing until this day is released. The plan is
        still built the moment an indent lands, so buying never waits on an
        admin login — but a plan built while codes are still in quarantine is
        real, plausible and SHORT, and the buyer at the mandi is the last person
        who should be the one to discover that.
      */}
      {plan && (
        <div className={plan.released ? 'panel' : 'alert-warn'} style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <strong>
              {plan.released
                ? 'Released — buyers can see this list'
                : (plan.lines?.length ?? 0) === 0
                  ? 'Nothing to buy on this date'
                  : 'Not released — buyers cannot see this list yet'}
            </strong>
            {plan.released && plan.releasedBy && (
              <span className="muted" style={{ fontSize: 13 }}>
                by {plan.releasedBy}
                {plan.releasedAt ? ` · ${plan.releasedAt.slice(0, 16).replace('T', ' ')}` : ''}
              </span>
            )}
            <span className="toolbar-spacer" />
            {plan.released ? (
              <button
                className="btn-secondary"
                type="button"
                disabled={release.isPending}
                onClick={() => release.mutate({ release: false })}
                title="Takes the list off the phones. Buying already recorded is not affected."
              >
                {release.isPending ? 'Working…' : 'Withdraw from buyers'}
              </button>
            ) : (
              /* No lines means no list to release. Showing a dead button here
                 is the "Close day" mistake again: a control that looks
                 available and never responds makes the operator doubt the
                 date, not the button. */
              (plan.lines?.length ?? 0) === 0 ? (
                <span className="muted" style={{ fontSize: 13 }}>
                  There is nothing to release — no orders have been mapped for this date.
                </span>
              ) : (
                <button
                  className="btn-primary"
                  type="button"
                  disabled={release.isPending}
                  onClick={() => release.mutate({ release: true })}
                >
                  {release.isPending ? 'Working…' : 'Release to buyers'}
                </button>
              )
            )}
          </div>
          {releaseError && (
            <div style={{ marginTop: 10 }}>
              <div className="alert-error" style={{ margin: 0 }}>
                {releaseError}
              </div>
              {/* An incomplete day is a legitimate thing to release — the
                  unmapped codes may be for a channel nobody is buying today.
                  It just must not happen without somebody saying so. */}
              {plan.complete === false && (
                <button
                  className="btn-secondary"
                  type="button"
                  style={{ marginTop: 8 }}
                  disabled={release.isPending}
                  onClick={() => release.mutate({ release: true, force: true })}
                >
                  Release anyway, without the {plan.unmappedCodes} unmapped code
                  {plan.unmappedCodes === 1 ? '' : 's'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {plan && plan.complete === false && (
        <div className="alert-warn">
          {/*
            Deliberately NOT a quantity total. The unmapped rows are in whatever
            units their channels used — "30 cm", "1 pack", "250 g" — so summing
            them gives a number that looks precise and means nothing. The row
            and code counts are the honest measure of what is missing.
          */}
          <strong>This list is incomplete.</strong> {plan.unmappedCodes} channel code
          {plan.unmappedCodes === 1 ? '' : 's'} ordered for this date {plan.unmappedCodes === 1 ? 'is' : 'are'} not
          mapped to an item, so {plan.unmappedRows} order row
          {plan.unmappedRows === 1 ? '' : 's'} of demand {plan.unmappedRows === 1 ? 'is' : 'are'} missing from the
          figures below.{' '}
          <Link to={`/orders/mapping?date=${date}`}>Map them →</Link>
        </div>
      )}

      <div className="toolbar">
        {activeFormula && <span className="chip">formula: {activeFormula}</span>}
        <span className="toolbar-spacer" />
        <button
          className="btn-primary"
          type="button"
          disabled={generate.isPending}
          onClick={() => generate.mutate()}
        >
          {generate.isPending ? 'Generating…' : 'Generate / Refresh'}
        </button>
        <button
          className="btn-secondary"
          type="button"
          disabled={lines.length === 0}
          onClick={() => void onExport()}
        >
          Export XLSX
        </button>
      </div>

      {planQuery.error instanceof Error && (
        <div className="alert-error">{planQuery.error.message}</div>
      )}
      {generate.error instanceof Error && (
        <div className="alert-error">{generate.error.message}</div>
      )}
      {adjust.error instanceof Error && (
        <div className="alert-error">{adjust.error.message}</div>
      )}
      {exportError && <div className="alert-error">{exportError}</div>}

      {vendorWaste.length > 0 && (
        <div
          style={{
            border: '0.5px solid rgba(0,0,0,0.12)',
            borderRadius: 12,
            padding: '12px 16px',
            marginBottom: 20,
          }}
        >
          <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>Vendor quality — grading waste</h2>
          <p className="helper-text" style={{ margin: '0 0 10px' }}>
            Share of each vendor&rsquo;s produce that graded out as reject (all-time). Buy the
            suggested buffer extra from high-waste vendors so you still net the demand.
          </p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th className="num">Inspected</th>
                  <th className="num">Reject</th>
                  <th className="num">Waste %</th>
                  <th className="num">Suggested buffer</th>
                </tr>
              </thead>
              <tbody>
                {vendorWaste.map((v) => {
                  const pct = Number(v.wastePct)
                  const c =
                    pct >= 8
                      ? { bg: '#FCEBEB', fg: '#A32D2D' }
                      : pct >= 4
                        ? { bg: '#FAEEDA', fg: '#854F0B' }
                        : { bg: '#EAF3DE', fg: '#3B6D11' }
                  const buffer = pct > 0 && pct < 100 ? Math.ceil((pct * 100) / (100 - pct)) : 0
                  return (
                    <tr key={v.vendorId}>
                      <td>{v.vendor}</td>
                      <td className="num">{v.inspected}</td>
                      <td className="num">{v.reject}</td>
                      <td className="num">
                        <span
                          style={{
                            background: c.bg,
                            color: c.fg,
                            padding: '2px 8px',
                            borderRadius: 6,
                            fontWeight: 500,
                          }}
                        >
                          {v.wastePct}%
                        </span>
                      </td>
                      <td className="num">+{buffer}%</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {shortItemCount > 0 && (
        <div className="alert-warn" style={{ marginBottom: 10 }}>
          {shortItemCount} item{shortItemCount === 1 ? '' : 's'} on this list ran short over the
          last {FILL_WINDOW_DAYS} days — the amber badge shows how much of demand actually went
          out. Consider buying above the computed quantity for those.
        </div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 28 }} aria-label="Expand" />
              <th>Item</th>
              <th>UOM</th>
              {channelCodes.map((code) => (
                <th className="num" key={code}>
                  {code}
                </th>
              ))}
              <th className="num">Computed</th>
              <th className="num">Adjusted</th>
              <th className="num">Final</th>
            </tr>
          </thead>
          <tbody>
            {planQuery.isPending && (
              <tr>
                <td colSpan={colCount} className="muted">Loading…</td>
              </tr>
            )}
            {!planQuery.isPending && lines.length === 0 && (
              <tr>
                <td colSpan={colCount} className="muted">
                  No buying list for this date yet — click &ldquo;Generate / Refresh&rdquo; to build
                  it from the imported orders.
                </td>
              </tr>
            )}
            {lines.map((line, i) => (
              <LineRow
                key={line.id}
                line={line}
                // ADR 0007 rev 2: one item can have several buy lines, one per
                // unit. They arrive adjacent (ordered by name then unit), so
                // repeating the name on the second reads as two products —
                // exactly the duplicate look this work removed. Show it once.
                sameItemAsPrevious={i > 0 && lines[i - 1].itemId === line.itemId}
                fill={fillByItem.get(line.itemId)}
                channelCodes={channelCodes}
                colCount={colCount}
                expanded={expanded === line.id}
                onToggle={() => setExpanded((v) => (v === line.id ? null : line.id))}
                editing={editing?.id === line.id ? editing.value : null}
                onEditStart={() => setEditing({ id: line.id, value: line.adjustedQty ?? '' })}
                onEditChange={(v) => setEditing({ id: line.id, value: v })}
                onEditCancel={() => setEditing(null)}
                onEditSave={(v) => saveAdjust(line, v)}
                saving={adjust.isPending}
              />
            ))}
          </tbody>
        </table>
      </div>
      <p className="helper-text" style={{ marginTop: 8 }}>
        Click an adjusted quantity to edit it — Enter saves, Esc cancels, empty clears the
        adjustment. Open a row&rsquo;s working with the arrow to see how the number was built.
      </p>

      <h2 style={{ marginTop: 28, marginBottom: 8 }}>Purchase entries</h2>
      <p className="helper-text" style={{ marginTop: 0 }}>
        Recorded mandi buys for this date. Edit a line while its stock-in is still open; once the
        stock-in is confirmed only an Admin correction (a compensating ledger reversal) can change
        it.
      </p>
      {actionError && <div className="alert-error">{actionError}</div>}
      {entriesQuery.error instanceof Error && (
        <div className="alert-error">{entriesQuery.error.message}</div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Vendor</th>
              <th>Item</th>
              <th className="num">Qty</th>
              <th className="num">Rate</th>
              <th className="num">Amount</th>
              <th className="num">Crates</th>
              <th>Stock-in</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {entriesQuery.isPending && (
              <tr>
                <td colSpan={9} className="muted">Loading…</td>
              </tr>
            )}
            {!entriesQuery.isPending && entries.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">No purchases recorded for this date.</td>
              </tr>
            )}
            {entries.flatMap((entry) =>
              entry.lines.map((line, i) => (
                <EntryRow
                  key={line.id}
                  entry={entry}
                  line={line}
                  first={i === 0}
                  isAdmin={!!isAdmin}
                  onEdit={(qty, rate, crates) =>
                    editEntry.mutate({ purchaseId: entry.id, lineId: line.id, qty, rate, crates })
                  }
                  onCorrect={() => correctEntry.mutate(entry.id)}
                  onVoid={(reason) => voidEntry.mutate({ purchaseId: entry.id, reason })}
                  onFinalizeRate={(rate) => finalizeRate.mutate({ lineId: line.id, rate })}
                  busy={editEntry.isPending || correctEntry.isPending || voidEntry.isPending || finalizeRate.isPending}
                />
              )),
            )}
          </tbody>
        </table>
      </div>
    </>
  )
}

function EntryRow({
  entry,
  line,
  first,
  isAdmin,
  onEdit,
  onCorrect,
  onVoid,
  onFinalizeRate,
  busy,
}: {
  entry: PurchaseEntry
  line: PurchaseEntryLine
  first: boolean
  isAdmin: boolean
  onEdit: (qty: string, rate: string, crates: number) => void
  onCorrect: () => void
  onVoid: (reason: string) => void
  onFinalizeRate: (rate: string) => void
  busy: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [qty, setQty] = useState(line.qty)
  const [rate, setRate] = useState(line.rate)
  const [crates, setCrates] = useState(String(line.cratesTaken))

  const stockedIn = line.stockInId !== null
  const voided = entry.status !== 'active'

  return (
    <tr>
      <td>{first ? entry.vendorName : ''}</td>
      <td>
        {line.nameEn}
        {/* FR-PUR-08: an entry the purchase list never planned for. */}
        {line.planned === false && (
          <span
            className="pill pill-amber"
            style={{ marginLeft: 6 }}
            title="Bought without a matching purchase-list line"
          >
            Unplanned
          </span>
        )}
        {/* FR-PUR-13: saved outside the item's plausible band after an explicit
            confirmation — the entry the test plan calls "flagged for Admin
            review". The recorded reasons ride along in the tooltip. */}
        {line.deviation?.deviations?.length ? (
          <span
            className="pill pill-red"
            style={{ marginLeft: 6 }}
            title={line.deviation.deviations.join('\n')}
          >
            Flagged
          </span>
        ) : null}
      </td>
      <td className="num">
        {editing ? (
          <input className="input" type="number" min="0" step="0.1" value={qty}
            onChange={(e) => setQty(e.target.value)} style={{ width: 80, textAlign: 'right' }} />
        ) : (
          `${formatQty(line.qty)} ${line.uom}`
        )}
      </td>
      <td className="num">
        {editing ? (
          <input className="input" type="number" min="0" step="0.01" value={rate}
            onChange={(e) => setRate(e.target.value)} style={{ width: 80, textAlign: 'right' }} />
        ) : (
          <>
            {line.rate}
            {line.rateStatus === 'provisional' && (
              <span className="pill pill-amber" style={{ marginLeft: 6 }} title="Rate not yet final">
                Provisional
              </span>
            )}
          </>
        )}
      </td>
      <td className="num">{line.amount}</td>
      <td className="num">
        {editing ? (
          <input className="input" type="number" min="0" step="1" value={crates}
            onChange={(e) => setCrates(e.target.value)} style={{ width: 64, textAlign: 'right' }} />
        ) : (
          line.cratesTaken
        )}
      </td>
      <td>{stockedIn ? <span className="chip">confirmed</span> : <span className="muted">open</span>}</td>
      <td>{voided ? <span className="chip">voided</span> : 'active'}</td>
      <td style={{ whiteSpace: 'nowrap' }}>
        {voided ? (
          <span className="muted">—</span>
        ) : editing ? (
          <>
            <button className="btn-primary" type="button" disabled={busy}
              onClick={() => { onEdit(qty, rate, Number(crates)); setEditing(false) }}>
              Save
            </button>{' '}
            <button className="btn-secondary" type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button className="btn-secondary" type="button" disabled={stockedIn || busy}
              title={stockedIn ? 'Stock-in confirmed — use the Admin correction' : 'Edit this line'}
              onClick={() => setEditing(true)}>
              Edit
            </button>{' '}
            {/* FR-PUR-11: withdraw a pre-stock-in entry. Blocked once a
                stock-in is confirmed — that path is the Admin correction. */}
            <button className="btn-secondary" type="button" disabled={stockedIn || busy}
              title={stockedIn ? 'Stock-in confirmed — use the Admin correction' : 'Void this purchase and return its crates'}
              onClick={() => {
                const reason = window.prompt('Reason for voiding this purchase?')
                if (reason && reason.trim()) onVoid(reason.trim())
              }}>
              Void
            </button>{' '}
            {/* FR-PUR-12: settle a provisional rate; the khata receives the
                difference as a rate correction. */}
            {line.rateStatus === 'provisional' && (
              <button className="btn-secondary" type="button" disabled={busy}
                title="Finalize the provisional rate; the khata gets a linked rate-correction entry"
                onClick={() => {
                  const value = window.prompt(`Final rate for ${line.nameEn}?`, line.rate)
                  if (value && Number(value) > 0) onFinalizeRate(value.trim())
                }}>
                Finalize rate
              </button>
            )}{' '}
            {stockedIn && isAdmin && (
              <button className="btn-secondary" type="button" disabled={busy}
                title="Admin correction: post compensating reversals and void this purchase"
                onClick={onCorrect}>
                Correct
              </button>
            )}
          </>
        )}
      </td>
    </tr>
  )
}

function LineRow({
  line,
  sameItemAsPrevious,
  fill,
  channelCodes,
  colCount,
  expanded,
  onToggle,
  editing,
  onEditStart,
  onEditChange,
  onEditCancel,
  onEditSave,
  saving,
}: {
  line: PlanLine
  sameItemAsPrevious: boolean
  /** Recent under-supply for this item, absent when it filled fine. */
  fill?: { pct: number; short: number }
  channelCodes: string[]
  colCount: number
  expanded: boolean
  onToggle: () => void
  editing: string | null
  onEditStart: () => void
  onEditChange: (v: string) => void
  onEditCancel: () => void
  onEditSave: (v: string) => void
  saving: boolean
}) {
  return (
    <>
      <tr>
        <td>
          <button
            type="button"
            onClick={onToggle}
            aria-label={expanded ? 'Hide working' : 'Show working'}
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
          >
            {expanded ? '▾' : '▸'}
          </button>
        </td>
        <td>
          {sameItemAsPrevious ? (
            <span className="muted" style={{ paddingLeft: 14 }} title={line.nameEn}>
              ↳ also bought in {line.baseUom}
            </span>
          ) : (
            <>
              {line.nameEn}
              {line.nameHi && <span className="muted"> · {line.nameHi}</span>}
            </>
          )}
          {fill && !sameItemAsPrevious && (
            <span
              className="pill pill-amber"
              title={`Over the last ${FILL_WINDOW_DAYS} days only ${fill.pct}% of this item's demand was filled — short by ${formatQty(fill.short)} ${line.baseUom}. Buying above the computed quantity would close that gap.`}
              style={{ marginLeft: 6, verticalAlign: 'middle' }}
            >
              {Math.round(fill.pct)}% filled
            </span>
          )}
          {line.changedSinceAdjust && (
            <span
              title="Demand changed after your adjustment — review"
              style={{
                display: 'inline-block',
                width: 8,
                height: 8,
                borderRadius: 999,
                background: 'var(--warn-text)',
                marginLeft: 6,
                verticalAlign: 'middle',
              }}
            />
          )}
          {line.countStale && !sameItemAsPrevious && (
            <span
              className="pill pill-amber"
              title={
                line.lastCountedAt
                  ? `Stock last counted ${formatDate(line.lastCountedAt)} — verify before trusting the on-hand figure`
                  : 'Never physically counted — verify before trusting the on-hand figure'
              }
              style={{ marginLeft: 6, verticalAlign: 'middle' }}
            >
              not counted
            </span>
          )}
        </td>
        <td className="muted">{line.baseUom}</td>
        {channelCodes.map((code) => (
          <td className="num" key={code}>
            {line.byChannel[code] !== undefined ? formatQty(line.byChannel[code]) : '—'}
          </td>
        ))}
        <td className="num">{formatQty(line.computedQty)}</td>
        <td className="num">
          {editing !== null ? (
            <input
              className="input"
              type="number"
              min="0"
              step="0.1"
              autoFocus
              value={editing}
              disabled={saving}
              onChange={(e) => onEditChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onEditSave(editing)
                if (e.key === 'Escape') onEditCancel()
              }}
              onBlur={onEditCancel}
              style={{ width: 90, padding: '3px 8px', textAlign: 'right' }}
              aria-label={`Adjusted quantity for ${line.nameEn}`}
            />
          ) : (
            <button
              type="button"
              onClick={onEditStart}
              title="Click to adjust"
              style={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                padding: 0,
                font: 'inherit',
                textDecoration: 'underline dotted',
                textUnderlineOffset: 3,
              }}
            >
              {line.adjustedQty !== null ? formatQty(line.adjustedQty) : '—'}
            </button>
          )}
        </td>
        <td className="num" style={{ fontWeight: 700 }}>
          {formatQty(line.finalQty)}
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={colCount} className="muted" style={{ background: 'var(--bg-muted)' }}>
            {working(line)}
            {line.changedSinceAdjust && (
              <span style={{ color: 'var(--warn-text)', fontWeight: 600 }}>
                {' '}
                — demand changed after your adjustment; review the adjusted quantity.
              </span>
            )}
          </td>
        </tr>
      )}
    </>
  )
}
