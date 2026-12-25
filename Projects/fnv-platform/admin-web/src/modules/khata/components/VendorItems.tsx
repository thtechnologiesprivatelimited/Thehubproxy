import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'

/**
 * Everything a vendor supplies, editable in one pass.
 *
 * The same item_vendors set the item screen edits, read the other way round.
 * That screen answers "who can supply this item" and is right for an exception;
 * this one answers "what does this trader sell", which is the shape the truth
 * actually has — one vendor, forty items — and is what makes setting them up
 * fast.
 *
 * Two things worth knowing:
 *
 *   - Saving sends a DELTA, not the visible set. The list is the whole
 *     catalogue, so sending back "these are the ticked ones" would mean
 *     somebody who searched "tomato" and saved had just unassigned everything
 *     else on the books.
 *
 *   - "Usually buy here" is one vendor per item. Ticking it takes the title
 *     from whoever held it, and the screen says whose it was rather than
 *     letting it change silently.
 */
type VendorItem = {
  itemId: string
  nameEn: string
  nameHi: string
  productCode: string
  baseUom: string
  assigned: boolean
  preferred: boolean
  preferredElsewhere: string
}

export function VendorItems({
  vendorId,
  vendorName,
  onClose,
}: {
  vendorId: string
  vendorName: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [q, setQ] = useState('')
  const [onlyAssigned, setOnlyAssigned] = useState(false)
  // Pending ticks, applied on save. Held apart from the server state so a
  // half-finished edit is never half-saved.
  const [assign, setAssign] = useState<Record<string, boolean>>({})
  const [prefer, setPrefer] = useState<Record<string, boolean>>({})
  const [saved, setSaved] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['vendor-items', vendorId],
    queryFn: () => api<{ items: VendorItem[] }>(`/api/v1/vendors/${vendorId}/items`),
  })
  const items = query.data?.items ?? []

  const isAssigned = (i: VendorItem) => assign[i.itemId] ?? i.assigned
  const isPreferred = (i: VendorItem) => prefer[i.itemId] ?? i.preferred

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return items.filter((i) => {
      if (onlyAssigned && !isAssigned(i)) return false
      if (!needle) return true
      return (
        i.nameEn.toLowerCase().includes(needle) ||
        i.nameHi.toLowerCase().includes(needle) ||
        i.productCode.toLowerCase().includes(needle)
      )
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, q, onlyAssigned, assign])

  const dirty =
    Object.keys(assign).some((k) => assign[k] !== items.find((i) => i.itemId === k)?.assigned) ||
    Object.keys(prefer).some((k) => prefer[k] !== items.find((i) => i.itemId === k)?.preferred)

  const save = useMutation({
    mutationFn: () => {
      const body = {
        assign: [] as string[],
        unassign: [] as string[],
        prefer: [] as string[],
        unprefer: [] as string[],
      }
      for (const i of items) {
        const wantAssigned = isAssigned(i)
        if (wantAssigned !== i.assigned) (wantAssigned ? body.assign : body.unassign).push(i.itemId)
        const wantPreferred = isPreferred(i)
        if (wantPreferred !== i.preferred) (wantPreferred ? body.prefer : body.unprefer).push(i.itemId)
      }
      return api<{ assigned: number; unassigned: number }>(`/api/v1/vendors/${vendorId}/items`, {
        body,
      })
    },
    onSuccess: (res) => {
      setAssign({})
      setPrefer({})
      setSaved(
        `Saved — ${res.assigned} added, ${res.unassigned} removed for ${vendorName}.`,
      )
      void queryClient.invalidateQueries()
    },
  })

  const assignedCount = items.filter(isAssigned).length

  return (
    <div className="panel" style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <strong>{vendorName} — items supplied</strong>
        <span className="chip">{assignedCount}</span>
        <span className="toolbar-spacer" />
        <button
          className="btn-primary"
          type="button"
          disabled={!dirty || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? 'Saving…' : 'Save changes'}
        </button>
        <button className="btn-secondary" type="button" onClick={onClose}>
          Close
        </button>
      </div>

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

      <div className="toolbar" style={{ marginTop: 10 }}>
        <input
          className="input"
          style={{ maxWidth: 260 }}
          placeholder="Search items…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <label className="field" style={{ margin: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={onlyAssigned}
              onChange={(e) => setOnlyAssigned(e.target.checked)}
            />
            Only what they supply
          </span>
        </label>
      </div>

      <p className="muted" style={{ margin: '8px 0', fontSize: 13 }}>
        Tick everything this vendor sells. Mark one as <em>usually buy here</em> and the buy
        screen will offer them first for that item — the buyer can still pick anyone else.
      </p>

      <div className="table-wrap" style={{ maxHeight: 420, overflowY: 'auto' }}>
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 90 }}>Supplies</th>
              <th>Item</th>
              <th style={{ width: 170 }}>Usually buy here</th>
            </tr>
          </thead>
          <tbody>
            {query.isPending && (
              <tr>
                <td colSpan={3} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {!query.isPending && visible.length === 0 && (
              <tr>
                <td colSpan={3} className="muted">
                  Nothing matches.
                </td>
              </tr>
            )}
            {visible.map((i) => (
              <tr key={i.itemId}>
                <td style={{ textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={isAssigned(i)}
                    onChange={(e) => {
                      setAssign({ ...assign, [i.itemId]: e.target.checked })
                      // Unticking a supplier cannot leave them the usual one.
                      if (!e.target.checked) setPrefer({ ...prefer, [i.itemId]: false })
                    }}
                    aria-label={`${vendorName} supplies ${i.nameEn}`}
                  />
                </td>
                <td>
                  {i.nameEn}{' '}
                  <span className="muted" style={{ fontSize: 12 }}>
                    {i.productCode} · {i.baseUom}
                  </span>
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={isPreferred(i)}
                    disabled={!isAssigned(i)}
                    onChange={(e) => {
                      setPrefer({ ...prefer, [i.itemId]: e.target.checked })
                      if (e.target.checked) setAssign({ ...assign, [i.itemId]: true })
                    }}
                    aria-label={`Usually buy ${i.nameEn} from ${vendorName}`}
                  />
                  {i.preferredElsewhere && !isPreferred(i) && (
                    /* Whose title this would take. Silence here would make the
                       other vendor's setting vanish without explanation. */
                    <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}>
                      now {i.preferredElsewhere}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
