import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { Item, MappingGrid, MappingGridRow } from '../../../lib/apiTypes'
import { formatQty, isoDateLocal } from '../../../lib/format'
import { OrdersNav } from '../components/OrdersNav'
import { CONVERSION_UNITS, KNOWN_UNITS } from '../../items/conversions'

/**
 * One row per product, one column per channel.
 *
 * Resolving codes one at a time hides the thing that identifies them: "Green
 * Chilli" and "Chilli Green" are obviously one product side by side and
 * completely opaque on separate screens. Codes that look like one product are
 * PROPOSED as a pair; nothing is mapped without a person saying so.
 */

/** '' = buy it in the item's own unit, which is the case for all but a few SKUs;
 *  otherwise one of the shared purchase units (see items/conversions). */
type Unit = string

/** What one mapping decision needs: the item, and a unit per channel code. */
interface Draft {
  itemId: string | null
  itemName: string
  newName: string
  newCode: string
  /** channelCode -> the unit that SKU is bought in */
  units: Record<string, Unit>
  /** channelCode -> how much of that unit one ordered pack is */
  packs: Record<string, string>
}

/**
 * A product code derived from the name being created — BETEL-LEAVES-PACK from
 * "Betel Leaves(Pack)".
 *
 * This field used to start EMPTY behind a placeholder reading "GREEN-CHILLI",
 * which looks exactly like a filled-in value. Operators trusted it, submitted,
 * and the server refused with "newItem needs productCode and nameEn" — an error
 * that rendered at the top of the page, far from the row they were looking at.
 * The row stayed red and the whole thing read as "mapping does nothing".
 */
function codeFromName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export default function MappingGridPage() {
  const [params, setParams] = useSearchParams()
  const date = params.get('date') ?? isoDateLocal(1)
  const queryClient = useQueryClient()

  const [openRow, setOpenRow] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // Which row a failure belongs to. A page-level alert is invisible when the
  // open row is scrolled well below it, which is exactly how a refused mapping
  // came to look like a silent no-op.
  const [rowError, setRowError] = useState<{ key: string; message: string } | null>(null)

  const grid = useQuery({
    queryKey: ['mapping-grid', date],
    queryFn: () => api<MappingGrid>(`/api/v1/orders/mapping-grid?date=${date}`),
  })

  const resolve = useMutation({
    mutationFn: async (row: MappingGridRow) => {
      if (!draft) throw new Error('nothing to map')
      // Every code on the row is one decision. The first call creates or picks
      // the item; the rest attach to whatever it resolved to, so a pair becomes
      // one item rather than two that happen to be mapped at the same moment.
      let itemId = draft.itemId
      let mapped = 0
      for (const [channel, cells] of Object.entries(row.cells)) {
        for (const cell of cells) {
          const body: Record<string, unknown> = {
            // '' tells the server to use the item's own base unit. Sending a
            // guess here is what would split one product across two units.
            purchaseUom: draft.units[cell.channelCode] ?? '',
          }
          const pack = draft.packs[cell.channelCode]
          if (pack && Number(pack) > 0) body.packKg = Number(pack)
          if (itemId) body.itemId = itemId
          else
            body.newItem = {
              productCode: draft.newCode.trim(),
              nameEn: draft.newName.trim(),
            }
          const res = await api<{ itemId: string; rowsResolved?: number }>(
            `/api/v1/quarantine/${cell.quarantineRowId}/resolve`,
            { body },
          )
          itemId = res.itemId
          mapped += res.rowsResolved ?? 1
          void channel
        }
      }
      return mapped
    },
    onError: (err, row) => {
      setRowError({
        key: row.key,
        message: err instanceof Error ? err.message : 'The mapping could not be saved.',
      })
    },
    onSuccess: (mapped) => {
      setRowError(null)
      setNote(`${mapped} order row${mapped === 1 ? '' : 's'} mapped — the buy list is updated.`)
      setOpenRow(null)
      setDraft(null)
      void queryClient.invalidateQueries()
    },
  })

  /**
   * One click for the rows where there is nothing to decide.
   *
   * The panel below exists to pair one product's codes ACROSS channels, and to
   * catch a code that is really a rewording of an item you already have. A row
   * carrying a single code that resembles nothing in the catalogue has neither
   * job to do — no pairing to make, no duplicate to avoid — yet it still cost an
   * open, a read and a confirm. On a real day most F&V lines are exactly that
   * row, so the ceremony was the bulk of the work.
   *
   * It still writes the channel mapping, and that part is not ceremony: the
   * mapping is what makes tomorrow's file match this item instead of
   * quarantining the same code again, every day, forever. What is skipped is
   * the DECISION, not the link.
   *
   * Deliberately withheld where the suggester found a candidate — that is a
   * possible duplicate, and folding two names into one item is exactly the
   * judgement a person should make rather than a button.
   */
  const quickCreate = useMutation({
    mutationFn: async (row: MappingGridRow) => {
      const cell = Object.values(row.cells).flat()[0]
      const res = await api<{ itemId: string; rowsResolved?: number }>(
        `/api/v1/quarantine/${cell.quarantineRowId}/resolve`,
        {
          body: {
            // '' = the item's own base unit. Nothing is read off the file's
            // pack wording; ADR 0007 measured that guess wrong on 4 of the 6
            // real two-way SKUs.
            purchaseUom: '',
            newItem: { productCode: codeFromName(row.itemName), nameEn: row.itemName },
          },
        },
      )
      return res.rowsResolved ?? 1
    },
    onError: (err, row) => {
      setRowError({
        key: row.key,
        message: err instanceof Error ? err.message : 'The item could not be created.',
      })
    },
    onSuccess: (mapped) => {
      setRowError(null)
      setNote(`${mapped} order row${mapped === 1 ? '' : 's'} mapped — the buy list is updated.`)
      void queryClient.invalidateQueries()
    },
  })

  const channels = grid.data?.channels ?? []
  const rows = grid.data?.rows ?? []
  const unmapped = rows.filter((r) => r.kind === 'unmapped')

  function startMapping(row: MappingGridRow) {
    resolve.reset()
    setNote(null)
    setOpenRow(row.key)
    const units: Record<string, Unit> = {}
    const packs: Record<string, string> = {}
    for (const cells of Object.values(row.cells)) {
      for (const c of cells) {
        // NOT derived from the file's wording. ADR 0007 measured this: Blinkit
        // writes "1 unit (2 kg)" for the pack Flipkart calls "1 unit", so a
        // rule that reads the string splits one product into a kg buy and a
        // piece buy — on the real data it gets 4 of the 6 known two-way SKUs
        // wrong. Pre-filling it made that wrong answer the default, which is
        // worse than not guessing at all.
        //
        // Empty means "same unit as the item", which never splits anything and
        // is right for all but a handful of SKUs. The file's wording is shown
        // beside the dropdown so the operator can read it and decide.
        units[c.channelCode] = ''
        packs[c.channelCode] = ''
      }
    }
    const top = row.suggestions[0]
    setRowError(null)
    setDraft({
      itemId: top?.itemId ?? null,
      itemName: top?.nameEn ?? '',
      newName: row.itemName,
      newCode: codeFromName(row.itemName),
      units,
      packs,
    })
  }

  return (
    <>
      <OrdersNav />

      <div className="toolbar">
        <label className="field">
          Fulfilment date
          <input
            className="input"
            type="date"
            value={date}
            onChange={(e) => setParams({ date: e.target.value })}
            style={{ width: 160 }}
          />
        </label>
        <span className="toolbar-spacer" />
        <span className="muted" style={{ fontSize: 12 }}>
          {unmapped.length > 0
            ? `${unmapped.length} product${unmapped.length === 1 ? '' : 's'} still to map — the buy list is incomplete until they are.`
            : 'Every ordered code is mapped.'}
        </span>
      </div>

      {note && (
        <p style={{ margin: '0 0 12px' }}>
          <span className="pill pill-green">Mapped</span> <span className="muted">{note}</span>
        </p>
      )}
      {grid.error instanceof Error && <div className="alert-error">{grid.error.message}</div>}
      {resolve.error instanceof Error && <div className="alert-error">{resolve.error.message}</div>}
      {grid.isPending && <p className="muted">Loading…</p>}

      {grid.data && rows.length === 0 && (
        <p className="muted" style={{ fontSize: 13 }}>
          No indents imported for this date.
        </p>
      )}

      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                {channels.map((c) => (
                  <th key={c}>{c}</th>
                ))}
                <th>Maps to</th>
                <th className="num">Order rows</th>
                <th style={{ width: 190 }} aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <GridRow
                  key={row.key}
                  row={row}
                  channels={channels}
                  open={openRow === row.key}
                  draft={draft}
                  setDraft={setDraft}
                  pending={resolve.isPending}
                  quickPending={quickCreate.isPending && quickCreate.variables?.key === row.key}
                  error={rowError?.key === row.key ? rowError.message : null}
                  onStart={() => startMapping(row)}
                  onQuickCreate={() => quickCreate.mutate(row)}
                  onCancel={() => {
                    setOpenRow(null)
                    setDraft(null)
                  }}
                  onConfirm={() => resolve.mutate(row)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function GridRow({
  row,
  channels,
  open,
  draft,
  setDraft,
  pending,
  quickPending,
  onStart,
  onQuickCreate,
  onCancel,
  onConfirm,
  error,
}: {
  error: string | null
  row: MappingGridRow
  channels: string[]
  open: boolean
  draft: Draft | null
  setDraft: (d: Draft) => void
  pending: boolean
  quickPending: boolean
  onStart: () => void
  onQuickCreate: () => void
  onCancel: () => void
  onConfirm: () => void
}) {
  const mapped = row.kind === 'mapped'
  const allCells = Object.values(row.cells).flat()
  // One code, and nothing in the catalogue it might be a duplicate of: there is
  // no decision left to make, so it does not deserve a panel.
  const nothingToDecide = !mapped && allCells.length === 1 && row.suggestions.length === 0

  return (
    <>
      <tr>
        {channels.map((c) => (
          <td key={c}>
            {(row.cells[c] ?? []).length === 0 ? (
              <span className="muted">—</span>
            ) : (
              (row.cells[c] ?? []).map((cell) => (
                <div key={cell.channelCode}>
                  {cell.itemName}{' '}
                  <span className="muted" style={{ fontSize: 12 }}>
                    {formatQty(cell.qty)} × {cell.uom}
                  </span>
                </div>
              ))
            )}
          </td>
        ))}
        <td>
          {mapped ? (
            <>
              <strong>{row.itemName}</strong>{' '}
              <span className="chip">{row.baseUom}</span>
            </>
          ) : row.suggestions.length > 0 ? (
            <span className="muted">
              likely <strong>{row.suggestions[0].nameEn}</strong> — {row.suggestions[0].reason}
            </span>
          ) : (
            <span className="muted">not mapped</span>
          )}
        </td>
        <td className="num">{mapped ? '' : row.waitingRows}</td>
        <td>
          {!mapped && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {nothingToDecide && !open && (
                <button
                  className="btn-primary"
                  type="button"
                  style={{ padding: '3px 10px', fontSize: 12 }}
                  disabled={quickPending}
                  onClick={onQuickCreate}
                  title={`Creates "${row.itemName}" and maps this code to it`}
                >
                  {quickPending ? 'Creating…' : 'Create item'}
                </button>
              )}
              {/* Still reachable on a one-code row: the suggester missing a
                  match is not proof there isn't one, and the operator may know
                  this is the same product under a name nothing matched. */}
              <button
                className={nothingToDecide ? 'btn-secondary' : 'btn-primary'}
                type="button"
                style={{ padding: '3px 10px', fontSize: 12 }}
                onClick={onStart}
              >
                {open ? 'Close' : nothingToDecide ? 'Map instead' : 'Map'}
              </button>
            </div>
          )}
        </td>
      </tr>

      {/* A one-click create fails with the panel CLOSED — a duplicate product
          code is the common case — so the refusal needs its own row here. The
          in-panel copy below only covers the open state, which would have made
          a rejected quick-create look like a button that does nothing. */}
      {!open && error && (
        <tr>
          <td colSpan={channels.length + 3} style={{ paddingTop: 0 }}>
            <div className="alert-error" style={{ margin: 0 }}>
              {error}
            </div>
          </td>
        </tr>
      )}

      {open && draft && (
        <tr>
          <td colSpan={channels.length + 3} style={{ background: 'var(--bg-muted)' }}>
            <p className="helper-text" style={{ margin: '0 0 10px' }}>
              These {allCells.length} code{allCells.length === 1 ? '' : 's'} become <strong>one item</strong>.
              Pick the unit each channel is bought in — they need not match, and where they differ the
              purchase list shows a line per unit under the one name.
            </p>

            <div className="form-grid" style={{ marginBottom: 10 }}>
              <label className="field">
                Map to existing item
                <ItemSearch
                  value={draft.itemName}
                  onPick={(it) => setDraft({ ...draft, itemId: it.id, itemName: it.nameEn })}
                  onClear={() => setDraft({ ...draft, itemId: null, itemName: '' })}
                />
              </label>
              {!draft.itemId && (
                <>
                  <label className="field">
                    …or create item — name
                    <input
                      className="input"
                      value={draft.newName}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          newName: e.target.value,
                          // Follow the name until the operator edits the code
                          // themselves, then leave their value alone.
                          newCode:
                            draft.newCode === codeFromName(draft.newName)
                              ? codeFromName(e.target.value)
                              : draft.newCode,
                        })
                      }
                    />
                  </label>
                  <label className="field">
                    …product code
                    <input
                      className="input"
                      value={draft.newCode}
                      onChange={(e) => setDraft({ ...draft, newCode: e.target.value })}
                      /* No placeholder: a grey example in an empty required
                         field is indistinguishable from a filled-in value. */
                    />
                  </label>
                </>
              )}
            </div>

            <table className="table" style={{ marginBottom: 10 }}>
              <thead>
                <tr>
                  <th>Channel SKU</th>
                  <th>Ordered as</th>
                  <th>Buy in</th>
                  <th>One pack =</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(row.cells).map(([channel, cells]) =>
                  cells.map((cell) => (
                    <tr key={cell.channelCode}>
                      <td>
                        <span className="chip">{channel}</span> {cell.itemName}
                        <div className="muted" style={{ fontSize: 12 }}>{cell.channelCode}</div>
                      </td>
                      <td className="muted">{cell.uom}</td>
                      <td>
                        <select
                          className="input"
                          style={{ width: 110 }}
                          value={draft.units[cell.channelCode] ?? ''}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              units: { ...draft.units, [cell.channelCode]: e.target.value as Unit },
                            })
                          }
                        >
                          <option value="">same as item</option>
                          {CONVERSION_UNITS.map((g) => (
                            <optgroup key={g.group} label={g.group}>
                              {g.units.map((u) => (
                                <option key={u} value={u}>{u}</option>
                              ))}
                            </optgroup>
                          ))}
                          {(() => {
                            const cur = draft.units[cell.channelCode] ?? ''
                            return cur !== '' && !KNOWN_UNITS.includes(cur) ? (
                              <option value={cur}>{cur}</option>
                            ) : null
                          })()}
                        </select>
                      </td>
                      <td>
                        <input
                          className="input"
                          style={{ width: 110 }}
                          type="number"
                          min="0"
                          step="0.001"
                          placeholder={draft.units[cell.channelCode] === 'piece' ? 'e.g. 3' : 'e.g. 0.25'}
                          value={draft.packs[cell.channelCode] ?? ''}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              packs: { ...draft.packs, [cell.channelCode]: e.target.value },
                            })
                          }
                        />
                        <div className="muted" style={{ fontSize: 11 }}>
                          {draft.units[cell.channelCode] || 'item unit'} per &ldquo;{cell.uom}&rdquo;
                        </div>
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>

            {error && (
              /* On the row, not at the top of the page: the operator is looking
                 here, and a refusal they cannot see reads as "nothing happened". */
              <div className="alert-error" style={{ marginBottom: 8 }}>
                {error}
              </div>
            )}
            <button className="btn-primary" type="button" disabled={pending} onClick={onConfirm}>
              {pending
                ? 'Mapping…'
                : draft.itemId
                  ? `Map all to ${draft.itemName}`
                  : `Create ${draft.newName || 'item'} and map all`}
            </button>{' '}
            <button className="btn-secondary" type="button" onClick={onCancel}>
              Cancel
            </button>
          </td>
        </tr>
      )}
    </>
  )
}

function ItemSearch({
  value,
  onPick,
  onClear,
}: {
  value: string
  onPick: (item: Item) => void
  onClear: () => void
}) {
  const [search, setSearch] = useState('')
  const results = useQuery({
    queryKey: ['items', 'grid-search', search],
    enabled: search.trim().length > 1,
    queryFn: () => api<{ items: Item[] }>(`/api/v1/items?q=${encodeURIComponent(search.trim())}`),
  })

  if (value) {
    return (
      <div>
        <span className="pill pill-green">{value}</span>{' '}
        <button className="btn-secondary" type="button" style={{ padding: '2px 8px', fontSize: 12 }} onClick={onClear}>
          change
        </button>
      </div>
    )
  }
  return (
    <div>
      <input
        className="input"
        type="search"
        placeholder="Search items…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {(results.data?.items ?? []).slice(0, 6).map((it) => (
          <button
            key={it.id}
            type="button"
            className="btn-secondary"
            style={{ padding: '2px 8px', fontSize: 12 }}
            onClick={() => onPick(it)}
          >
            {it.nameEn} <span className="muted">{it.baseUom}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
