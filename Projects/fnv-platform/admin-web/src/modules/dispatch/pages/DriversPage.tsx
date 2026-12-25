import { useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { AppUser, Driver, LicenceExpiryRun } from '../../../lib/apiTypes'
import { formatDate, formatDateTime } from '../../../lib/format'
import { MediaViewer } from '../../../components/MediaViewer'
import { DispatchNav } from '../components/DispatchNav'

// Licence/KYC images live behind the authenticated media API, which has no
// mock fixture — hide the uploader in demo mode (mirrors InvoiceDetailPage).
const MOCK_API = import.meta.env.VITE_MOCK_AUTH === '1'

const EMPTY_FORM = {
  userId: '',
  licenseNumber: '',
  licenseExpiry: '',
  address: '',
  kycMediaIds: [] as string[],
}

// Upload one licence/ID photo to the media store and return its asset id.
async function uploadKyc(file: File): Promise<string> {
  const fd = new FormData()
  fd.append('kind', 'kyc')
  fd.append('file', file)
  const res = await api<{ id: string }>('/api/v1/media', { body: fd })
  return res.id
}

export default function DriversPage() {
  const queryClient = useQueryClient()

  const [showForm, setShowForm] = useState(false)
  /** Non-null while editing an existing driver (locks the user id). */
  const [editingUserId, setEditingUserId] = useState<string | null>(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [savedNote, setSavedNote] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)

  // A driver is a USER with the Driver role plus a licence on file. Asking an
  // operator to paste a UUID guaranteed nobody would ever register one, so the
  // picker lists the staff who qualify and hides those already registered.
  const usersQuery = useQuery({
    queryKey: ['users'],
    queryFn: () => api<{ users: AppUser[] }>('/api/v1/users'),
  })

  const driversQuery = useQuery({
    queryKey: ['drivers'],
    queryFn: () => api<{ drivers: Driver[] }>('/api/v1/drivers'),
  })
  const drivers = driversQuery.data?.drivers ?? []
  const registered = new Set(drivers.map((d) => d.userId))
  const candidates = (usersQuery.data?.users ?? []).filter(
    (u) =>
      u.status === 'active' &&
      u.roleName.toLowerCase() === 'driver' &&
      // While editing, keep the current driver in the list so the select has a
      // value to show rather than falling back to the empty placeholder.
      (!registered.has(u.id) || u.id === editingUserId),
  )

  // FR-DSP-01: the driver profile is the licence/KYC that makes someone
  // assignable to a trip. Removing it does not touch the user account — that
  // is employment, managed under Users & roles — and the server refuses when
  // the driver has trips, so past dispatches keep naming who drove them.
  const removeDriver = useMutation({
    mutationFn: (userId: string) =>
      api<{ ok: boolean }>(`/api/v1/drivers/${userId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRemoveError(null)
      void queryClient.invalidateQueries({ queryKey: ['drivers'] })
    },
    onError: (e) => setRemoveError(e instanceof Error ? e.message : 'Could not remove the driver'),
  })

  // FR-DSP-10 fires nightly at 02:00 UTC. Running it on demand and keeping the
  // history is what makes the alert an EVENT — the badge above is a standing
  // balance and looks the same whether or not the check ever ran.
  const runsQuery = useQuery({
    queryKey: ['licence-expiry-runs'],
    queryFn: () => api<{ runs: LicenceExpiryRun[] }>('/api/v1/jobs/licence-expiry/runs?limit=5'),
  })
  const runCheck = useMutation({
    mutationFn: () =>
      api<{ expiringCount: number }>('/api/v1/jobs/licence-expiry', { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['licence-expiry-runs'] }),
  })

  const saveDriver = useMutation({
    mutationFn: (body: typeof EMPTY_FORM) =>
      api<{ ok: boolean }>('/api/v1/drivers', { body }),
    onSuccess: (_res, vars) => {
      setSavedNote(
        editingUserId
          ? `Licence details updated for ${vars.userId}.`
          : `Driver ${vars.userId} added — their trips can be assigned right away.`,
      )
      setForm(EMPTY_FORM)
      setEditingUserId(null)
      setShowForm(false)
      void queryClient.invalidateQueries({ queryKey: ['drivers'] })
    },
  })

  function openCreate() {
    saveDriver.reset()
    setSavedNote(null)
    setEditingUserId(null)
    setForm(EMPTY_FORM)
    setShowForm((v) => !v || editingUserId !== null)
  }

  function openEdit(driver: Driver) {
    saveDriver.reset()
    setSavedNote(null)
    setEditingUserId(driver.userId)
    setUploadError(null)
    setForm({
      userId: driver.userId,
      licenseNumber: driver.licenseNumber,
      licenseExpiry: driver.licenseExpiry,
      address: driver.address ?? '',
      // Dedupe on load too: a profile saved before the upload fix may already
      // hold the same media id twice.
      kycMediaIds: [...new Set(driver.kycMediaIds ?? [])],
    })
    setShowForm(true)
  }

  async function onPickKyc(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    e.target.value = '' // let the same file be re-picked after a remove
    if (files.length === 0) return
    setUploading(true)
    setUploadError(null)
    try {
      const ids: string[] = []
      for (const f of files) ids.push(await uploadKyc(f))
      // Dedupe: re-picking the same file (or a double-fired change event)
      // otherwise appends the id again, so one licence photo shows up as two
      // identical "View" links.
      setForm((prev) => ({
        ...prev,
        kycMediaIds: [...new Set([...prev.kycMediaIds, ...ids])],
      }))
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setUploading(false)
    }
  }

  function removeKyc(id: string) {
    setForm((prev) => ({ ...prev, kycMediaIds: prev.kycMediaIds.filter((x) => x !== id) }))
  }

  function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    saveDriver.mutate({ ...form, userId: form.userId.trim() })
  }

  return (
    <>
      <DispatchNav />

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Drivers</h2>
        <span className="toolbar-spacer" />
        <button className="btn-primary" type="button" onClick={openCreate}>
          {showForm && editingUserId === null ? 'Close' : 'Add driver'}
        </button>
      </div>

      {removeError && <div className="alert-error">{removeError}</div>}

      <div className="panel" style={{ marginBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 8 }}>
          <p className="panel-title" style={{ margin: 0 }}>Licence expiry check</p>
          <span className="toolbar-spacer" />
          <button
            className="btn-secondary"
            type="button"
            onClick={() => runCheck.mutate()}
            disabled={runCheck.isPending}
          >
            {runCheck.isPending ? 'Running…' : 'Run check now'}
          </button>
        </div>
        <p className="helper-text" style={{ margin: '0 0 8px' }}>
          Runs nightly at 07:30 IST and flags every active driver whose licence expires within
          30 days. Each run is recorded below, so you can see when the alert fired and what it
          found.
        </p>
        {runCheck.error instanceof Error && (
          <div className="alert-error">{runCheck.error.message}</div>
        )}
        {runsQuery.isPending && <p className="muted" style={{ fontSize: 13 }}>Loading runs…</p>}
        {runsQuery.data && runsQuery.data.runs.length === 0 && (
          <p className="muted" style={{ fontSize: 13 }}>
            The check has not run yet on this tenant.
          </p>
        )}
        {runsQuery.data && runsQuery.data.runs.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Ran at</th>
                  <th>State</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {runsQuery.data.runs.map((run) => {
                  const found = run.summary?.drivers ?? []
                  return (
                    <tr key={run.id}>
                      <td>{formatDateTime(run.ranAt)}</td>
                      <td>
                        {run.state === 'succeeded' ? (
                          <span className="pill pill-green">Succeeded</span>
                        ) : (
                          <span className="pill pill-amber">{run.state}</span>
                        )}
                      </td>
                      <td>
                        {run.error ? (
                          <span className="muted">{run.error}</span>
                        ) : found.length === 0 ? (
                          <span className="muted">No alert — no licence within 30 days</span>
                        ) : (
                          <>
                            <strong>
                              Alert: {found.length} licence{found.length === 1 ? '' : 's'} expiring
                            </strong>
                            <span className="muted">
                              {' '}
                              ·{' '}
                              {found
                                .map(
                                  (d) =>
                                    `${d.name} (${d.licenseNumber}, ${
                                      d.daysLeft <= 0 ? 'expired' : `${d.daysLeft}d left`
                                    })`,
                                )
                                .join(', ')}
                            </span>
                          </>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {savedNote && (
        <p style={{ margin: '0 0 12px' }}>
          <span className="pill pill-green">Saved</span>{' '}
          <span className="muted">{savedNote}</span>
        </p>
      )}

      {showForm && (
        <form className="panel" onSubmit={onSave}>
          <p className="panel-title">{editingUserId ? `Edit driver — ${editingUserId}` : 'Add driver'}</p>
          {saveDriver.error instanceof Error && (
            <div className="alert-error">{saveDriver.error.message}</div>
          )}
          <div className="form-grid">
            <label className="field">
              Driver
              <select
                className="input"
                value={form.userId}
                onChange={(e) => setForm({ ...form, userId: e.target.value })}
                disabled={editingUserId !== null}
                required
              >
                <option value="">Select a driver…</option>
                {candidates.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} · {u.phone}
                  </option>
                ))}
              </select>
              <span className="helper-text">
                {candidates.length === 0
                  ? 'Nobody has the Driver role yet — create the person under Users & roles first, then add their licence here.'
                  : 'Staff with the Driver role and no licence on file yet. A driver must already be a user — they sign in to the mobile app — so create them under Users & roles first.'}
              </span>
            </label>
            <label className="field">
              Licence number
              <input
                className="input"
                value={form.licenseNumber}
                onChange={(e) => setForm({ ...form, licenseNumber: e.target.value })}
                placeholder="KA05 20230012345"
                required
              />
            </label>
            <label className="field">
              Licence expiry
              <input
                className="input"
                type="date"
                value={form.licenseExpiry}
                onChange={(e) => setForm({ ...form, licenseExpiry: e.target.value })}
                required
              />
            </label>
            <label className="field field-wide">
              Address
              <input
                className="input"
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                placeholder="Peenya 2nd Stage, Bengaluru"
              />
            </label>
            <div className="field field-wide">
              Licence / ID images
              {MOCK_API ? (
                <span className="helper-text">
                  Image upload needs the live backend (unavailable in demo mode).
                </span>
              ) : (
                <>
                  <input
                    className="input"
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={onPickKyc}
                    disabled={uploading}
                  />
                  {uploadError && <div className="alert-error">{uploadError}</div>}
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      marginTop: 6,
                      alignItems: 'center',
                    }}
                  >
                    {uploading && <span className="muted">Uploading…</span>}
                    {!uploading && form.kycMediaIds.length === 0 && (
                      <span className="helper-text">
                        Attach the driving licence / ID photo — stored against this driver.
                      </span>
                    )}
                    {form.kycMediaIds.map((id, i, all) => (
                      <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <MediaViewer
                          mediaId={id}
                          kind="kyc"
                          label={all.length > 1 ? `View ${i + 1}` : 'View'}
                        />
                        <button
                          type="button"
                          className="btn-secondary"
                          style={{ padding: '3px 8px', fontSize: 12 }}
                          onClick={() => removeKyc(id)}
                        >
                          Remove
                        </button>
                      </span>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={saveDriver.isPending}>
              {saveDriver.isPending ? 'Saving…' : editingUserId ? 'Save changes' : 'Add driver'}
            </button>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => {
                setShowForm(false)
                setEditingUserId(null)
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {driversQuery.error instanceof Error && (
        <div className="alert-error">{driversQuery.error.message}</div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Driver</th>
              <th>Phone</th>
              <th>Licence number</th>
              <th>Licence expiry</th>
              <th>Licence image</th>
              <th style={{ width: 80 }} aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {driversQuery.isPending && (
              <tr>
                <td colSpan={6} className="muted">Loading…</td>
              </tr>
            )}
            {!driversQuery.isPending && drivers.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">No drivers yet — add the first one.</td>
              </tr>
            )}
            {drivers.map((d) => (
              <tr key={d.userId}>
                <td>{d.name}</td>
                <td className="muted">{d.phone || '—'}</td>
                <td className="muted">{d.licenseNumber}</td>
                <td>
                  {formatDate(d.licenseExpiry)}{' '}
                  {d.expiringSoon && <span className="pill pill-amber">License expiring</span>}
                </td>
                <td>
                  {(d.kycMediaIds ?? []).length === 0 ? (
                    <span className="muted">—</span>
                  ) : (
                    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
                      {[...new Set(d.kycMediaIds ?? [])].map((id, i, all) => (
                        <MediaViewer
                          key={id}
                          mediaId={id}
                          kind="kyc"
                          // Numbered: a driver may hold several images (licence
                          // front/back, ID). Two buttons both saying "View"
                          // read as a duplicate rather than two documents.
                          label={all.length > 1 ? `View ${i + 1}` : 'View'}
                        />
                      ))}
                    </span>
                  )}
                </td>
                <td>
                  <button
                    className="btn-secondary"
                    type="button"
                    style={{ padding: '3px 10px', fontSize: 12 }}
                    onClick={() => openEdit(d)}
                  >
                    Edit
                  </button>{' '}
                  <button
                    className="btn-secondary"
                    type="button"
                    style={{ padding: '3px 10px', fontSize: 12 }}
                    disabled={removeDriver.isPending}
                    title="Remove this driver's licence details so they can no longer be assigned to a trip. Blocked once they have driven one."
                    onClick={() => {
                      if (
                        window.confirm(
                          `Remove ${d.name} from the driver list? Their user account is not affected — deactivate that under Users & roles.`,
                        )
                      ) {
                        removeDriver.mutate(d.userId)
                      }
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
