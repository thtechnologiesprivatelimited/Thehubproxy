import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { packKgFromUom } from '../packKg'
import { useSearchParams } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { Indent, Item, QuarantineRow, QuarantineSuggestion } from '../../../lib/apiTypes'
import { formatQty, isoDateLocal } from '../../../lib/format'
import { OrdersNav } from '../components/OrdersNav'
import { CONVERSION_UNITS, KNOWN_UNITS, isWeight } from '../../items/conversions'

/** A quarantine row decorated with the indent it came from. */
interface PendingRow extends QuarantineRow {
  indentId: string
  indentChannel: string
}

type ResolveBody = { packKg?: number; purchaseUom?: string } & (
  | { itemId: string }
  | {
      newItem: {
        productCode: string
        nameEn: string
        nameHi: string
        category: string
        /** The unit the item is STOCKED in, distinct from purchaseUom above. */
        baseUom: string
      }
    }
)

const EMPTY_NEW_ITEM = { productCode: '', nameEn: '', nameHi: '', category: '', baseUom: 'kg' }



/** Debounced item search used by the "map to existing" action. */
function ItemPicker({
  onPick,
  disabled,
}: {
  onPick: (item: Item) => void
  disabled: boolean
}) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')

  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])

  const itemsQuery = useQuery({
    queryKey: ['items', q, ''],
    queryFn: () => api<{ items: Item[] }>(`/api/v1/items?q=${encodeURIComponent(q)}`),
    enabled: q.length > 0,
  })
  const results = (itemsQuery.data?.items ?? []).slice(0, 8)

  return (
    <div>
      <input
        className="input"
        type="search"
        autoFocus
        placeholder="Search items by name, code or alias"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        style={{ width: 280, marginBottom: 8 }}
        aria-label="Search items to map"
      />
      {q.length > 0 && itemsQuery.isPending && <p className="muted" style={{ margin: 0 }}>Searching…</p>}
      {q.length > 0 && !itemsQuery.isPending && results.length === 0 && (
        <p className="muted" style={{ margin: 0 }}>No items match — try "Create new item" instead.</p>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {results.map((it) => (
          <button
            key={it.id}
            type="button"
            className="btn-secondary"
            disabled={disabled}
            onClick={() => onPick(it)}
          >
            {it.nameEn}
            {it.nameHi ? ` · ${it.nameHi}` : ''} <span className="muted">({it.productCode})</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export default function QuarantinePage() {
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const date = params.get('date') ?? isoDateLocal()

  const [active, setActive] = useState<{ rowId: string; mode: 'map' | 'create' } | null>(null)
  const [newItem, setNewItem] = useState(EMPTY_NEW_ITEM)
  const [packKg, setPackKg] = useState('')
  // The unit the number above is typed in. Stored in kg either way — this only
  // decides whether the operator has to do the division in their head, and the
  // gram figure printed on the marketplace listing is what they are reading.
  const [packUnit, setPackUnit] = useState<'kg' | 'g'>('kg')
  /**
   * Which unit this SKU is BOUGHT in (ADR 0007 rev 2). Empty = the item's own
   * unit, which is right for most produce.
   *
   * This screen had no such control at all — only "weight of one pack (kg)" —
   * so every code mapped from here became a kg buy line whatever the file said.
   * On the client's data that is 70 of 72 mappings, which is why an indent
   * ordered in pieces came out of the purchase list in kilos.
   */
  const [purchaseUom, setPurchaseUom] = useState('')
  /**
   * The pack size in KILOGRAMS, whatever unit it was typed in.
   *
   * Grams are offered because that is what the marketplace listing prints —
   * "Tomato 500 g" — and typing 500 into a kilogram field is what put 58,000 kg
   * of tomatoes on a buy list. Converted in one place so no submit path can
   * apply it while another forgets.
   */
  const packKgValue = () => {
    const n = Number(packKg)
    if (!Number.isFinite(n)) return NaN
    return packUnit === 'g' ? n / 1000 : n
  }

  const [note, setNote] = useState<string | null>(null)
  // Row-scoped explanation. The page-level note sits above the table, which the
  // operator cannot see once they are 20 rows into a 153-row backlog — so an
  // accept that deliberately did NOT resolve looked like a silent failure.
  const [rowNote, setRowNote] = useState<{ rowId: string; message: string } | null>(null)

  const indentsQuery = useQuery({
    queryKey: ['indents', date],
    queryFn: () => api<{ indents: Indent[] }>(`/api/v1/indents?date=${date}`),
  })
  const indents = indentsQuery.data?.indents ?? []
  const withOpen = indents.filter((i) => i.openQuarantine > 0)

  const rowsQuery = useQuery({
    queryKey: ['quarantine', date, withOpen.map((i) => i.id).join(',')],
    enabled: indentsQuery.isSuccess,
    queryFn: async (): Promise<PendingRow[]> => {
      const perIndent = await Promise.all(
        withOpen.map(async (ind) => {
          const res = await api<{ rows: QuarantineRow[] }>(`/api/v1/indents/${ind.id}/quarantine`)
          return res.rows
            .filter((r) => r.status === 'open')
            .map((r) => ({ ...r, indentId: ind.id, indentChannel: ind.channelCode }))
        }),
      )
      return perIndent.flat()
    },
  })
  const rows = rowsQuery.data ?? []

  // Improvement #7: one row per channel SKU, not one per store.
  //
  // The same code across ten stores was ten rows with ten sets of buttons, and
  // that is most of a 153-row backlog. Resolving ONE of them already clears
  // every store for that code — the server resolves by code, not by row — so
  // the repetition was never extra work, only the appearance of it. Grouping
  // makes the list say what is actually left to decide.
  const groups = (() => {
    const byCode = new Map<string, PendingRow[]>()
    for (const r of rows) {
      const key = `${r.indentChannel}/${r.channelCode}`
      const list = byCode.get(key)
      if (list) list.push(r)
      else byCode.set(key, [r])
    }
    return [...byCode.values()].map((list) => ({
      // The row the actions run against. Any one of them resolves the rest.
      lead: list[0],
      all: list,
      totalQty: list.reduce((n, r) => n + Number(r.qty || 0), 0),
    }))
  })()

  const resolve = useMutation({
    mutationFn: ({ rowId, body }: { rowId: string; body: ResolveBody }) =>
      api<{ itemId: string }>(`/api/v1/quarantine/${rowId}/resolve`, { body }),
    onSuccess: () => {
      setActive(null)
      setNewItem(EMPTY_NEW_ITEM)
      setNote('Mapping remembered for future imports — the row left quarantine.')
      void queryClient.invalidateQueries({ queryKey: ['quarantine'] })
      void queryClient.invalidateQueries({ queryKey: ['indents'] })
      void queryClient.invalidateQueries({ queryKey: ['requirements'] })
      void queryClient.invalidateQueries({ queryKey: ['items'] })
    },
  })

  function openAction(rowId: string, mode: 'map' | 'create') {
    setNote(null)
    resolve.reset()
    // Deliberately NOT pre-filled from the row (ADR 0007). Seeding the form
    // with the channel's own code and the channel's own wording made "create a
    // duplicate" a single click, and is how "Green Chilli" and "Chilli Green"
    // became two items. A new item's code and name are the operator's choice.
    setNewItem(EMPTY_NEW_ITEM)
    // The pack weight IS read from the row: it is a fact the file stated, not
    // a naming decision, and re-typing it invites a typo that silently scales
    // every future order.
    const row = rows.find((r) => r.id === rowId)
    setPackKg(row ? (packKgFromUom(row.uom)?.toString() ?? '') : '')
    setPackUnit('kg')
    // NOT guessed from the file's wording. ADR 0007 measured that guess wrong
    // on 4 of the 6 real two-way SKUs, and made the wrong answer the default.
    setPurchaseUom('')
    setActive((a) => (a?.rowId === rowId && a.mode === mode ? null : { rowId, mode }))
  }

  // Accepting a suggestion still has to satisfy the pack weight: the row is in
  // quarantine precisely because its UOM does not say what it weighs, so a
  // one-click accept would just 400. When the UOM does state a weight we send
  // it; when it does not, we open the map panel with the suggestion preselected
  // so the operator enters the weight once, deliberately.
  function onSuggest(row: PendingRow, s: QuarantineSuggestion) {
    setNote(null)
    setRowNote(null)
    resolve.reset()
    // Improvement #6: a broader item is a question, not an answer. Open the map
    // panel with it preselected so the operator confirms deliberately, rather
    // than collapsing a variety into its parent with one tap.
    if (s.confident === false) {
      setActive({ rowId: row.id, mode: 'map' })
      setRowNote({
        rowId: row.id,
        message: `"${s.nameEn}" is broader than "${row.itemName}"${
          s.extraWords?.length ? ` — the file also says ${s.extraWords.join(', ')}` : ''
        }. If they are different products, create a separate item instead of mapping to it.`,
      })
      return
    }
    const kg = packKgFromUom(row.uom)
    if (kg === null) {
      setPackKg('')
      setActive({ rowId: row.id, mode: 'map' })
      setRowNote({
        rowId: row.id,
        message: `"${row.uom}" does not say what it weighs, so this could not be accepted in one click. Enter the weight of one pack below, then pick ${s.nameEn}.`,
      })
      return
    }
    resolve.mutate({ rowId: row.id, body: { itemId: s.itemId, packKg: kg } })
  }

  function onCreate(e: FormEvent<HTMLFormElement>, rowId: string) {
    e.preventDefault()
    const kg = packKgValue()
    resolve.mutate({
      rowId,
      body: {
        newItem,
        ...(Number.isFinite(kg) && kg > 0 ? { packKg: kg } : {}),
        ...(purchaseUom ? { purchaseUom } : {}),
      },
    })
  }

  const loading = indentsQuery.isPending || rowsQuery.isPending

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
          {/* The decisions, not the rows. The same code across ten stores is one
              decision, and saying "153 rows" made a short job look enormous. */}
          {groups.length === 0
            ? 'Rows from imported files that didn’t match any known item.'
            : `${groups.length} code${groups.length === 1 ? '' : 's'} to map` +
              (rows.length !== groups.length
                ? ` · ${rows.length} order rows across their stores — mapping a code clears all of them at once`
                : '')}
        </span>
      </div>

      {note && (
        <p style={{ margin: '0 0 12px' }}>
          <span className="pill pill-green">Resolved</span>{' '}
          <span className="muted">{note}</span>
        </p>
      )}

      {indentsQuery.error instanceof Error && (
        <div className="alert-error">{indentsQuery.error.message}</div>
      )}
      {rowsQuery.error instanceof Error && (
        <div className="alert-error">{rowsQuery.error.message}</div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Channel code</th>
              <th>Name in file</th>
              <th>Store</th>
              <th className="num">Qty</th>
              <th>Channel</th>
              <th>Resolve</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={6} className="muted">Loading…</td>
              </tr>
            )}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  Nothing in quarantine for this date — all rows matched.
                </td>
              </tr>
            )}
            {groups.map(({ lead: row, all, totalQty }) => (
              <RowWithActions
                key={row.id}
                row={row}
                storeCount={all.length}
                stores={all}
                totalQty={totalQty}
                active={active?.rowId === row.id ? active.mode : null}
                onOpen={openAction}
                onSuggest={onSuggest}
                onPick={(item) => {
                  const kg = packKgValue()
                  resolve.mutate({
                    rowId: row.id,
                    body: {
                      itemId: item.id,
                      ...(Number.isFinite(kg) && kg > 0 ? { packKg: kg } : {}),
                      ...(purchaseUom ? { purchaseUom } : {}),
                    },
                  })
                }}
                onCreate={onCreate}
                newItem={newItem}
                packKg={packKg}
                setPackKg={setPackKg}
                packUnit={packUnit}
                setPackUnit={setPackUnit}
                purchaseUom={purchaseUom}
                setPurchaseUom={setPurchaseUom}
                setNewItem={setNewItem}
                pending={resolve.isPending}
                notice={rowNote?.rowId === row.id ? rowNote.message : null}
                error={
                  active?.rowId === row.id && resolve.error instanceof Error
                    ? resolve.error.message
                    : null
                }
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

/**
 * How this SKU is bought: in which unit, and how much of it one ordered pack is.
 *
 * The unit is the control this screen never had. Without it every code mapped
 * from here fell back to the item's own unit — kilos for all this client's
 * produce — so an indent ordered by the piece came out of the purchase list in
 * kg. The mapping grid has offered the choice since ADR 0007 rev 2; quarantine
 * is where the work actually happens, and it only ever asked for a kg weight.
 *
 * The pack figure is one field, not two, because it is one fact: how much of
 * the chosen unit one ordered pack is. Its label follows the unit, since "2" in
 * kg and "5" in pieces are answers to genuinely different questions.
 *
 * Nothing here is pre-selected from the file's wording. ADR 0007 measured that
 * guess wrong on 4 of the 6 real two-way SKUs — Blinkit writes "1 unit (2 kg)"
 * for the pack Flipkart calls "1 unit" — so the file's text is shown as
 * information and the operator decides.
 */
function PackAndUnit({
  row,
  packKg,
  setPackKg,
  packUnit,
  setPackUnit,
  purchaseUom,
  setPurchaseUom,
}: {
  row: PendingRow
  packKg: string
  setPackKg: (v: string) => void
  packUnit: 'kg' | 'g'
  setPackUnit: (v: 'kg' | 'g') => void
  purchaseUom: string
  setPurchaseUom: (v: string) => void
}) {
  const unit = purchaseUom || 'kg'
  // Counted = anything that is not a weight (piece, pack, dozen, bunch, crate…);
  // its quantities must stay whole, so the pack-weight-from-file path is off.
  const counted = purchaseUom !== '' && !isWeight(purchaseUom)
  // Only the kg path can read a figure out of the file's wording; a count has
  // to be stated, because "5 pieces" says the count of the ORDERED pack, not
  // how many the buyer should treat as one.
  const readFromFile = !counted && packKgFromUom(row.uom) !== null
  const missing = packKg.trim() === '' && (counted || packKgFromUom(row.uom) === null)

  return (
    <div className="form-grid" style={{ marginBottom: 10, maxWidth: 640 }}>
      <label className="field">
        Bought in
        <select
          className="input"
          value={purchaseUom}
          onChange={(e) => setPurchaseUom(e.target.value)}
        >
          <option value="">same as the item (usually kg)</option>
          {CONVERSION_UNITS.map((g) => (
            <optgroup key={g.group} label={g.group}>
              {g.units.map((u) => (
                <option key={u} value={u}>{u}</option>
              ))}
            </optgroup>
          ))}
          {purchaseUom !== '' && !KNOWN_UNITS.includes(purchaseUom) && (
            <option value={purchaseUom}>{purchaseUom}</option>
          )}
        </select>
        <small className="muted">
          The file says &ldquo;{row.uom}&rdquo;. Choose piece if this is bought by count rather
          than by weight.
        </small>
      </label>

      <label className="field">
        One &ldquo;{row.uom}&rdquo; = how many {unit}?
        {/* A number and the unit it is in.
            The marketplace listing says "500 g" and this field wanted
            kilograms, so people typed 500 — and 116 ordered packs became
            58,000 kg of tomatoes on the buy list. Nothing objected, because
            500 is a perfectly ordinary number. Letting them enter the figure
            as it is printed, and converting here, removes the arithmetic that
            was going wrong rather than asking people to be careful. */}
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="input"
            type="number"
            step="0.001"
            min="0"
            value={packKg}
            onChange={(e) => setPackKg(e.target.value)}
            style={missing ? { borderColor: 'var(--danger)', flex: 1 } : { flex: 1 }}
          />
          {!counted && (
            <select
              className="input"
              style={{ width: 80 }}
              value={packUnit}
              aria-label="Pack size unit"
              onChange={(e) => setPackUnit(e.target.value as 'kg' | 'g')}
            >
              <option value="kg">kg</option>
              <option value="g">g</option>
            </select>
          )}
        </div>
        {!counted && packUnit === 'g' && packKg.trim() !== '' && (
          <small className="muted">
            = {(Number(packKg) / 1000).toString()} kg, which is what gets saved.
          </small>
        )}
        {missing ? (
          <small style={{ color: 'var(--danger)' }}>
            {counted
              ? `Required — buying in ${unit} needs the count, because the item's own conversions are in kg.`
              : `"${row.uom}" does not say what it weighs — weigh one pack and enter it in kg.`}
          </small>
        ) : readFromFile ? (
          <small className="muted">Read from &ldquo;{row.uom}&rdquo; — change if wrong.</small>
        ) : (
          <small className="muted">
            One ordered &ldquo;{row.uom}&rdquo; counts as this many {unit} on the buy list.
          </small>
        )}
      </label>
    </div>
  )
}

function RowWithActions({
  row,
  active,
  onOpen,
  onPick,
  onSuggest,
  onCreate,
  newItem,
  setNewItem,
  packKg,
  setPackKg,
  packUnit,
  setPackUnit,
  purchaseUom,
  setPurchaseUom,
  pending,
  error,
  notice,
  storeCount,
  stores,
  totalQty,
}: {
  row: PendingRow
  active: 'map' | 'create' | null
  onOpen: (rowId: string, mode: 'map' | 'create') => void
  onPick: (item: Item) => void
  onSuggest: (row: PendingRow, s: QuarantineSuggestion) => void
  onCreate: (e: FormEvent<HTMLFormElement>, rowId: string) => void
  newItem: typeof EMPTY_NEW_ITEM
  setNewItem: (v: typeof EMPTY_NEW_ITEM) => void
  packKg: string
  setPackKg: (v: string) => void
  packUnit: 'kg' | 'g'
  setPackUnit: (v: 'kg' | 'g') => void
  purchaseUom: string
  setPurchaseUom: (v: string) => void
  pending: boolean
  error: string | null
  /** Why an action did NOT resolve the row, shown where the operator clicked. */
  notice: string | null
  /** How many stores ordered this same code — resolving once clears them all. */
  storeCount: number
  stores: PendingRow[]
  totalQty: number
}) {
  return (
    <>
      <tr>
        <td>
          <span className="chip">{row.channelCode}</span>
        </td>
        <td>{row.itemName}</td>
        <td className="muted">
          {storeCount === 1 ? (
            row.storeCode
          ) : (
            // The stores are listed rather than counted only, so the operator
            // can see WHICH ones are covered by the single decision below.
            <details>
              <summary style={{ cursor: 'pointer' }}>{storeCount} stores</summary>
              <div style={{ marginTop: 4, fontSize: 12 }}>
                {stores.map((r) => (
                  <div key={r.id}>
                    {r.storeCode} · {formatQty(r.qty)} {r.uom}
                  </div>
                ))}
              </div>
            </details>
          )}
        </td>
        <td className="num">
          {formatQty(storeCount === 1 ? row.qty : String(totalQty))}{' '}
          <span className="muted">{row.uom}</span>
          {storeCount > 1 && (
            <div className="muted" style={{ fontSize: 11 }}>
              across {storeCount} stores
            </div>
          )}
        </td>
        <td>
          <span className="chip">{row.indentChannel}</span>
        </td>
        <td>
          {/* Suggestions first, creating last: the item usually already exists
              under another channel's wording, and whichever control is easiest
              to reach is the one that gets used. */}
          {(row.suggestions ?? []).length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
              {(row.suggestions ?? []).map((s) => (
                <button
                  key={s.itemId}
                  /* Improvement #6: a BROADER item is offered, but never as a
                     confident green accept. "Mango" for "Kesar Mango" looks
                     right and is how five varieties become one stock pool, so
                     it reads as a caution and the operator has to mean it. */
                  className={s.confident === false ? 'btn-secondary' : 'btn-primary'}
                  type="button"
                  style={{ padding: '3px 10px', fontSize: 12 }}
                  title={s.reason}
                  disabled={pending}
                  onClick={() => onSuggest(row, s)}
                >
                  {s.confident === false ? '⚠ ' : ''}
                  {s.nameEn}
                  {s.isRecipe && <span style={{ opacity: 0.9 }}> · 🧺 Basket (Cut &amp; Process)</span>}
                  <span style={{ opacity: 0.75 }}> · {s.reason}</span>
                </button>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => onOpen(row.id, 'map')}
            >
              {(row.suggestions ?? []).length > 0 ? 'Another item…' : 'Map to existing item'}
            </button>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => onOpen(row.id, 'create')}
            >
              Create new item
            </button>
          </div>
        </td>
      </tr>
      {active !== null && (
        <tr>
          <td colSpan={6} style={{ background: 'var(--bg-muted)' }}>
            {error && <div className="alert-error">{error}</div>}
            {notice && (
              <div className="alert-warn" style={{ marginBottom: 10 }}>
                {notice}
              </div>
            )}
            {active === 'map' && (
              <>
                <PackAndUnit
                  row={row}
                  packKg={packKg}
                  setPackKg={setPackKg}
                  packUnit={packUnit}
                setPackUnit={setPackUnit}
                purchaseUom={purchaseUom}
                  setPurchaseUom={setPurchaseUom}
                />
                <ItemPicker onPick={onPick} disabled={pending} />
              </>
            )}
            {active === 'create' && (
              <form onSubmit={(e) => onCreate(e, row.id)}>
                {/* Same two questions as mapping, for the same reason: a new
                    item created from a piece-ordered SKU must be buyable in
                    pieces, or it joins the 70 mappings already stuck on kg. */}
                <PackAndUnit
                  row={row}
                  packKg={packKg}
                  setPackKg={setPackKg}
                  packUnit={packUnit}
                setPackUnit={setPackUnit}
                purchaseUom={purchaseUom}
                  setPurchaseUom={setPurchaseUom}
                />
                <div className="form-grid">
                  <label className="field">
                    Product code
                    <input
                      className="input"
                      value={newItem.productCode}
                      onChange={(e) => setNewItem({ ...newItem, productCode: e.target.value })}
                      placeholder="S600"
                      required
                    />
                  </label>
                  <label className="field">
                    Name (English)
                    <input
                      className="input"
                      value={newItem.nameEn}
                      onChange={(e) => setNewItem({ ...newItem, nameEn: e.target.value })}
                      placeholder={row.itemName}
                      required
                    />
                  </label>
                  <label className="field">
                    Name (Hindi)
                    <input
                      className="input"
                      value={newItem.nameHi}
                      onChange={(e) => setNewItem({ ...newItem, nameHi: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    Category
                    <input
                      className="input"
                      value={newItem.category}
                      onChange={(e) => setNewItem({ ...newItem, category: e.target.value })}
                      placeholder="Vegetable"
                    />
                  </label>
                  {/* The unit the item is STOCKED in — a different question from
                      "Bought in" above, which is how this one channel buys it.
                      Asked here because it can only be corrected while the item
                      has no history: every item created from this screen used to
                      be a kilogram item, so produce traded by the piece was
                      stuck in kilos with no way back but a merge. */}
                  <label className="field">
                    Counted in
                    <select
                      className="input"
                      value={newItem.baseUom}
                      onChange={(e) => setNewItem({ ...newItem, baseUom: e.target.value })}
                    >
                      <option value="kg">kg — weighed</option>
                      <option value="piece">piece — counted (a marketplace &ldquo;unit&rdquo;)</option>
                      <option value="bunch">bunch</option>
                      <option value="dozen">dozen</option>
                    </select>
                    <small className="muted">
                      How stock, grading and packing count this item. Pick <em>piece</em> if it
                      is traded by the unit — this cannot be changed once the item has any
                      history.
                    </small>
                  </label>
                </div>
                <div className="form-actions">
                  <button className="btn-primary" type="submit" disabled={pending}>
                    {pending ? 'Creating…' : 'Create & map'}
                  </button>
                </div>
              </form>
            )}
          </td>
        </tr>
      )}
    </>
  )
}
