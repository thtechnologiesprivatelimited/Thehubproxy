import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { Channel } from '../../../lib/apiTypes'

/**
 * Which channels each packer works.
 *
 * Generation used to deal every line to whoever was lightest, over everybody on
 * shift, and the only way to keep a packer to one marketplace was to hand-build
 * a work order picking a channel and a store on every line. That is the lengthy
 * step this replaces: the channel is a property of the person, set once here.
 *
 * Assignment then deals each line only among the packers who work its channel,
 * still balancing on quantity within that pool — so two Blinkit packers share
 * Blinkit's weight evenly, and neither ever sees a Flipkart line.
 *
 * Leaving everybody blank is a valid state and means "as before": generation
 * deals to all packers. It is only once somebody has channels that the rota is
 * enforced — otherwise shipping this would have refused to generate anything
 * until a screen nobody had seen was filled in.
 */
type PackerRotaRow = {
  userId: string
  name: string
  phone: string
  status: string
  roles: string[]
  channelIds: string[]
}

export function PackerRota() {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Record<string, string[]>>({})
  const [saved, setSaved] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['packing-rota'],
    queryFn: () => api<{ packers: PackerRotaRow[] }>('/api/v1/packing/rota'),
    enabled: open,
  })
  const packers = query.data?.packers ?? []

  // Fetched here rather than taken as a prop: the page's own channels query is
  // gated on the manual work-order builder being open, so this panel rendered
  // with zero channel columns and no way to tick anything. Owning the query
  // keeps the panel working wherever it is placed.
  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
    enabled: open,
  })
  const channels = channelsQuery.data?.channels ?? []

  const save = useMutation({
    mutationFn: (p: PackerRotaRow) =>
      api<{ ok: boolean; channels: number }>(`/api/v1/packing/rota/${p.userId}`, {
        method: 'PUT',
        body: { channelIds: draft[p.userId] ?? p.channelIds },
      }),
    onSuccess: (_res, p) => {
      setSaved(`${p.name} saved.`)
      void queryClient.invalidateQueries({ queryKey: ['packing-rota'] })
    },
  })

  function rowChannels(p: PackerRotaRow) {
    return draft[p.userId] ?? p.channelIds
  }
  function toggle(p: PackerRotaRow, channelId: string) {
    const cur = rowChannels(p)
    const next = cur.includes(channelId)
      ? cur.filter((c) => c !== channelId)
      : [...cur, channelId]
    setDraft({ ...draft, [p.userId]: next })
    setSaved(null)
  }

  // Which channels nobody works. Shown before generation refuses, so the gap is
  // fixable here rather than discovered as an error on the way out the door.
  const covered = new Set(packers.flatMap((p) => rowChannels(p)))
  const anyAssigned = packers.some((p) => rowChannels(p).length > 0)
  const uncovered = anyAssigned ? channels.filter((c) => !covered.has(c.id)) : []

  return (
    <div className="panel" style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <strong>Packer channels</strong>
        <span className="muted" style={{ fontSize: 13 }}>
          {open
            ? 'Each packer only receives work for the channels ticked here.'
            : 'Who packs which marketplace.'}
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

          {uncovered.length > 0 && (
            /* Generation refuses in this state rather than packing what it can:
               a marketplace whose orders are silently never packed is the worst
               outcome available, and nobody reads a warning on a green result. */
            <div className="alert-warn" style={{ marginTop: 10 }}>
              <strong>Nobody packs {uncovered.map((c) => c.name).join(', ')}.</strong> If there
              is work for {uncovered.length === 1 ? 'it' : 'them'}, generating will be refused
              until someone is assigned.
            </div>
          )}

          <p className="muted" style={{ margin: '10px 0', fontSize: 13 }}>
            Leave everybody blank to keep the old behaviour, where work is shared across all
            packers regardless of channel.
          </p>

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Packer</th>
                  {channels.map((c) => (
                    <th key={c.id} style={{ textAlign: 'center' }}>
                      {c.name}
                    </th>
                  ))}
                  <th style={{ width: 90 }} aria-label="Action" />
                </tr>
              </thead>
              <tbody>
                {query.isPending && (
                  <tr>
                    <td colSpan={channels.length + 2} className="muted">
                      Loading…
                    </td>
                  </tr>
                )}
                {!query.isPending && packers.length === 0 && (
                  <tr>
                    <td colSpan={channels.length + 2} className="muted">
                      Nobody holds the packer role yet.
                    </td>
                  </tr>
                )}
                {packers.map((p) => {
                  const mine = rowChannels(p)
                  const changed =
                    JSON.stringify([...mine].sort()) !== JSON.stringify([...p.channelIds].sort())
                  return (
                    <tr key={p.userId}>
                      <td>
                        {p.name}{' '}
                        {/* A person can pack and drive; showing every role they
                            hold explains why somebody unexpected is listed. */}
                        {p.roles.map((r) => (
                          <span key={r} className="chip" style={{ marginLeft: 4 }}>
                            {r}
                          </span>
                        ))}
                      </td>
                      {channels.map((c) => (
                        <td key={c.id} style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            checked={mine.includes(c.id)}
                            onChange={() => toggle(p, c.id)}
                            aria-label={`${p.name} packs ${c.name}`}
                          />
                        </td>
                      ))}
                      <td>
                        <button
                          className="btn-primary"
                          type="button"
                          style={{ padding: '3px 10px', fontSize: 12 }}
                          disabled={!changed || save.isPending}
                          onClick={() => save.mutate(p)}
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
        </>
      )}
    </div>
  )
}
