import { Fragment, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { DispatchTrip, GateScan, TripLine } from '../../../lib/apiTypes'
import { formatDateTime, formatQty } from '../../../lib/format'

function TripStatusPill({ status }: { status: string }) {
  if (status === 'confirmed') return <span className="pill pill-green">Confirmed</span>
  if (status === 'draft') return <span className="pill pill-brand">Draft</span>
  return <span className="pill pill-brand">{status}</span>
}

const ASSET_LABEL: Record<string, string> = {
  crate: 'Crates',
  insulated_box: 'Insulated boxes',
}

/** Trip lines grouped per store, in first-seen order. */
function groupByStore(lines: TripLine[]): [string, TripLine[]][] {
  const map = new Map<string, TripLine[]>()
  for (const line of lines) {
    const group = map.get(line.storeCode)
    if (group) group.push(line)
    else map.set(line.storeCode, [line])
  }
  return [...map.entries()]
}

/**
 * The gate-scan trail for one line (FR-DSP-06). The expected result names four
 * attributes — barcode, gate identifier, driver, timestamp — so all four are
 * columns here rather than a scan count; a count cannot be reviewed.
 */
function ScanTrail({ scans, people }: { scans: GateScan[]; people: Record<string, string> }) {
  const name = (id: string | undefined) => (id ? (people[id] ?? id) : '—')
  return (
    <tr>
      <td colSpan={6} style={{ paddingTop: 0 }}>
        <div className="table-wrap" style={{ marginLeft: 16 }}>
          <table className="table">
            <thead>
              <tr>
                <th>Barcode</th>
                <th>Match</th>
                <th>Gate</th>
                <th>Driver</th>
                <th>Scanned by</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {scans.map((scan, i) => (
                <tr key={`${scan.barcode}-${scan.ts ?? i}`}>
                  <td style={{ fontFamily: 'monospace' }}>{scan.barcode}</td>
                  {/* Only an explicit false is a mismatch — absent means the
                      scan predates the check or the item has no code on this
                      channel, and neither is evidence of a wrong box. */}
                  <td>
                    {scan.matched === false ? (
                      <span className="pill-amber">wrong code</span>
                    ) : scan.matched === true ? (
                      <span className="muted">ok</span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>{scan.gate ? scan.gate : <span className="muted">not recorded</span>}</td>
                  <td>{name(scan.driverId)}</td>
                  <td>{name(scan.scannedBy)}</td>
                  <td>{scan.ts ? formatDateTime(scan.ts) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </td>
    </tr>
  )
}

export default function TripPage() {
  const { id } = useParams<{ id: string }>()

  const queryClient = useQueryClient()

  const tripQuery = useQuery({
    queryKey: ['dispatch-trip', id],
    queryFn: () => api<DispatchTrip>(`/api/v1/dispatches/${id}/trip`),
    enabled: id !== undefined,
  })
  const trip = tripQuery.data
  const people = trip?.people ?? {}

  // The gate scan is the check now. This is only the exception: a line whose
  // barcode could not be read may still travel, if somebody says why.
  //
  // It used to be a checkbox on every line — a second person re-ticking, in the
  // office, what the driver had already scanned at the gate with the crate in
  // his hands. That was the "complicated" part of dispatch, and it is gone.
  const sendUnscanned = useMutation({
    mutationFn: ({ lineId, unverify, reason }: { lineId: string; unverify: boolean; reason?: string }) =>
      api<{ ok: boolean }>(`/api/v1/dispatch-lines/${lineId}/verify`, {
        body: unverify ? { unverify: true } : { reason },
      }),
    onSuccess: () => {
      setExcusing(null)
      void queryClient.invalidateQueries({ queryKey: ['dispatch-trip', id] })
      void queryClient.invalidateQueries({ queryKey: ['dispatches'] })
    },
  })

  // The line whose "send anyway" reason is being typed, if any.
  const [excusing, setExcusing] = useState<{ lineId: string; reason: string } | null>(null)

  const draft = trip?.status === 'draft'
  // What actually stands between this trip and the road.
  const unchecked = (trip?.lines ?? []).filter(
    (l) => (l.scans?.length ?? 0) === 0 && !l.verifiedAt,
  ).length

  const containersFor = (storeCode: string) =>
    (trip?.containers ?? []).filter((c) => c.storeCode === storeCode)

  return (
    <>
      <Link className="back-link" to="/dispatch">
        ← All trips
      </Link>

      {tripQuery.error instanceof Error && (
        <div className="alert-error">{tripQuery.error.message}</div>
      )}
      {tripQuery.isPending && <p className="muted">Loading…</p>}

      {trip && (
        <>
          <div className="title-row">
            <h2 className="page-title">Trip {id}</h2>
            <TripStatusPill status={trip.status} />
            <span className="muted">Vehicle {trip.vehicleNumber}</span>
          </div>

          {/* Request #10: when the wheels actually left and came back, which is
              not the same as when the trip was signed off. Both are set by the
              driver from the app; a trip still out has a departure and no
              return. */}
          <p className="muted" style={{ fontSize: 13, marginTop: -4 }}>
            {trip.departedAt ? `Left ${formatDateTime(trip.departedAt)}` : 'Not departed yet'}
            {' · '}
            {trip.returnedAt
              ? `Back ${formatDateTime(trip.returnedAt)}`
              : trip.departedAt
                ? 'still out'
                : 'not returned'}
          </p>

          {trip.lines.length > 0 && (
            <div className={unchecked > 0 ? 'alert-error' : 'panel'}>
              {unchecked > 0
                ? `${unchecked} of ${trip.lines.length} line${trip.lines.length === 1 ? '' : 's'} never scanned at the gate. ` +
                  (draft
                    ? 'Scan them on the phone, or send one unscanned with a reason.'
                    : 'This trip left with items nobody scanned.')
                : `All ${trip.lines.length} line${trip.lines.length === 1 ? '' : 's'} accounted for.`}
            </div>
          )}
          {sendUnscanned.error instanceof Error && (
            <div className="alert-error">{sendUnscanned.error.message}</div>
          )}

          {trip.lines.length === 0 && (
            <p className="muted" style={{ fontSize: 13 }}>No lines on this trip.</p>
          )}

          {groupByStore(trip.lines).map(([storeCode, lines]) => {
            const containers = containersFor(storeCode)
            const scanCount = lines.reduce((n, l) => n + (l.scans?.length ?? 0), 0)
            return (
              <div key={storeCode} style={{ marginBottom: 16 }}>
                <h3 className="section-title">
                  {storeCode}{' '}
                  <span className="muted" style={{ fontWeight: 400 }}>
                    · {lines.length} line{lines.length === 1 ? '' : 's'}
                    {scanCount > 0 && ` · ${scanCount} gate scan${scanCount === 1 ? '' : 's'}`}
                  </span>
                </h3>
                {containers.length > 0 && (
                  <p className="muted" style={{ fontSize: 13, marginTop: -4 }}>
                    {containers
                      .map((c) => `${ASSET_LABEL[c.assetType] ?? c.assetType}: ${c.count}`)
                      .join(' · ')}
                  </p>
                )}
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>Grade</th>
                        <th className="num">Qty</th>
                        <th>At the gate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((line) => (
                        <Fragment key={line.id}>
                          <tr>
                            <td>
                              {line.nameEn}
                              {line.nameHi && <span className="muted"> · {line.nameHi}</span>}
                            </td>
                            <td>
                              <span className="chip">Grade {line.grade}</span>
                            </td>
                            <td className="num">{formatQty(line.qty)}</td>
                            {/* One column, three states: scanned (the normal
                                case, nobody does anything), sent unscanned with
                                a reason, or still blocking the trip. */}
                            <td style={{ fontSize: 12 }}>
                              {(line.scans?.length ?? 0) > 0 ? (
                                <span className="pill pill-green">
                                  scanned{(line.scans?.length ?? 0) > 1 ? ` ×${line.scans?.length}` : ''}
                                </span>
                              ) : line.verifiedAt ? (
                                <>
                                  <span className="pill pill-amber">sent unscanned</span>{' '}
                                  <span className="muted">
                                    {line.verifyReason} — {people[line.verifiedById ?? ''] ?? 'admin'},{' '}
                                    {formatDateTime(line.verifiedAt)}
                                  </span>
                                  {draft && (
                                    <button
                                      className="btn-secondary"
                                      type="button"
                                      style={{ padding: '2px 8px', fontSize: 11, marginLeft: 6 }}
                                      disabled={sendUnscanned.isPending}
                                      onClick={() =>
                                        sendUnscanned.mutate({ lineId: line.id, unverify: true })
                                      }
                                    >
                                      Undo
                                    </button>
                                  )}
                                </>
                              ) : draft ? (
                                <>
                                  <span className="pill pill-red">not scanned</span>{' '}
                                  <button
                                    className="btn-secondary"
                                    type="button"
                                    style={{ padding: '2px 8px', fontSize: 11 }}
                                    onClick={() => setExcusing({ lineId: line.id, reason: '' })}
                                  >
                                    Send anyway…
                                  </button>
                                </>
                              ) : (
                                <span className="pill pill-red">left unscanned</span>
                              )}
                            </td>
                          </tr>
                          {excusing?.lineId === line.id && (
                            <tr>
                              <td colSpan={4}>
                                {/* The reason is required by the server. Asked
                                    here rather than assumed, because "a torn
                                    label" and "the crate was never loaded" look
                                    identical in the data without it. */}
                                <div className="toolbar" style={{ gap: 8 }}>
                                  <input
                                    className="input"
                                    style={{ maxWidth: 320 }}
                                    autoFocus
                                    placeholder="Why is this going without a scan?"
                                    value={excusing.reason}
                                    onChange={(e) =>
                                      setExcusing({ lineId: line.id, reason: e.target.value })
                                    }
                                  />
                                  <button
                                    className="btn-primary"
                                    type="button"
                                    disabled={excusing.reason.trim() === '' || sendUnscanned.isPending}
                                    onClick={() =>
                                      sendUnscanned.mutate({
                                        lineId: line.id,
                                        unverify: false,
                                        reason: excusing.reason.trim(),
                                      })
                                    }
                                  >
                                    {sendUnscanned.isPending ? 'Saving…' : 'Send unscanned'}
                                  </button>
                                  <button
                                    className="btn-secondary"
                                    type="button"
                                    onClick={() => setExcusing(null)}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                          {line.scans && line.scans.length > 0 && (
                            <ScanTrail scans={line.scans} people={people} />
                          )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          })}
        </>
      )}
    </>
  )
}
