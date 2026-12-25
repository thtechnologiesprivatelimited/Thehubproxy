import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { CrmEntityType, CrmNote } from '../../../lib/apiTypes'
import { formatDate } from '../../../lib/format'
import { CrmNav } from '../components/CrmNav'
import { EntityPicker, useCrmEntities } from '../components/entities'

/** "today" / "yesterday" / "3 days ago", falling back to the date. */
function relativeDate(ts: string): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ts
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return formatDate(ts)
}

const EMPTY_FORM = {
  entityType: 'channel' as CrmEntityType,
  entityId: '',
  body: '',
}

export default function NotesPage() {
  const queryClient = useQueryClient()
  const entities = useCrmEntities()

  const [filterType, setFilterType] = useState<'' | CrmEntityType>('')
  const [filterId, setFilterId] = useState('')
  const [form, setForm] = useState(EMPTY_FORM)

  const query = new URLSearchParams()
  if (filterType) query.set('entityType', filterType)
  if (filterType && filterId) query.set('entityId', filterId)
  const qs = query.toString()

  const notesQuery = useQuery({
    queryKey: ['crm-notes', filterType, filterType ? filterId : ''],
    queryFn: () => api<{ notes: CrmNote[] }>(`/api/v1/crm/notes${qs ? `?${qs}` : ''}`),
  })
  const notes = notesQuery.data?.notes ?? []

  const createNote = useMutation({
    mutationFn: (body: typeof EMPTY_FORM) => api<{ id: string }>('/api/v1/crm/notes', { body }),
    onSuccess: () => {
      setForm((prev) => ({ ...prev, body: '' })) // keep the entity for follow-up notes
      void queryClient.invalidateQueries({ queryKey: ['crm-notes'] })
    },
  })

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    createNote.mutate(form)
  }

  return (
    <>
      <CrmNav />

      <div className="toolbar">
        <label className="field">
          Entity type
          <select
            className="input"
            style={{ width: 140 }}
            value={filterType}
            onChange={(e) => {
              setFilterType(e.target.value as '' | CrmEntityType)
              setFilterId('')
            }}
          >
            <option value="">All types</option>
            <option value="channel">Channels</option>
            <option value="store">Stores</option>
            <option value="vendor">Vendors</option>
          </select>
        </label>
        {filterType !== '' && (
          <EntityPicker
            key={filterType}
            type={filterType}
            value={filterId}
            onChange={setFilterId}
            entities={entities}
            emptyLabel="All"
          />
        )}
      </div>

      <form className="panel" onSubmit={onCreate}>
        <p className="panel-title">Add a note</p>
        {createNote.error instanceof Error && (
          <div className="alert-error">{createNote.error.message}</div>
        )}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
          <label className="field">
            For
            <select
              className="input"
              style={{ width: 130 }}
              value={form.entityType}
              onChange={(e) =>
                setForm({ ...form, entityType: e.target.value as CrmEntityType, entityId: '' })
              }
            >
              <option value="channel">Channel</option>
              <option value="store">Store</option>
              <option value="vendor">Vendor</option>
            </select>
          </label>
          <EntityPicker
            key={form.entityType}
            type={form.entityType}
            value={form.entityId}
            onChange={(entityId) => setForm({ ...form, entityId })}
            entities={entities}
          />
        </div>
        <textarea
          className="input"
          rows={3}
          value={form.body}
          onChange={(e) => setForm({ ...form, body: e.target.value })}
          placeholder="What was agreed, promised or flagged…"
          required
          style={{ resize: 'vertical' }}
        />
        <div className="form-actions">
          <button
            className="btn-primary"
            type="submit"
            disabled={createNote.isPending || form.entityId === ''}
          >
            {createNote.isPending ? 'Saving…' : 'Save note'}
          </button>
        </div>
      </form>

      {notesQuery.error instanceof Error && (
        <div className="alert-error">{notesQuery.error.message}</div>
      )}
      {notesQuery.isPending && <p className="muted">Loading…</p>}
      {!notesQuery.isPending && notes.length === 0 && (
        <div className="placeholder">
          <h2>No notes</h2>
          <p>Nothing recorded for this filter yet.</p>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
        {notes.map((n) => (
          <div
            key={n.id}
            style={{
              borderLeft: '2px solid var(--border)',
              padding: '0 0 16px 14px',
              position: 'relative',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: -5,
                top: 4,
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: 'var(--brand-primary)',
              }}
            />
            <p style={{ margin: '0 0 4px', fontSize: 12 }}>
              <strong>{n.authorName ?? '—'}</strong>{' '}
              <span className="muted">· {relativeDate(n.createdAt)}</span>{' '}
              <span className="chip">{n.entityType}</span>{' '}
              <span className="muted">{entities.labelFor(n.entityType, n.entityId)}</span>
            </p>
            <p style={{ margin: 0, fontSize: 13 }}>{n.body}</p>
          </div>
        ))}
      </div>
    </>
  )
}
