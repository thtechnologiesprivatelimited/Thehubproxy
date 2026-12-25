import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'

/**
 * Which item categories each supervisor is responsible for.
 *
 * A supervisor hands the day's pooled packing work out by category: they see
 * only the items to pack in the categories ticked here, and assign them to
 * packers from the app. An item whose category nobody holds is nobody's to hand
 * out — it surfaces on the board's Unassigned list instead.
 *
 * Leaving a supervisor blank means "everything": the same convenience the packer
 * rota uses, so a fresh estate is not blocked behind a screen nobody has filled
 * in.
 */
type SupervisorRow = {
  userId: string
  name: string
  categories: string[]
}

export function SupervisorCategories() {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Record<string, string[]>>({})
  const [saved, setSaved] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['supervisor-categories'],
    queryFn: () =>
      api<{ supervisors: SupervisorRow[]; categories: string[] }>('/api/v1/packing/supervisor-categories'),
    enabled: open,
  })
  const supervisors = query.data?.supervisors ?? []
  const categories = query.data?.categories ?? []

  const save = useMutation({
    mutationFn: (s: SupervisorRow) =>
      api<{ ok: boolean }>(`/api/v1/packing/supervisor-categories/${s.userId}`, {
        method: 'PUT',
        body: { categories: draft[s.userId] ?? s.categories },
      }),
    onSuccess: (_res, s) => {
      setSaved(`${s.name} saved.`)
      void queryClient.invalidateQueries({ queryKey: ['supervisor-categories'] })
    },
  })

  function rowCategories(s: SupervisorRow) {
    return draft[s.userId] ?? s.categories
  }
  function toggle(s: SupervisorRow, category: string) {
    const cur = rowCategories(s)
    const next = cur.includes(category)
      ? cur.filter((c) => c !== category)
      : [...cur, category]
    setDraft({ ...draft, [s.userId]: next })
    setSaved(null)
  }

  return (
    <div className="panel" style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <strong>Supervisor categories</strong>
        <span className="muted" style={{ fontSize: 13 }}>
          {open
            ? 'Each supervisor hands out only the categories ticked here.'
            : 'Who assigns which categories.'}
        </span>
        <span className="toolbar-spacer" />
        <button className="btn-secondary" type="button" onClick={() => setOpen(!open)}>
          {open ? 'Close' : 'Set up'}
        </button>
      </div>

      {open && (
        <>
          {query.error instanceof Error && (
            <div className="alert-error" style={{ marginTop: 10 }}>
              {query.error.message}
            </div>
          )}
          {save.error instanceof Error && (
            <div className="alert-error" style={{ marginTop: 10 }}>
              {save.error.message}
            </div>
          )}
          {saved && (
            <div className="alert-success" style={{ marginTop: 10 }}>
              {saved}
            </div>
          )}

          <p className="muted" style={{ margin: '10px 0', fontSize: 13 }}>
            Leave a supervisor blank to let them see and assign every category.
          </p>

          {categories.length === 0 ? (
            <p className="muted">No item categories yet — add items first.</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Supervisor</th>
                    {categories.map((c) => (
                      <th key={c} style={{ textAlign: 'center' }}>
                        {c}
                      </th>
                    ))}
                    <th style={{ width: 90 }} aria-label="Action" />
                  </tr>
                </thead>
                <tbody>
                  {query.isPending && (
                    <tr>
                      <td colSpan={categories.length + 2} className="muted">
                        Loading…
                      </td>
                    </tr>
                  )}
                  {!query.isPending && supervisors.length === 0 && (
                    <tr>
                      <td colSpan={categories.length + 2} className="muted">
                        Nobody holds the supervisor role yet.
                      </td>
                    </tr>
                  )}
                  {supervisors.map((s) => {
                    const mine = rowCategories(s)
                    const changed =
                      JSON.stringify([...mine].sort()) !== JSON.stringify([...s.categories].sort())
                    return (
                      <tr key={s.userId}>
                        <td>{s.name}</td>
                        {categories.map((c) => (
                          <td key={c} style={{ textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={mine.includes(c)}
                              onChange={() => toggle(s, c)}
                              aria-label={`${s.name} handles ${c}`}
                            />
                          </td>
                        ))}
                        <td>
                          <button
                            className="btn-primary"
                            type="button"
                            style={{ padding: '3px 10px', fontSize: 12 }}
                            disabled={!changed || save.isPending}
                            onClick={() => save.mutate(s)}
                          >
                            Save
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}
