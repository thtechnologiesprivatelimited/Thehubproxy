import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { CrmEntityType, CrmReminder } from '../../../lib/apiTypes'
import { formatDateTime } from '../../../lib/format'
import { CrmNav } from '../components/CrmNav'
import { EntityPicker, useCrmEntities } from '../components/entities'

const EMPTY_FORM = {
  entityType: 'channel' as CrmEntityType,
  entityId: '',
  title: '',
  due: '',
}

export default function RemindersPage() {
  const queryClient = useQueryClient()
  const entities = useCrmEntities()
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)

  // All reminders, open first — done ones stay visible so the checkbox
  // flow reads naturally (and can be unticked to reopen).
  const remindersQuery = useQuery({
    queryKey: ['crm-reminders'],
    queryFn: () => api<{ reminders: CrmReminder[] }>('/api/v1/crm/reminders'),
  })
  const reminders = remindersQuery.data?.reminders ?? []
  const openCount = reminders.filter((r) => r.status === 'open').length

  const createReminder = useMutation({
    mutationFn: (body: typeof EMPTY_FORM) =>
      api<{ id: string }>('/api/v1/crm/reminders', {
        body: {
          entityType: body.entityType,
          entityId: body.entityId,
          title: body.title,
          dueAt: new Date(body.due).toISOString(),
        },
      }),
    onSuccess: () => {
      setForm(EMPTY_FORM)
      setShowForm(false)
      void queryClient.invalidateQueries({ queryKey: ['crm-reminders'] })
    },
  })

  const toggleReminder = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'done' | 'open' }) =>
      api<{ ok: boolean }>(`/api/v1/crm/reminders/${id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['crm-reminders'] })
    },
  })

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    createReminder.mutate(form)
  }

  return (
    <>
      <CrmNav />

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>
          Reminders{' '}
          <span className="muted" style={{ fontWeight: 400 }}>
            — {openCount} open
          </span>
        </h2>
        <span className="toolbar-spacer" />
        <button className="btn-primary" type="button" onClick={() => setShowForm((v) => !v)}>
          {showForm ? 'Close' : 'New reminder'}
        </button>
      </div>

      {showForm && (
        <form className="panel" onSubmit={onCreate}>
          <p className="panel-title">New reminder</p>
          {createReminder.error instanceof Error && (
            <div className="alert-error">{createReminder.error.message}</div>
          )}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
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
            <label className="field" style={{ flex: 1, minWidth: 220 }}>
              Title
              <input
                className="input"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="Renew rate card"
                required
              />
            </label>
            <label className="field">
              Due
              <input
                className="input"
                type="datetime-local"
                style={{ width: 200 }}
                value={form.due}
                onChange={(e) => setForm({ ...form, due: e.target.value })}
                required
              />
            </label>
          </div>
          <div className="form-actions">
            <button
              className="btn-primary"
              type="submit"
              disabled={createReminder.isPending || form.entityId === ''}
            >
              {createReminder.isPending ? 'Creating…' : 'Create reminder'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {remindersQuery.error instanceof Error && (
        <div className="alert-error">{remindersQuery.error.message}</div>
      )}
      {toggleReminder.error instanceof Error && (
        <div className="alert-error">{toggleReminder.error.message}</div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 40 }} aria-label="Done" />
              <th>Reminder</th>
              <th>For</th>
              <th>Due</th>
              <th>Assignee</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {remindersQuery.isPending && (
              <tr>
                <td colSpan={6} className="muted">Loading…</td>
              </tr>
            )}
            {!remindersQuery.isPending && reminders.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">No reminders — add one for a follow-up.</td>
              </tr>
            )}
            {reminders.map((r) => (
              <tr key={r.id}>
                <td>
                  <input
                    type="checkbox"
                    checked={r.status === 'done'}
                    disabled={toggleReminder.isPending}
                    aria-label={`Mark "${r.title}" ${r.status === 'done' ? 'open' : 'done'}`}
                    onChange={(e) =>
                      toggleReminder.mutate({
                        id: r.id,
                        status: e.target.checked ? 'done' : 'open',
                      })
                    }
                  />
                </td>
                <td style={r.status === 'done' ? { textDecoration: 'line-through' } : undefined}>
                  {r.title}
                </td>
                <td>
                  <span className="chip">{r.entityType}</span>{' '}
                  {entities.labelFor(r.entityType, r.entityId)}
                </td>
                <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                  {formatDateTime(r.dueAt)}
                </td>
                <td className="muted">{r.assigneeName ?? '—'}</td>
                <td>
                  {r.overdue ? (
                    <span className="pill pill-red">Overdue</span>
                  ) : r.status === 'done' ? (
                    <span className="pill pill-green">Done</span>
                  ) : (
                    <span className="pill pill-brand">Open</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
