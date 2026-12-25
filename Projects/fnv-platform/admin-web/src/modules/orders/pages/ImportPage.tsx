import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api, ApiError } from '../../../lib/api'
import type { Channel, ImportResponse } from '../../../lib/apiTypes'
import { isoDateLocal } from '../../../lib/format'
import { OrdersNav } from '../components/OrdersNav'

interface UploadVars {
  mode?: 'replace' | 'merge' | 'cancel'
  override?: boolean
}

/** The duplicate 409 carries `duplicate: true` beside the error text. */
function duplicateChoices(err: unknown): string[] | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null
  const d = err.details
  if (d && typeof d === 'object' && (d as Record<string, unknown>).duplicate === true) {
    const choices = (d as Record<string, unknown>).choices
    return Array.isArray(choices) ? choices.map(String) : ['replace', 'merge', 'cancel']
  }
  return null
}

export default function ImportPage() {
  const queryClient = useQueryClient()

  const [channelId, setChannelId] = useState('')
  const [fulfilmentDate, setFulfilmentDate] = useState(isoDateLocal(1))
  const [file, setFile] = useState<File | null>(null)

  const [choices, setChoices] = useState<string[] | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [override, setOverride] = useState(false)
  const [result, setResult] = useState<{ mode?: string; res: ImportResponse } | null>(null)

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const channels = channelsQuery.data?.channels ?? []

  const upload = useMutation({
    mutationFn: ({ mode, override }: UploadVars) => {
      const fd = new FormData()
      fd.append('file', file!)
      fd.append('channelId', channelId)
      fd.append('fulfilmentDate', fulfilmentDate)
      if (mode) fd.append('mode', mode)
      if (override) fd.append('override', '1')
      return api<ImportResponse>('/api/v1/imports', { body: fd })
    },
    onSuccess: (res, vars) => {
      setResult({ mode: vars.mode, res })
      setChoices(null)
      setBlocked(false)
      setOverride(false)
      void queryClient.invalidateQueries({ queryKey: ['indents'] })
      void queryClient.invalidateQueries({ queryKey: ['requirements'] })
      void queryClient.invalidateQueries({ queryKey: ['quarantine'] })
    },
    onError: (err, vars) => {
      const dup = duplicateChoices(err)
      if (dup) {
        setChoices(dup)
        setBlocked(false)
        return
      }
      if (err instanceof ApiError && err.status === 409 && vars.mode === 'replace') {
        // Replace refused because purchasing already started on the old indent.
        setChoices(null)
        setBlocked(true)
      }
    },
  })

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!file) return
    setResult(null)
    setChoices(null)
    setBlocked(false)
    setOverride(false)
    upload.mutate({})
  }

  const error = upload.error instanceof Error ? upload.error : null
  const isStructural = error instanceof ApiError && error.status === 400

  const summary = result?.res.summary

  return (
    <>
      <OrdersNav />

      <form className="panel" onSubmit={onSubmit}>
        <p className="panel-title">Import a channel order file</p>

        {error !== null && choices === null && !blocked && (
          <div className="alert-error">
            {isStructural && <strong>The file could not be read. </strong>}
            {error.message}
          </div>
        )}

        <div className="form-grid">
          <label className="field">
            Channel
            <select
              className="input"
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              required
            >
              <option value="">Select channel</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Fulfilment date
            <input
              className="input"
              type="date"
              value={fulfilmentDate}
              onChange={(e) => setFulfilmentDate(e.target.value)}
              required
            />
            <span className="helper-text">
              Channels usually send the day-after-tomorrow (D+1) order file.
            </span>
          </label>
          <label className="field">
            Order file (.xlsx)
            <input
              className="input"
              type="file"
              accept=".xlsx,.xls"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              required
            />
          </label>
        </div>
        <div className="form-actions">
          <button
            className="btn-primary"
            type="submit"
            disabled={upload.isPending || !channelId || !file}
          >
            {upload.isPending ? 'Uploading…' : 'Upload & import'}
          </button>
        </div>
      </form>

      {choices && (
        <div className="panel" style={{ borderColor: 'var(--warn-text)' }}>
          <p className="panel-title">This channel already has an indent for {fulfilmentDate}</p>
          <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
            {error?.message} What should happen with the new file?
          </p>
          <div className="form-actions" style={{ marginTop: 0 }}>
            {choices.includes('replace') && (
              <button
                className="btn-primary"
                type="button"
                disabled={upload.isPending}
                onClick={() => upload.mutate({ mode: 'replace' })}
              >
                Replace existing
              </button>
            )}
            {choices.includes('merge') && (
              <button
                className="btn-secondary"
                type="button"
                disabled={upload.isPending}
                onClick={() => upload.mutate({ mode: 'merge' })}
              >
                Merge rows in
              </button>
            )}
            {choices.includes('cancel') && (
              <button
                className="btn-secondary"
                type="button"
                disabled={upload.isPending}
                onClick={() => upload.mutate({ mode: 'cancel' })}
              >
                Cancel import
              </button>
            )}
          </div>
        </div>
      )}

      {blocked && (
        <div className="panel" style={{ borderColor: 'var(--warn-text)' }}>
          <p className="panel-title">Replace is blocked</p>
          <div className="alert-warn">{error?.message}</div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={override}
              onChange={(e) => setOverride(e.target.checked)}
            />
            Admin override — purchasing already started
          </label>
          <div className="form-actions">
            <button
              className="btn-primary"
              type="button"
              disabled={!override || upload.isPending}
              onClick={() => upload.mutate({ mode: 'replace', override: true })}
            >
              {upload.isPending ? 'Replacing…' : 'Replace anyway'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setBlocked(false)}>
              Keep existing indent
            </button>
          </div>
        </div>
      )}

      {result && result.mode === 'cancel' && (
        <div className="alert-warn">
          Import cancelled — the existing indent was kept and the new file discarded.
        </div>
      )}

      {result && summary && result.mode !== 'cancel' && (
        <>
          <h2 className="section-title">Import result</h2>
          <div className="metric-grid">
            <div className="metric-card">
              <p className="metric-label">Rows read</p>
              <p className="metric-value">{summary.rowsRead}</p>
              <p className="metric-sub">in the uploaded file</p>
            </div>
            <div className="metric-card">
              <p className="metric-label">Matched</p>
              <p className="metric-value">{summary.matched}</p>
              <p className="metric-sub">mapped to known items</p>
            </div>
            <div className="metric-card">
              <p className="metric-label">Quarantined</p>
              <p className="metric-value">{summary.quarantined}</p>
              <p className="metric-sub">
                {summary.quarantined > 0 ? (
                  <Link to={`/orders/quarantine?date=${fulfilmentDate}`}>resolve now →</Link>
                ) : (
                  'nothing pending'
                )}
              </p>
            </div>
            <div className="metric-card">
              <p className="metric-label">Rejected</p>
              <p className="metric-value">{summary.rejected.length}</p>
              <p className="metric-sub">rows we could not accept</p>
            </div>
          </div>

          {summary.rejected.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th className="num">Row</th>
                    <th>Why it was rejected</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.rejected.map((r) => (
                    <tr key={r.RowNumber}>
                      <td className="num">{r.RowNumber}</td>
                      <td>{r.Reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  )
}
