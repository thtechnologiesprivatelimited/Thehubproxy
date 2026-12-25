import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import type { FormEvent, MouseEvent } from 'react'
import { api } from '../../../lib/api'
import type { Channel } from '../../../lib/apiTypes'

/** "store_code" → "Store code" for the id-scheme chip. */
function humanize(value: string): string {
  const words = value.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const EMPTY_FORM = { name: '', code: '', idScheme: 'own' }

export default function ChannelsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data, isPending, error } = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })

  const channels = data?.channels ?? []

  // Create a channel (FR-CHN-01). Backend defaults the adapter and starts it
  // with no import format — the operator maps columns afterward via "Import
  // format". A duplicate code comes back as a 409 surfaced in the form alert.
  const [form, setForm] = useState(EMPTY_FORM)
  const createChannel = useMutation({
    mutationFn: (body: typeof EMPTY_FORM) => api<{ id: string }>('/api/v1/channels', { body }),
    onSuccess: () => {
      setForm(EMPTY_FORM)
      void queryClient.invalidateQueries({ queryKey: ['channels'] })
    },
  })

  function onCreateChannel(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    createChannel.mutate({ ...form, name: form.name.trim(), code: form.code.trim() })
  }

  // Guarded hard-delete (FR-CHN-06). A channel with stores or transactional
  // history is blocked with a 409; only a freshly-created empty channel can be
  // removed. The 409 message surfaces in the alert above the table.
  const deleteChannel = useMutation({
    mutationFn: (c: Channel) =>
      api<{ ok: boolean }>(`/api/v1/channels/${c.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['channels'] })
    },
  })

  function onDeleteChannel(e: MouseEvent, c: Channel) {
    e.stopPropagation()
    if (window.confirm(`Delete channel ${c.name}? This cannot be undone.`)) {
      deleteChannel.mutate(c)
    }
  }

  // Reversible enable/disable (FR-TEN-04). A disabled channel stops accepting
  // imports (enforced server-side) while its stores and history stay intact.
  const toggleStatus = useMutation({
    mutationFn: (c: Channel) =>
      api<{ ok: boolean }>(`/api/v1/channels/${c.id}`, {
        method: 'PATCH',
        body: { status: c.status === 'active' ? 'inactive' : 'active' },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['channels'] })
    },
  })

  function onToggleStatus(e: MouseEvent, c: Channel) {
    e.stopPropagation()
    toggleStatus.mutate(c)
  }

  return (
    <>
      <h2 className="section-title">Sales channels</h2>
      {error instanceof Error && <div className="alert-error">{error.message}</div>}
      {deleteChannel.error instanceof Error && (
        <div className="alert-error">{deleteChannel.error.message}</div>
      )}
      {toggleStatus.error instanceof Error && (
        <div className="alert-error">{toggleStatus.error.message}</div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Channel</th>
              <th>Code</th>
              <th>Id scheme</th>
              <th>Adapter</th>
              <th>Format</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {isPending && (
              <tr>
                <td colSpan={7} className="muted">Loading…</td>
              </tr>
            )}
            {!isPending && channels.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">No channels configured yet — add one below.</td>
              </tr>
            )}
            {channels.map((c) => (
              <tr key={c.id} className="row-link" onClick={() => navigate(`/channels/${c.id}`)}>
                <td>{c.name}</td>
                <td>{c.code}</td>
                <td>
                  <span className="pill pill-brand">{humanize(c.idScheme)}</span>
                </td>
                <td>
                  <span className="chip">{c.adapterKey}</span>
                </td>
                <td>{c.activeFormatVersion ?? '—'}</td>
                <td>
                  <span className={`pill ${c.status === 'active' ? 'pill-green' : 'pill-amber'}`}>
                    {humanize(c.status)}
                  </span>
                </td>
                <td>
                  <button
                    className="btn-secondary"
                    type="button"
                    title="Map this marketplace's spreadsheet columns"
                    onClick={(e) => {
                      e.stopPropagation()
                      navigate(`/channels/${c.id}/format`)
                    }}
                  >
                    Import format
                  </button>{' '}
                  <button
                    className="btn-secondary"
                    type="button"
                    disabled={toggleStatus.isPending}
                    onClick={(e) => onToggleStatus(e, c)}
                  >
                    {c.status === 'active' ? 'Disable' : 'Enable'}
                  </button>{' '}
                  <button
                    className="btn-secondary"
                    type="button"
                    style={{ color: '#a13232' }}
                    disabled={deleteChannel.isPending}
                    onClick={(e) => onDeleteChannel(e, c)}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="helper-text" style={{ marginTop: 8 }}>
        Click a channel to manage its stores, or use <strong>Import format</strong> to map the
        columns of the order files it sends.
      </p>

      <form className="panel" style={{ marginTop: 16 }} onSubmit={onCreateChannel}>
        <p className="panel-title">New channel</p>
        {createChannel.error instanceof Error && (
          <div className="alert-error">{createChannel.error.message}</div>
        )}
        <div className="form-grid">
          <label className="field">
            Name
            <input
              className="input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Blinkit"
              required
            />
          </label>
          <label className="field">
            Code
            <input
              className="input"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              placeholder="BLINKIT"
              required
            />
          </label>
          <label className="field">
            Id scheme
            <select
              className="input"
              value={form.idScheme}
              onChange={(e) => setForm({ ...form, idScheme: e.target.value })}
            >
              <option value="own">Own store codes</option>
              <option value="ean">EAN barcodes</option>
            </select>
          </label>
        </div>
        <div className="form-actions">
          <button className="btn-primary" type="submit" disabled={createChannel.isPending}>
            {createChannel.isPending ? 'Creating…' : 'Create channel'}
          </button>
        </div>
        <p className="helper-text" style={{ marginTop: 8 }}>
          After creating, open the channel to add its stores and use <strong>Import format</strong>{' '}
          to map its order-file columns.
        </p>
      </form>
    </>
  )
}
