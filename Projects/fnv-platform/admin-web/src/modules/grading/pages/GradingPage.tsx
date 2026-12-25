import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import { useAuth } from '../../../lib/auth'
import type { GradingsResponse } from '../../../lib/apiTypes'
import { formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import { MediaViewer } from '../../../components/MediaViewer'

/** Percentage string → "95%", or "—" when there is no value yet. */
function pct(value: string | null): string {
  return value == null || value === '' ? '—' : `${value}%`
}

/**
 * Grading is entered by the field team on mobile (with video evidence); this is
 * the web monitoring view — the day's records with yield and the learned
 * wastage % they feed into purchase planning, plus an Admin recompute action.
 */
/** Upload one wastage video and return its media id (reject needs evidence). */
async function uploadWastageVideo(file: File): Promise<string> {
  const fd = new FormData()
  fd.append('kind', 'wastage_video')
  fd.append('file', file)
  const res = await api<{ id: string }>('/api/v1/media', { body: fd })
  return res.id
}

export default function GradingPage() {
  const { user } = useAuth()
  const [correcting, setCorrecting] = useState<{
    id: string
    gradeA: string
    gradeB: string
    reject: string
    videoMediaId?: string
  } | null>(null)
  const [videoBusy, setVideoBusy] = useState(false)
  const isAdmin = user?.permissions.GRD === 'full'
  const queryClient = useQueryClient()
  const { rangeParams, from, to } = useDateFilter()

  const gradingsQuery = useQuery({
    queryKey: ['gradings', from, to],
    queryFn: () =>
      api<GradingsResponse>(`/api/v1/gradings${rangeParams ? `?${rangeParams}` : ''}`),
  })
  const rows = gradingsQuery.data?.gradings ?? []

  // FR-GRD-08: same-day correction by reversal. The endpoint posts
  // compensating entries and audits the change, but had no UI — a mis-graded
  // batch could only be fixed in the database.
  const correct = useMutation({
    mutationFn: (v: { id: string; gradeA: string; gradeB: string; reject: string; videoMediaId?: string }) =>
      api<{ id: string }>(`/api/v1/gradings/${v.id}/correct`, {
        method: 'POST',
        body: {
          gradeA: v.gradeA,
          gradeB: v.gradeB,
          reject: v.reject,
          ...(v.videoMediaId ? { videoMediaId: v.videoMediaId } : {}),
        },
      }),
    onSuccess: () => {
      setCorrecting(null)
      void queryClient.invalidateQueries({ queryKey: ['gradings'] })
    },
  })

  const relearn = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; itemsUpdated?: number }>('/api/v1/jobs/wastage-learn', { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['gradings'] })
    },
  })

  return (
    <>
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Grading</h2>
        <span className="toolbar-spacer" />
        {isAdmin && (
          <button
            className="btn-secondary"
            type="button"
            onClick={() => relearn.mutate()}
            disabled={relearn.isPending}
          >
            {relearn.isPending ? 'Recomputing…' : 'Recompute wastage learning'}
          </button>
        )}
      </div>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        Grading is entered by the field team on mobile. This is the day's record — the A/B/reject
        split, yield, and the learned wastage % it feeds into purchase planning.
      </p>

      {gradingsQuery.error instanceof Error && (
        <div className="alert-error">{gradingsQuery.error.message}</div>
      )}
      {relearn.error instanceof Error && <div className="alert-error">{relearn.error.message}</div>}
      {correct.error instanceof Error && (
        <div className="alert-error">{correct.error.message}</div>
      )}
      {relearn.isSuccess && (
        <p style={{ margin: '0 0 12px' }}>
          <span className="pill pill-green">Recomputed</span>{' '}
          <span className="muted">Learned wastage % refreshed from the latest gradings.</span>
        </p>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Inspected</th>
              <th className="num">Grade A</th>
              <th className="num">Grade B</th>
              <th className="num">Reject</th>
              <th className="num">Yield</th>
              <th className="num">Learned wastage</th>
              <th>Evidence</th>
              <th>Graded by</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {gradingsQuery.isPending && (
              <tr>
                <td colSpan={10} className="muted">Loading…</td>
              </tr>
            )}
            {!gradingsQuery.isPending && rows.length === 0 && (
              <tr>
                <td colSpan={10} className="muted">No grading recorded on this day.</td>
              </tr>
            )}
            {rows.flatMap((g) => [
              <tr key={g.id}>
                <td>
                  {g.nameEn} <span className="muted">({g.nameHi})</span>
                  {g.status === 'corrected' && (
                    <span className="pill pill-amber" style={{ marginLeft: 6 }}>Corrected</span>
                  )}
                </td>
                <td className="num">{formatQty(g.inspected)}</td>
                <td className="num">{formatQty(g.gradeA)}</td>
                <td className="num">{formatQty(g.gradeB)}</td>
                <td className="num">{formatQty(g.reject)}</td>
                <td className="num">{pct(g.yieldPct)}</td>
                <td className="num">{pct(g.learnedPct)}</td>
                <td>
                  {g.videoMediaId ? (
                    <MediaViewer mediaId={g.videoMediaId} kind="wastage_video" label="▶ Video" />
                  ) : g.hasVideo ? (
                    <span className="pill pill-green">Video</span>
                  ) : Number(g.reject) > 0 ? (
                    <span className="pill pill-red">Missing</span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td>{g.grader ?? <span className="muted">—</span>}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {g.status === 'corrected' ? (
                    <span className="muted">—</span>
                  ) : (
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      title="Correct this grading: posts compensating reversal entries, same day only"
                      onClick={() =>
                        setCorrecting((cur) =>
                          cur?.id === g.id
                            ? null
                            : { id: g.id, gradeA: g.gradeA, gradeB: g.gradeB, reject: g.reject },
                        )
                      }
                    >
                      Correct
                    </button>
                  )}
                </td>
              </tr>,
              correcting?.id === g.id ? (
                <tr key={`${g.id}-correct`}>
                  <td colSpan={10} style={{ background: 'var(--bg-muted)' }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                      {(['gradeA', 'gradeB', 'reject'] as const).map((f) => (
                        <label className="field" key={f}>
                          {f === 'gradeA' ? 'Grade A' : f === 'gradeB' ? 'Grade B' : 'Reject'}
                          <input
                            className="input"
                            type="number"
                            min="0"
                            step="0.001"
                            style={{ width: 100 }}
                            value={correcting[f]}
                            onChange={(e) =>
                              setCorrecting({ ...correcting, [f]: e.target.value })
                            }
                          />
                        </label>
                      ))}
                      {/* FR-GRD-03: reject needs video evidence, so a correction
                          that introduces reject must carry one too. */}
                      {Number(correcting.reject) > 0 && (
                        <label className="field">
                          Wastage video
                          <input
                            className="input"
                            type="file"
                            accept="video/*"
                            disabled={videoBusy}
                            onChange={(e) => {
                              const file = e.target.files?.[0]
                              if (!file) return
                              setVideoBusy(true)
                              uploadWastageVideo(file)
                                .then((id) =>
                                  setCorrecting((cur) => (cur ? { ...cur, videoMediaId: id } : cur)),
                                )
                                .finally(() => setVideoBusy(false))
                            }}
                          />
                          {correcting.videoMediaId && !videoBusy && (
                            <small style={{ color: 'var(--ok, green)' }}>Video attached</small>
                          )}
                        </label>
                      )}
                      <button
                        className="btn-primary"
                        type="button"
                        disabled={
                          correct.isPending ||
                          videoBusy ||
                          (Number(correcting.reject) > 0 && !correcting.videoMediaId)
                        }
                        onClick={() => correct.mutate(correcting)}
                      >
                        {correct.isPending ? 'Saving…' : 'Save correction'}
                      </button>
                      <button className="btn-secondary" type="button" onClick={() => setCorrecting(null)}>
                        Cancel
                      </button>
                    </div>
                    <p className="helper-text" style={{ marginTop: 6 }}>
                      Must sum to the inspected {formatQty(g.inspected)}. The original record is
                      kept and marked corrected; this posts compensating entries.
                    </p>
                  </td>
                </tr>
              ) : null,
            ])}
          </tbody>
        </table>
      </div>
    </>
  )
}
