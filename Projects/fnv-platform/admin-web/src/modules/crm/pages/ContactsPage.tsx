import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { CrmContact, CrmEntityType } from '../../../lib/apiTypes'
import { CrmNav } from '../components/CrmNav'
import { EntityPicker, useCrmEntities } from '../components/entities'

const EMPTY_FORM = {
  entityType: 'channel' as CrmEntityType,
  entityId: '',
  name: '',
  roleTitle: '',
  phone: '',
  email: '',
  notes: '',
}

export default function ContactsPage() {
  const queryClient = useQueryClient()
  const entities = useCrmEntities()

  const [filterType, setFilterType] = useState<'' | CrmEntityType>('')
  const [filterId, setFilterId] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)

  const query = new URLSearchParams()
  if (filterType) query.set('entityType', filterType)
  if (filterType && filterId) query.set('entityId', filterId)
  const qs = query.toString()

  const contactsQuery = useQuery({
    queryKey: ['crm-contacts', filterType, filterType ? filterId : ''],
    queryFn: () => api<{ contacts: CrmContact[] }>(`/api/v1/contacts${qs ? `?${qs}` : ''}`),
  })
  const contacts = contactsQuery.data?.contacts ?? []

  const createContact = useMutation({
    mutationFn: (body: typeof EMPTY_FORM) => api<{ id: string }>('/api/v1/contacts', { body }),
    onSuccess: () => {
      setForm(EMPTY_FORM)
      setShowForm(false)
      void queryClient.invalidateQueries({ queryKey: ['crm-contacts'] })
    },
  })

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    createContact.mutate(form)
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
        <span className="toolbar-spacer" />
        <button className="btn-primary" type="button" onClick={() => setShowForm((v) => !v)}>
          {showForm ? 'Close' : 'New contact'}
        </button>
      </div>

      {showForm && (
        <form className="panel" onSubmit={onCreate}>
          <p className="panel-title">New contact</p>
          {createContact.error instanceof Error && (
            <div className="alert-error">{createContact.error.message}</div>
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
          <div className="form-grid">
            <label className="field">
              Name
              <input
                className="input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Priya Nair"
                required
              />
            </label>
            <label className="field">
              Role / title
              <input
                className="input"
                value={form.roleTitle}
                onChange={(e) => setForm({ ...form, roleTitle: e.target.value })}
                placeholder="Category manager"
              />
            </label>
            <label className="field">
              Phone
              <input
                className="input"
                type="tel"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="98765 43210"
              />
            </label>
            <label className="field">
              Email
              <input
                className="input"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="name@example.com"
              />
            </label>
            <label className="field field-wide">
              Notes
              <input
                className="input"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Prefers WhatsApp before 11 am"
              />
            </label>
          </div>
          <div className="form-actions">
            <button
              className="btn-primary"
              type="submit"
              disabled={createContact.isPending || form.entityId === ''}
            >
              {createContact.isPending ? 'Creating…' : 'Create contact'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {contactsQuery.error instanceof Error && (
        <div className="alert-error">{contactsQuery.error.message}</div>
      )}
      {contactsQuery.isPending && <p className="muted">Loading…</p>}
      {!contactsQuery.isPending && contacts.length === 0 && (
        <div className="placeholder">
          <h2>No contacts</h2>
          <p>Nobody saved for this filter yet — add the people you call at each channel, store and vendor.</p>
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
          gap: 12,
        }}
      >
        {contacts.map((c) => (
          <div key={c.id} className="panel" style={{ margin: 0 }}>
            <p className="panel-title" style={{ marginBottom: 2 }}>
              {c.name}
            </p>
            {c.roleTitle !== '' && (
              <p className="muted" style={{ margin: '0 0 8px', fontSize: 12 }}>
                {c.roleTitle}
              </p>
            )}
            <p style={{ margin: '0 0 2px', fontSize: 13 }}>
              <span className="chip">{c.entityType}</span>{' '}
              {entities.labelFor(c.entityType, c.entityId)}
            </p>
            {c.phone !== '' && (
              <p style={{ margin: '6px 0 0', fontSize: 13 }}>{c.phone}</p>
            )}
            {c.email !== '' && (
              <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>{c.email}</p>
            )}
            {c.notes !== '' && (
              <p className="helper-text" style={{ marginTop: 8 }}>{c.notes}</p>
            )}
          </div>
        ))}
      </div>
    </>
  )
}
