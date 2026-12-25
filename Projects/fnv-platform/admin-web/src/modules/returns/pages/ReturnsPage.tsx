import { Fragment, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type {
  DispatchSummary,
  LossReport,
  RtvDelivery,
  RtvLine,
  RtvLineType,
} from '../../../lib/apiTypes'
import { formatINR, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { useAuth } from '../../../lib/auth'
import { MediaViewer } from '../../../components/MediaViewer'

function RtvTypePill({ type }: { type: RtvLineType }) {
  if (type === 'not_sent') return <span className="pill pill-brand">Not sent</span>
  if (type === 'damaged') return <span className="pill pill-amber">Damaged</span>
  return <span className="pill pill-amber">Rejected at gate</span>
}

/** Damaged and gate-rejected lines come back and need a re-inspection. */
function needsReinspect(line: RtvLine): boolean {
  return !line.reinspected && (line.type === 'damaged' || line.type === 'gate_rejected')
}

interface ReinspectDraft {
  lineId: string
  good: string
  waste: string
  /** Required by the backend whenever waste > 0 (FR-RTV-07 evidence). */
  videoMediaId?: string
}

/** Upload one wastage video to the media store and return its asset id. */
async function uploadWastageVideo(file: File): Promise<string> {
  const fd = new FormData()
  fd.append('kind', 'wastage_video')
  fd.append('file', file)
  const res = await api<{ id: string }>('/api/v1/media', { body: fd })
  return res.id
}

export default function ReturnsPage() {
  const queryClient = useQueryClient()

  const { dayParam: date, rangeParams, label: dateLabel } = useDateFilter()
  const [confirmAction, setConfirmAction] = useState<'close' | 'reopen' | null>(null)
  // BOTH close and reopen need RTV: Full, which only the Admin role carries.
  // Gating only the reopen half left a Supervisor a Close button that always
  // 403s — a control that looks available and never works is worse than one
  // that is absent, because the operator blames the day rather than the button.
  const { user } = useAuth()
  const canCloseDay = user?.permissions.RTV === 'full'
  const [dispatchId, setDispatchId] = useState('')
  const [draft, setDraft] = useState<ReinspectDraft | null>(null)
  const [uploadingVideo, setUploadingVideo] = useState(false)
  const [videoError, setVideoError] = useState<string | null>(null)

  const lossQuery = useQuery({
    queryKey: ['loss', date],
    queryFn: () => api<LossReport>(`/api/v1/loss?date=${date}`),
  })
  const loss = lossQuery.data
  const lossChannels = loss?.channels ?? []
  const totalDamage = lossChannels.reduce((sum, c) => sum + Number(c.damageLoss), 0)
  const totalNotSent = lossChannels.reduce((sum, c) => sum + Number(c.notSentValue), 0)

  // The trip picker follows the SELECTED RANGE, not just `date`. A return
  // lands days after the trip left, so scoping the list to one day made the
  // dropdown empty on most days even while the top bar read "Last 30 days".
  const dispatchesQuery = useQuery({
    queryKey: ['dispatches', rangeParams],
    queryFn: () =>
      api<{ dispatches: DispatchSummary[] }>(
        `/api/v1/dispatches${rangeParams ? `?${rangeParams}` : ''}`,
      ),
  })
  const dispatches = dispatchesQuery.data?.dispatches ?? []

  const rtvQuery = useQuery({
    queryKey: ['rtv', dispatchId],
    queryFn: () =>
      api<{ lines: RtvLine[]; deliveries: RtvDelivery[] }>(
        `/api/v1/dispatches/${dispatchId}/rtv`,
      ),
    enabled: dispatchId !== '',
  })
  const rtvLines = rtvQuery.data?.lines ?? []
  const deliveries = rtvQuery.data?.deliveries ?? []

  const dayToggle = useMutation({
    mutationFn: (action: 'close' | 'reopen') =>
      api<{ closed?: boolean; reopened?: boolean }>(`/api/v1/days/${date}/${action}`, { body: {} }),
    onSuccess: () => {
      setConfirmAction(null)
      void queryClient.invalidateQueries({ queryKey: ['loss', date] })
    },
  })

  const reinspect = useMutation({
    // Decimal quantities go on the wire as STRINGS — the handler decodes into
    // `GoodQty string`, so a JSON number raises UnmarshalTypeError and every
    // save came back 400 "invalid body" before the sum check was ever reached.
    mutationFn: ({ lineId, good, waste, videoMediaId }: ReinspectDraft) =>
      api<{ ok: boolean }>(`/api/v1/rtv-lines/${lineId}/reinspect`, {
        body: {
          goodQty: String(good).trim(),
          wasteQty: String(waste).trim(),
          ...(videoMediaId ? { videoMediaId } : {}),
        },
      }),
    onSuccess: () => {
      setDraft(null)
      void queryClient.invalidateQueries({ queryKey: ['rtv', dispatchId] })
      void queryClient.invalidateQueries({ queryKey: ['loss', date] })
    },
  })

  // Switching the global date resets the selected dispatch, any reinspect draft,
  // and the day-close confirmation (previously the date input's changeDate).
  useEffect(() => {
    setDispatchId('')
    setDraft(null)
    setConfirmAction(null)
    dayToggle.reset()
    // dayToggle identity is stable enough; re-run only when the date changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date])

  const draftGood = Number(draft?.good)
  const draftWaste = Number(draft?.waste)
  const canSaveDraft =
    draft !== null &&
    draft.good.trim() !== '' &&
    draft.waste.trim() !== '' &&
    Number.isFinite(draftGood) &&
    Number.isFinite(draftWaste) &&
    draftGood >= 0 &&
    draftWaste >= 0 &&
    // The backend rejects wastage without evidence, so don't offer a save that
    // is guaranteed to 400.
    (draftWaste === 0 || !!draft.videoMediaId)

  return (
    <>
      <div className="toolbar">
        <span className="toolbar-spacer" />
        {loss &&
          (loss.closed ? (
            <span className="pill pill-green">Day closed</span>
          ) : (
            <span className="pill pill-amber">Day open</span>
          ))}
        {/* Request #13: closing and reopening a day are both Admin-only. The
            server enforces it (RTV: Full) on both routes, so the control is
            hidden from everyone else rather than left to fail on click. */}
        {loss && canCloseDay && (
          <button
            className="btn-secondary"
            type="button"
            onClick={() => {
              dayToggle.reset()
              setConfirmAction(loss.closed ? 'reopen' : 'close')
            }}
          >
            {loss.closed ? 'Reopen day' : 'Close day'}
          </button>
        )}
      </div>

      {confirmAction && (
        <div className="panel">
          <p className="panel-title">
            {confirmAction === 'close' ? `Close ${date}?` : `Reopen ${date}?`}
          </p>
          {dayToggle.error instanceof Error && (
            <div className="alert-error">{dayToggle.error.message}</div>
          )}
          <p className="muted" style={{ margin: '0 0 4px', fontSize: 13 }}>
            {confirmAction === 'close'
              ? 'Closing the day blocks trip confirmations, re-inspections and invoice changes for this date until it is reopened.'
              : 'Reopening allows trip confirmations, re-inspections and invoice changes for this date again.'}
          </p>
          <div className="form-actions">
            <button
              className="btn-primary"
              type="button"
              disabled={dayToggle.isPending}
              onClick={() => dayToggle.mutate(confirmAction)}
            >
              {dayToggle.isPending
                ? 'Saving…'
                : confirmAction === 'close'
                  ? 'Close the day'
                  : 'Reopen the day'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setConfirmAction(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {lossQuery.error instanceof Error && (
        <div className="alert-error">{lossQuery.error.message}</div>
      )}

      <div className="metric-grid">
        <div className="metric-card">
          <p className="metric-label">Damage loss</p>
          <p className="metric-value">{formatINR(totalDamage)}</p>
          <p className="metric-sub">damaged + rejected at gate</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Not-sent value</p>
          <p className="metric-value">{formatINR(totalNotSent)}</p>
          <p className="metric-sub">ordered but never dispatched</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Channels affected</p>
          <p className="metric-value">{lossChannels.length}</p>
          <p className="metric-sub">with returns or shortfalls</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Day status</p>
          <p className="metric-value">{loss ? (loss.closed ? 'Closed' : 'Open') : '—'}</p>
          <p className="metric-sub">
            {loss?.closed ? 'confirm mutations are blocked' : 'accepting confirmations'}
          </p>
        </div>
      </div>

      <h2 className="section-title">Loss by channel — {date}</h2>
      <div className="table-wrap" style={{ marginBottom: 24 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Channel</th>
              <th className="num">Damage loss</th>
              <th className="num">Not-sent value</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {lossQuery.isPending && (
              <tr>
                <td colSpan={4} className="muted">Loading…</td>
              </tr>
            )}
            {!lossQuery.isPending && lossChannels.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">No loss recorded for this date — a clean day.</td>
              </tr>
            )}
            {lossChannels.map((c) => (
              <tr key={c.channel}>
                <td>
                  <span className="chip">{c.channel}</span>
                </td>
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

      <h2 className="section-title">Returns (RTV) by trip</h2>
      <div className="toolbar">
        <label className="field">
          Trip
          <select
            className="input"
            style={{ width: 320 }}
            value={dispatchId}
            onChange={(e) => {
              setDispatchId(e.target.value)
              setDraft(null)
              reinspect.reset()
            }}
          >
            <option value="">Select a trip</option>
            {dispatches.map((d) => (
              <option key={d.id} value={d.id}>
                {d.id} — {d.driverName} · {d.vehicleNumber} ({d.status})
              </option>
            ))}
          </select>
        </label>
        <span className="toolbar-spacer" />
        <span className="muted" style={{ fontSize: 12 }}>
          {dispatches.length} trip{dispatches.length === 1 ? '' : 's'} in {dateLabel.toLowerCase()}
          {' · '}Waste requires video evidence recorded on the mobile app.
        </span>
      </div>

      {dispatchesQuery.error instanceof Error && (
        <div className="alert-error">{dispatchesQuery.error.message}</div>
      )}
      {rtvQuery.error instanceof Error && (
        <div className="alert-error">{rtvQuery.error.message}</div>
      )}

      {dispatchId === '' ? (
        <p className="muted" style={{ fontSize: 13 }}>
          {dispatches.length === 0
            ? `No trips were dispatched in ${dateLabel.toLowerCase()} — widen the date filter above to find one.`
            : 'Pick a trip to see what each store signed for and what came back.'}
        </p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Store</th>
                <th>Type</th>
                <th className="num">Qty</th>
                <th className="num">Loss value</th>
                <th>Re-inspection</th>
                <th style={{ width: 100 }} aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rtvQuery.isPending && (
                <tr>
                  <td colSpan={7} className="muted">Loading…</td>
                </tr>
              )}
              {!rtvQuery.isPending && rtvLines.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">
                    Nothing came back off this trip. Every dispatched line is listed below.
                  </td>
                </tr>
              )}
              {rtvLines.map((line) => (
                <Fragment key={line.id}>
                  <tr>
                    <td>
                      {line.nameEn} <span className="chip">Grade {line.grade}</span>
                    </td>
                    <td className="muted">{line.storeCode}</td>
                    <td>
                      <RtvTypePill type={line.type} />{' '}
                      <span className="muted" style={{ fontSize: 12 }}>
                        {line.reasonCode.replaceAll('_', ' ')}
                      </span>
                    </td>
                    <td className="num">{formatQty(line.qty)}</td>
                    <td className="num">{line.lossValue == null ? '—' : formatINR(line.lossValue)}</td>
                    <td>
                      {line.reinspected ? (
                        <span className="pill pill-green">Re-inspected</span>
                      ) : needsReinspect(line) ? (
                        <span className="pill pill-amber">Pending</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {needsReinspect(line) && (
                        <button
                          className="btn-secondary"
                          type="button"
                          style={{ padding: '3px 10px', fontSize: 12 }}
                          onClick={() => {
                            reinspect.reset()
                            setDraft(
                              draft?.lineId === line.id
                                ? null
                                : { lineId: line.id, good: line.qty, waste: '0' },
                            )
                          }}
                        >
                          Re-inspect
                        </button>
                      )}
                    </td>
                  </tr>
                  {draft?.lineId === line.id && (
                    <tr>
                      <td colSpan={7} style={{ background: 'var(--bg-muted)' }}>
                        {reinspect.error instanceof Error && (
                          <div className="alert-error">{reinspect.error.message}</div>
                        )}
                        <div
                          style={{
                            display: 'flex',
                            gap: 8,
                            alignItems: 'flex-end',
                            flexWrap: 'wrap',
                          }}
                        >
                          <label className="field">
                            Good qty
                            <input
                              className="input"
                              type="number"
                              min="0"
                              step="0.1"
                              style={{ width: 110 }}
                              value={draft.good}
                              onChange={(e) => setDraft({ ...draft, good: e.target.value })}
                              autoFocus
                            />
                          </label>
                          <label className="field">
                            Waste qty
                            <input
                              className="input"
                              type="number"
                              min="0"
                              step="0.1"
                              style={{ width: 110 }}
                              value={draft.waste}
                              onChange={(e) => setDraft({ ...draft, waste: e.target.value })}
                            />
                          </label>
                          {Number(draft.waste) > 0 && (
                            <label className="field">
                              Wastage video
                              <input
                                className="input"
                                type="file"
                                accept="video/*"
                                disabled={uploadingVideo}
                                onChange={(e) => {
                                  const file = e.target.files?.[0]
                                  if (!file) return
                                  setVideoError(null)
                                  setUploadingVideo(true)
                                  uploadWastageVideo(file)
                                    .then((id) => setDraft((cur) => (cur ? { ...cur, videoMediaId: id } : cur)))
                                    .catch((err) =>
                                      setVideoError(err instanceof Error ? err.message : 'Upload failed'),
                                    )
                                    .finally(() => setUploadingVideo(false))
                                }}
                              />
                              {uploadingVideo && <small className="muted">Uploading…</small>}
                              {draft.videoMediaId && !uploadingVideo && (
                                <small style={{ color: 'var(--ok, green)' }}>Video attached</small>
                              )}
                              {videoError && <small style={{ color: 'var(--danger)' }}>{videoError}</small>}
                            </label>
                          )}
                          <button
                            className="btn-primary"
                            type="button"
                            disabled={!canSaveDraft || reinspect.isPending || uploadingVideo}
                            onClick={() => reinspect.mutate(draft)}
                          >
                            {reinspect.isPending ? 'Saving…' : 'Save re-inspection'}
                          </button>
                          <button
                            className="btn-secondary"
                            type="button"
                            onClick={() => setDraft(null)}
                          >
                            Cancel
                          </button>
                        </div>
                        {reinspect.error instanceof Error && (
                          <div className="alert-error">{reinspect.error.message}</div>
                        )}
                        <p className="helper-text" style={{ marginTop: 6 }}>
                          Good + waste must add up to {formatQty(line.qty)}. Any waste needs video
                          evidence — attach it above, or record it on the mobile app.
                        </p>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/*
        FR-RTV-01/02: the accepted quantity per dispatched line, with the
        store's acknowledgement reference. Without this the page could only
        ever show lines that came BACK, so a fully-accepted trip looked
        identical to a trip nobody had touched.
      */}
      {dispatchId !== '' && deliveries.length > 0 && (
        <>
          <h2 className="section-title" style={{ marginTop: 18 }}>
            Delivered lines on this trip
          </h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Store</th>
                  <th>Item</th>
                  <th className="num">Dispatched</th>
                  <th className="num">Accepted</th>
                  <th className="num">Returned</th>
                  <th>Acknowledgement</th>
                  {/* Request #9: what the driver reported and photographed at
                      the door. Shown beside the quantities rather than on its
                      own screen — a disputed delivery is read as one row. */}
                  <th>At the door</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.map((dv) => (
                  <tr key={dv.dispatchLineId}>
                    <td className="muted">{dv.storeCode}</td>
                    <td>
                      {dv.nameEn} <span className="chip">Grade {dv.grade}</span>
                    </td>
                    <td className="num">{formatQty(dv.dispatchedQty)}</td>
                    <td className="num">
                      {dv.acceptedQty === null ? (
                        <span className="muted">not received yet</span>
                      ) : (
                        formatQty(dv.acceptedQty)
                      )}
                    </td>
                    <td className="num">
                      {Number(dv.returnedQty) > 0 ? formatQty(dv.returnedQty) : <span className="muted">—</span>}
                    </td>
                    <td className="muted">{dv.acknowledgmentRef || '—'}</td>
                    <td>
                      {dv.proofMediaId || dv.driverNote ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          {dv.proofMediaId && (
                            <MediaViewer
                              mediaId={dv.proofMediaId}
                              kind="delivery_proof"
                              label="View photo"
                            />
                          )}
                          {dv.driverNote && (
                            <span className="muted" style={{ fontSize: 12 }}>
                              {dv.driverNote}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}
