import { Fragment, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import { OrdersNav } from '../components/OrdersNav'
import { CONVERSION_UNITS, KNOWN_UNITS } from '../../items/conversions'

/**
 * Every channel mapping, and the unit it is bought in.
 *
 * The purchase unit has been a property of the mapping since ADR 0007 rev 2,
 * but the quarantine screen — where mapping actually happens on a busy morning
 * — had no control for it, so it fell back to "the item's own unit" every time.
 * On this client's data that is 70 mappings of 72, all kg, which is why an
 * indent counted in pieces reached the buyer as a weight.
 *
 * Fixing that screen stops it recurring. This page is the way back for the ones
 * already recorded: the whole book in one list, filtered by default to the
 * mappings nobody ever chose a unit for.
 *
 * Changing a unit here is not a relabelling — the server recomputes the order
 * lines and rebuilds the affected buy lists, from today forward only. Past days
 * record what was actually bought and are left alone.
 */
type MappingRow = {
  linkId: string
  itemId: string
  nameEn: string
  productCode: string
  baseUom: string
  itemStatus: string
  channel: string
  channelName: string
  channelCode: string
  purchaseUom: string
  packQty: string | null
  upcomingRows: number
}

export default function MappingUnitsPage() {
  const queryClient = useQueryClient()
  const [onlyUnset, setOnlyUnset] = useState(true)
  const [draft, setDraft] = useState<Record<string, { uom: string; pack: string }>>({})
  const [saved, setSaved] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ linkId: string; message: string } | null>(null)

  const query = useQuery({
    queryKey: ['channel-links', onlyUnset],
    queryFn: () =>
      api<{ mappings: MappingRow[] }>(`/api/v1/channel-links${onlyUnset ? '?unitSet=0' : ''}`),
  })
  const rows = query.data?.mappings ?? []

  const save = useMutation({
    mutationFn: async (r: MappingRow) => {
      const d = draft[r.linkId] ?? { uom: r.purchaseUom, pack: r.packQty ?? '' }
      return api<{ daysRebuilt: string[]; linesMoved: number }>(
        `/api/v1/items/${r.itemId}/channel-links/${r.linkId}`,
        { method: 'PATCH', body: { purchaseUom: d.uom, packQty: d.pack.trim() } },
      )
    },
    onError: (err, r) => {
      setSaved(null)
      setRowError({
        linkId: r.linkId,
        message: err instanceof Error ? err.message : 'The unit could not be saved.',
      })
    },
    onSuccess: (res, r) => {
      setRowError(null)
      // Saying what moved matters: a unit change that silently rewrites three
      // days of a buy list is the kind of thing an operator should be told
      // about while they still remember doing it.
      setSaved(
        res.linesMoved > 0
          ? `${r.nameEn} · ${r.channelCode} saved — ${res.linesMoved} order line${
              res.linesMoved === 1 ? '' : 's'
            } moved across ${res.daysRebuilt.length} day${
              res.daysRebuilt.length === 1 ? '' : 's'
            }, buy list rebuilt.`
          : `${r.nameEn} · ${r.channelCode} saved. No orders are waiting under this code, so nothing needed rebuilding.`,
      )
      void queryClient.invalidateQueries()
    },
  })

  function rowDraft(r: MappingRow) {
    return draft[r.linkId] ?? { uom: r.purchaseUom, pack: r.packQty ?? '' }
  }
  function setRow(r: MappingRow, patch: Partial<{ uom: string; pack: string }>) {
    setDraft({ ...draft, [r.linkId]: { ...rowDraft(r), ...patch } })
  }

  const unsetCount = rows.filter((r) => r.purchaseUom === '').length

  return (
    <>
      <OrdersNav />

      <div className="toolbar">
        <label className="field" style={{ margin: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={onlyUnset}
              onChange={(e) => setOnlyUnset(e.target.checked)}
            />
            Only mappings with no unit chosen
          </span>
        </label>
      </div>

      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        A mapping with no unit buys in the item&rsquo;s own unit. That is right for produce sold
        by weight and wrong for anything counted — a channel ordering by the piece will appear
        on the buy list in kilos. Changing a unit here recomputes the orders still ahead and
        rebuilds those days&rsquo; buy lists; past days are left as they were bought.
      </p>

      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}
      {saved && <div className="alert-success">{saved}</div>}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Channel</th>
              <th>Their SKU</th>
              <th className="num">Orders waiting</th>
              <th style={{ width: 170 }}>Bought in</th>
              <th style={{ width: 150 }}>One order unit =</th>
              <th style={{ width: 90 }} aria-label="Action" />
            </tr>
          </thead>
          <tbody>
            {query.isPending && (
              <tr>
                <td colSpan={7} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {!query.isPending && rows.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  {onlyUnset
                    ? 'Every mapping has a unit chosen.'
                    : 'No channel mappings yet.'}
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const d = rowDraft(r)
              const buyUom = d.uom || r.baseUom
              // The server refuses a non-base unit without a pack size, because
              // only a person knows how many pieces one ordered pack is.
              const needsPack = buyUom !== r.baseUom && d.pack.trim() === ''
              const changed = d.uom !== r.purchaseUom || d.pack !== (r.packQty ?? '')
              return (
                // Keyed on the Fragment, not the rows: a row plus its error row
                // is one list entry, and keying the children instead makes
                // React rebuild both whenever an error appears.
                <Fragment key={r.linkId}>
                  <tr>
                    <td>
                      {r.nameEn}{' '}
                      <span className="muted" style={{ fontSize: 12 }}>
                        {r.productCode}
                      </span>
                      {r.itemStatus !== 'active' && (
                        <span className="pill pill-amber" style={{ marginLeft: 6 }}>
                          inactive
                        </span>
                      )}
                    </td>
                    <td className="muted">{r.channel}</td>
                    <td>{r.channelCode}</td>
                    <td className="num">
                      {/* Demand already waiting under this code is what makes a
                          wrong unit urgent rather than merely untidy. */}
                      {r.upcomingRows > 0 ? (
                        <span className="pill pill-amber">{r.upcomingRows}</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <select
                        className="input"
                        value={d.uom}
                        onChange={(e) => setRow(r, { uom: e.target.value })}
                      >
                        <option value="">same as item ({r.baseUom})</option>
                        {CONVERSION_UNITS.map((g) => (
                          <optgroup key={g.group} label={g.group}>
                            {g.units.map((u) => (
                              <option key={u} value={u}>
                                {u}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                        {/* An already-saved unit the list does not offer stays
                            selectable so it is never silently rewritten. */}
                        {d.uom !== '' && !KNOWN_UNITS.includes(d.uom) && (
                          <option value={d.uom}>{d.uom}</option>
                        )}
                      </select>
                    </td>
                    <td>
                      <input
                        className="input"
                        type="number"
                        min="0"
                        step="0.001"
                        placeholder={buyUom === r.baseUom ? 'from file' : `? ${buyUom}`}
                        value={d.pack}
                        onChange={(e) => setRow(r, { pack: e.target.value })}
                        style={needsPack ? { borderColor: 'var(--danger)' } : undefined}
                        aria-label={`How many ${buyUom} one ordered unit of ${r.channelCode} is`}
                      />
                    </td>
                    <td>
                      <button
                        className="btn-primary"
                        type="button"
                        style={{ padding: '3px 10px', fontSize: 12 }}
                        disabled={!changed || needsPack || save.isPending}
                        onClick={() => save.mutate(r)}
                        title={
                          needsPack
                            ? `Enter how many ${buyUom} one ordered unit is`
                            : undefined
                        }
                      >
                        Save
                      </button>
                    </td>
                  </tr>
                  {rowError?.linkId === r.linkId && (
                    /* On the row: a refusal shown at the top of a 70-row list
                       is a refusal nobody sees. */
                    <tr>
                      <td colSpan={7} style={{ paddingTop: 0 }}>
                        <div className="alert-error" style={{ margin: 0 }}>
                          {rowError.message}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      {!query.isPending && rows.length > 0 && onlyUnset && (
        <p className="muted" style={{ fontSize: 13 }}>
          {unsetCount} mapping{unsetCount === 1 ? '' : 's'} still buying in the item&rsquo;s own
          unit.
        </p>
      )}
    </>
  )
}
