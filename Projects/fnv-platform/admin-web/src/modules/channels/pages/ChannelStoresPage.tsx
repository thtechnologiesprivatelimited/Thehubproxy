import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { Channel, ChannelStore, StoreReportRow } from '../../../lib/apiTypes'

const EMPTY_FORM = { storeCode: '', name: '', city: '', address: '' }
type EditForm = { name: string; city: string; address: string }

export default function ChannelStoresPage() {
  const { id } = useParams<{ id: string }>()
  const queryClient = useQueryClient()
  const [form, setForm] = useState(EMPTY_FORM)
  // The store currently open for inline edit, plus its working draft.
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<EditForm>({ name: '', city: '', address: '' })

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const channel = channelsQuery.data?.channels.find((c) => c.id === id)

  const storesQuery = useQuery({
    queryKey: ['channels', id, 'stores'],
    queryFn: () => api<{ stores: ChannelStore[] }>(`/api/v1/channels/${id}/stores`),
    enabled: id !== undefined,
  })
  const stores = storesQuery.data?.stores ?? []

  const addStore = useMutation({
    mutationFn: (body: typeof EMPTY_FORM) =>
      api<{ id: string }>(`/api/v1/channels/${id}/stores`, { body }),
    onSuccess: () => {
      setForm(EMPTY_FORM)
      void queryClient.invalidateQueries({ queryKey: ['channels', id, 'stores'] })
    },
  })

  // Save inline edits (name/city/address) via PATCH.
  const saveEdit = useMutation({
    mutationFn: ({ storeId, body }: { storeId: string; body: EditForm }) =>
      api<{ ok: boolean }>(`/api/v1/channels/${id}/stores/${storeId}`, {
        method: 'PATCH',
        body,
      }),
    onSuccess: () => {
      setEditingId(null)
      void queryClient.invalidateQueries({ queryKey: ['channels', id, 'stores'] })
    },
  })

  // Toggle active/inactive inline. Deactivating is a reversible soft state —
  // the store and its order history are never removed, just excluded from
  // future import mapping until reactivated (FR-CHN-03).
  const toggleStatus = useMutation({
    mutationFn: (s: ChannelStore) =>
      api<{ ok: boolean }>(`/api/v1/channels/${id}/stores/${s.id}`, {
        method: 'PATCH',
        body: { status: s.status === 'active' ? 'inactive' : 'active' },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['channels', id, 'stores'] })
    },
  })

  // Guarded hard-delete (FR-CHN-06). Blocked with a 409 when the store carries
  // order/dispatch/invoice history — the message points to deactivate instead.
  const deleteStore = useMutation({
    mutationFn: (s: ChannelStore) =>
      api<{ ok: boolean }>(`/api/v1/channels/${id}/stores/${s.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['channels', id, 'stores'] })
    },
  })

  // Store performance — trailing 30 days (FR-CHN-07).
  const reportQuery = useQuery({
    queryKey: ['channels', id, 'store-report'],
    queryFn: () => api<{ rows: StoreReportRow[] }>(`/api/v1/channels/${id}/store-report`),
    enabled: id !== undefined,
  })
  const report = reportQuery.data?.rows ?? []

  function onDeleteStore(s: ChannelStore) {
    if (window.confirm(`Delete store ${s.storeCode}? This cannot be undone.`)) {
      deleteStore.mutate(s)
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    addStore.mutate(form)
  }

  function startEdit(s: ChannelStore) {
    setEditingId(s.id)
    setEditForm({ name: s.name, city: s.city, address: s.address })
  }

  function onSaveEdit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (editingId) saveEdit.mutate({ storeId: editingId, body: editForm })
  }

  return (
    <>
      <Link className="back-link" to="/channels">← All channels</Link>

      <div className="title-row">
        <h2 className="page-title">{channel?.name ?? 'Channel'}</h2>
        {channel && (
          <>
            <span className="chip">{channel.code}</span>
            <span className="chip">{channel.adapterKey}</span>
            <span className="chip">format {channel.activeFormatVersion ?? '—'}</span>
            <span className={`pill ${channel.status === 'active' ? 'pill-green' : 'pill-amber'}`}>
              {channel.status === 'active' ? 'Active' : channel.status}
            </span>
          </>
        )}
      </div>

      <p style={{ margin: '0 0 4px' }}>
        <Link to={`/channels/${id}/articles`}>Articles on this channel →</Link>
      </p>

      <h2 className="section-title">Stores</h2>
      {storesQuery.error instanceof Error && (
        <div className="alert-error">{storesQuery.error.message}</div>
      )}
      {saveEdit.error instanceof Error && (
        <div className="alert-error">{saveEdit.error.message}</div>
      )}
      {toggleStatus.error instanceof Error && (
        <div className="alert-error">{toggleStatus.error.message}</div>
      )}
      {deleteStore.error instanceof Error && (
        <div className="alert-error">{deleteStore.error.message}</div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Store code</th>
              <th>Name</th>
              <th>City</th>
              <th>Address</th>
              <th>Source</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {storesQuery.isPending && (
              <tr>
                <td colSpan={7} className="muted">Loading…</td>
              </tr>
            )}
            {!storesQuery.isPending && stores.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">No stores yet — add the first one below.</td>
              </tr>
            )}
            {stores.map((s) =>
              editingId === s.id ? (
                <tr key={s.id}>
                  <td>{s.storeCode}</td>
                  <td colSpan={5}>
                    <form
                      onSubmit={onSaveEdit}
                      style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
                    >
                      <input
                        className="input"
                        value={editForm.name}
                        onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                        placeholder="Name"
                        aria-label="Store name"
                        required
                      />
                      <input
                        className="input"
                        value={editForm.city}
                        onChange={(e) => setEditForm({ ...editForm, city: e.target.value })}
                        placeholder="City"
                        aria-label="Store city"
                      />
                      <input
                        className="input"
                        value={editForm.address}
                        onChange={(e) => setEditForm({ ...editForm, address: e.target.value })}
                        placeholder="Address"
                        aria-label="Store address"
                      />
                      <button className="btn-primary" type="submit" disabled={saveEdit.isPending}>
                        {saveEdit.isPending ? 'Saving…' : 'Save'}
                      </button>
                      <button
                        className="btn-secondary"
                        type="button"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </form>
                  </td>
                  <td />
                </tr>
              ) : (
                <tr key={s.id}>
                  <td>{s.storeCode}</td>
                  <td>{s.name}</td>
                  <td>{s.city}</td>
                  <td className="muted">{s.address}</td>
                  <td>
                    {s.autoCreated ? (
                      <span className="pill pill-amber" title="Created by an order import — review the details">
                        Auto-created — review
                      </span>
                    ) : (
                      <span className="muted">Manual</span>
                    )}
                  </td>
                  <td>
                    <span className={`pill ${s.status === 'active' ? 'pill-green' : 'pill-amber'}`}>
                      {s.status === 'active' ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn-secondary" type="button" onClick={() => startEdit(s)}>
                        Edit
                      </button>
                      <button
                        className="btn-secondary"
                        type="button"
                        disabled={toggleStatus.isPending}
                        onClick={() => toggleStatus.mutate(s)}
                      >
                        {s.status === 'active' ? 'Deactivate' : 'Reactivate'}
                      </button>
                      <button
                        className="btn-secondary"
                        type="button"
                        style={{ color: '#a13232' }}
                        disabled={deleteStore.isPending}
                        onClick={() => onDeleteStore(s)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>

      <h2 className="section-title" style={{ marginTop: 24 }}>
        Store performance — last 30 days
      </h2>
      {reportQuery.error instanceof Error && (
        <div className="alert-error">{reportQuery.error.message}</div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Store code</th>
              <th>Ordered</th>
              <th>Delivered</th>
              <th>Fill %</th>
            </tr>
          </thead>
          <tbody>
            {reportQuery.isPending && (
              <tr>
                <td colSpan={4} className="muted">Loading…</td>
              </tr>
            )}
            {!reportQuery.isPending && report.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">No stores to report on yet.</td>
              </tr>
            )}
            {report.map((r) => (
              <tr key={r.storeCode}>
                <td>{r.storeCode}</td>
                <td>{r.ordered}</td>
                <td>{r.delivered}</td>
                <td>{r.fillPct === '—' ? r.fillPct : `${r.fillPct}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <form className="panel" style={{ marginTop: 16 }} onSubmit={onSubmit}>
        <p className="panel-title">Add store</p>
        {addStore.error instanceof Error && (
          <div className="alert-error">{addStore.error.message}</div>
        )}
        <div className="form-grid">
          <label className="field">
            Store code
            <input
              className="input"
              value={form.storeCode}
              onChange={(e) => setForm({ ...form, storeCode: e.target.value })}
              placeholder="BLR-KOR-01"
              required
            />
          </label>
          <label className="field">
            Name
            <input
              className="input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Koramangala 5th Block"
              required
            />
          </label>
          <label className="field">
            City
            <input
              className="input"
              value={form.city}
              onChange={(e) => setForm({ ...form, city: e.target.value })}
              placeholder="Bengaluru"
            />
          </label>
          <label className="field field-wide">
            Address
            <input
              className="input"
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="80 Feet Rd, 5th Block"
            />
          </label>
        </div>
        <div className="form-actions">
          <button className="btn-primary" type="submit" disabled={addStore.isPending}>
            {addStore.isPending ? 'Adding…' : 'Add store'}
          </button>
        </div>
      </form>
    </>
  )
}
