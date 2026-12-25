import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { api } from '../../../lib/api'
import { BulkImportPanel } from '../../../components/BulkImportPanel'
import type { Channel, Item, SimilarItem, Vendor } from '../../../lib/apiTypes'
import { toBaseFactor, CONVERSION_UNITS, KNOWN_UNITS } from '../conversions'

// A table header that reads as text but is a click target for sorting. It keeps
// the header's colour (via currentColor) but signals it is interactive with a
// pointer, a dotted underline and a persistent sort icon (see SortIcon).
const SORT_TH: CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  font: 'inherit',
  fontWeight: 'inherit',
  color: 'inherit',
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  textDecoration: 'underline dotted',
  textUnderlineOffset: 3,
}

/**
 * Always-visible sort affordance on a sortable column. Greyed ⇅ when the column
 * is not the active sort, so a user can SEE the column is sortable before
 * clicking; a bold coloured ▲/▼ once it is sorted, showing the direction.
 */
function SortIcon({ active, dir }: { active: boolean; dir?: 'asc' | 'desc' }) {
  return (
    <span
      aria-hidden
      style={{
        fontSize: 11,
        lineHeight: 1,
        opacity: active ? 1 : 0.45,
        fontWeight: active ? 700 : 400,
        color: active ? 'var(--brand, #0a7d55)' : 'inherit',
      }}
    >
      {active ? (dir === 'asc' ? '▲' : '▼') : '⇅'}
    </span>
  )
}

const EMPTY_FORM = {
  productCode: '',
  nameEn: '',
  nameHi: '',
  category: '',
  baseUom: 'kg',
  bufferPct: '',
  aliases: '',
  // Catch-weight and its nominal weight are asked here rather than left to a
  // second visit to the item screen. The server has always accepted them on
  // create; only this form omitted them — so setting up an item counted by the
  // piece that weighs ~350 g each meant create, find it again, then edit.
  catchWeight: false,
  nominalPackWeight: '',
  weightVariancePct: '',
}

/**
 * One channel listing this item is sold as, filled in while the item is being
 * created.
 *
 * A LIST rather than a single mapping, because one product routinely sells on
 * several marketplaces: creating it with Blinkit's code and then hunting the
 * item down again to add Flipkart's is the same split-across-two-screens work
 * that mapping-at-create was meant to remove — it was only ever removed for the
 * first channel.
 *
 * An empty list is the ordinary case, not a degenerate one. A product that only
 * one channel sells needs one row; a product no channel lists yet needs none,
 * and neither has anything to "map" in the sense of pairing codes together.
 */
type LinkDraft = {
  channelId: string
  channelCode: string
  channelName: string
  purchaseUom: string
  packQty: string
}

const EMPTY_LINK: LinkDraft = {
  channelId: '',
  channelCode: '',
  channelName: '',
  // Empty = the item's own unit. NOT guessed from anything: ADR 0007 measured
  // that reading the pack wording splits one product into two buy lines on 4 of
  // the 6 real two-way SKUs.
  purchaseUom: '',
  packQty: '',
}

function itemsUrl(q: string, channel: string, status: string, vendor: string, days: string): string {
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (channel) params.set('channel', channel)
  if (vendor) params.set('vendor', vendor)
  // The activity window only scopes the vendor filter, so only send it then.
  if (vendor && days) params.set('days', days)
  // The list is active-only by default (matches GET /items). Show inactive
  // items so a deactivated item can be found again and reactivated.
  if (status === 'all') params.set('includeInactive', '1')
  const query = params.toString()
  return query ? `/api/v1/items?${query}` : '/api/v1/items'
}

/** Effective wastage = override if set, else the learned value. */
function WastageCell({ item }: { item: Item }) {
  const effective = item.wastagePctOverride ?? item.wastagePctLearned
  if (effective === null) return <span className="muted">—</span>
  return (
    <>
      {effective}%{' '}
      <span className="chip">{item.wastagePctOverride !== null ? 'override' : 'learned'}</span>
    </>
  )
}

export default function ItemsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [channel, setChannel] = useState('')
  const [vendor, setVendor] = useState('')
  const [days, setDays] = useState('30')
  const [status, setStatus] = useState('')
  const [category, setCategory] = useState('')
  // Click a sortable header to order the list; click again to flip direction.
  const [sort, setSort] = useState<{ key: 'name' | 'alias'; dir: 'asc' | 'desc' } | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [links, setLinks] = useState<LinkDraft[]>([])
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null)
  const [confirmingDeactivate, setConfirmingDeactivate] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const remove = useMutation({
    mutationFn: (it: Item) => api<{ ok: boolean }>(`/api/v1/items/${it.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setConfirmingDelete(null)
      void queryClient.invalidateQueries({ queryKey: ['items'] })
    },
    // The server's refusal names exactly what is attached; show it verbatim
    // rather than a generic failure the operator cannot act on.
    onError: (e) => {
      setConfirmingDelete(null)
      setDeleteError(e instanceof Error ? e.message : 'Could not delete the item')
    },
  })

  // Debounced so it does not fire per keystroke while a name is being typed.
  const [nameProbe, setNameProbe] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setNameProbe(form.nameEn.trim()), 350)
    return () => clearTimeout(t)
  }, [form.nameEn])
  const similarQuery = useQuery({
    queryKey: ['items', 'similar', nameProbe],
    enabled: nameProbe.length > 2,
    queryFn: () =>
      api<{ items: SimilarItem[] }>(`/api/v1/items/similar?name=${encodeURIComponent(nameProbe)}`),
  })
  const similar = similarQuery.data?.items ?? []
  const [conv, setConv] = useState<Array<{ unit: string; factor: string; toUnit: string }>>([])

  // Debounce typing before it becomes a query key.
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })

  const vendorsQuery = useQuery({
    queryKey: ['vendors'],
    queryFn: () => api<{ vendors: Vendor[] }>('/api/v1/vendors'),
  })

  const categoriesQuery = useQuery({
    queryKey: ['item-categories'],
    queryFn: () => api<{ categories: string[] }>('/api/v1/items/categories'),
  })

  const itemsQuery = useQuery({
    queryKey: ['items', q, channel, status, vendor, days],
    queryFn: () => api<{ items: Item[] }>(itemsUrl(q, channel, status, vendor, days)),
  })
  const items = itemsQuery.data?.items ?? []

  // Category filter + column sort applied on top of the fetched list.
  const displayed = useMemo(() => {
    let list = category ? items.filter((it) => it.category === category) : items
    if (sort) {
      const dir = sort.dir === 'asc' ? 1 : -1
      list = [...list].sort((a, b) => {
        const av = sort.key === 'name' ? a.nameEn : a.aliases.join(', ')
        const bv = sort.key === 'name' ? b.nameEn : b.aliases.join(', ')
        // numeric:true so codes/aliases like 10002219 order by value, not text.
        return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * dir
      })
    }
    return list
  }, [items, category, sort])

  // Toggle sort on a header: same column flips direction, a new column starts ascending.
  const toggleSort = (key: 'name' | 'alias') =>
    setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))

  const createItem = useMutation({
    // ONE request, not create-then-map. The mappings are part of the same act,
    // and the server writes them in the item's own transaction: if the second
    // channel's code turns out to belong to another product, nothing is
    // created at all. The old two-call version left the item behind — existing,
    // unmapped, and looking like the create had failed.
    mutationFn: (body: typeof EMPTY_FORM & { uomConversions: Record<string, number> } & {
      channelLinks: LinkDraft[]
    }) => api<{ id: string; rowsAdopted?: number }>('/api/v1/items', { body }),
    onSuccess: () => {
      setForm(EMPTY_FORM)
      setConv([])
      setLinks([])
      setShowForm(false)
      void queryClient.invalidateQueries({ queryKey: ['items'] })
    },
  })

  // Toggle active/inactive inline. Deactivating is a reversible soft state —
  // the item and its product code are never removed, just hidden from the
  // default (active-only) list until reactivated.
  const toggleStatus = useMutation({
    mutationFn: (it: Item) =>
      api<Item>(`/api/v1/items/${it.id}`, {
        method: 'PATCH',
        body: { status: it.status === 'active' ? 'inactive' : 'active' },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['items'] })
    },
  })

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const uomConversions: Record<string, number> = {}
    for (const row of conv) {
      const u = row.unit.trim()
      // Normalised to the base unit, whichever unit the factor was typed against
      // (a crate can be entered as 35 bunch or 17.5 kg).
      const f = toBaseFactor(conv, row, form.baseUom)
      if (u && f !== null) uomConversions[u] = f
    }
    // Only rows the operator actually filled in. A channel picked but left
    // without a code is not a mapping, and sending it would fail the whole
    // create over a line they had abandoned.
    const channelLinks = links
      .filter((l) => l.channelId && l.channelCode.trim() !== '')
      .map((l) => ({
        ...l,
        channelCode: l.channelCode.trim(),
        channelName: l.channelName.trim() || form.nameEn.trim(),
        packQty: l.packQty.trim(),
      }))
    createItem.mutate({ ...form, uomConversions, channelLinks })
  }

  function setLinkRow(idx: number, patch: Partial<LinkDraft>) {
    setLinks((ls) => ls.map((l, i) => (i === idx ? { ...l, ...patch } : l)))
  }

  /** Rows with both a channel and a code — the ones that will actually be sent. */
  const filledLinks = links.filter((l) => l.channelId && l.channelCode.trim() !== '')

  function setConvRow(idx: number, key: 'unit' | 'factor' | 'toUnit', value: string) {
    setConv((c) => c.map((r, i) => (i === idx ? { ...r, [key]: value } : r)))
  }
  function addConvRow() {
    setConv((c) => [...c, { unit: '', factor: '', toUnit: form.baseUom }])
  }
  function removeConvRow(idx: number) {
    setConv((c) => c.filter((_, i) => i !== idx))
  }

  return (
    <>
      <div className="toolbar">
        <input
          className="input"
          type="search"
          placeholder="Search name, code or alias"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search items"
        />
        <select
          className="input"
          style={{ width: 180 }}
          value={channel}
          onChange={(e) => setChannel(e.target.value)}
          aria-label="Filter by channel"
        >
          <option value="">All channels</option>
          {(channelsQuery.data?.channels ?? []).map((c) => (
            <option key={c.id} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          className="input"
          style={{ width: 180 }}
          value={vendor}
          onChange={(e) => setVendor(e.target.value)}
          aria-label="Filter by vendor"
        >
          <option value="">All vendors</option>
          {(vendorsQuery.data?.vendors ?? []).map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
        {vendor && (
          <select
            className="input"
            style={{ width: 150 }}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            aria-label="Activity window"
          >
            <option value="30">Last 30 days</option>
            <option value="7">Last 7 days</option>
            <option value="90">Last 90 days</option>
          </select>
        )}
        <select
          className="input"
          style={{ width: 160 }}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label="Filter by category"
        >
          <option value="">All categories</option>
          {(categoriesQuery.data?.categories ?? []).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          className="input"
          style={{ width: 150 }}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Filter by status"
        >
          <option value="">Active only</option>
          <option value="all">All statuses</option>
        </select>
        <span className="toolbar-spacer" />
        <button className="btn-secondary" type="button" onClick={() => setShowImport((v) => !v)}>
          {showImport ? 'Close import' : 'Bulk import'}
        </button>
        <button className="btn-primary" type="button" onClick={() => setShowForm((v) => !v)}>
          {showForm ? 'Close' : 'New item'}
        </button>
      </div>

      {showImport && (
        <BulkImportPanel
          endpoint="/api/v1/items/bulk-import"
          columns={['product code', 'name en', 'name hi', 'category', 'buffer %', 'crate kg', 'aliases']}
          templateName="items-template.csv"
          onImported={() => void queryClient.invalidateQueries({ queryKey: ['items'] })}
        />
      )}

      {showForm && (
        <form className="panel" onSubmit={onCreate}>
          <p className="panel-title">New item</p>
          {createItem.error instanceof Error && (
            <div className="alert-error">{createItem.error.message}</div>
          )}
          <div className="form-grid">
            <label className="field">
              Product code
              <input
                className="input"
                value={form.productCode}
                onChange={(e) => setForm({ ...form, productCode: e.target.value })}
                placeholder="A100"
                required
              />
            </label>
            <label className="field">
              Name (English)
              <input
                className="input"
                value={form.nameEn}
                onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
                placeholder="Apple Shimla"
                required
              />
              {/*
                Hand-creation is where this estate's duplicates were born —
                somebody typing "Chilli Green" while "Green Chilli" existed.
                FR-ITM-08 already names a conflicting channel CODE; this does
                the same for a name. A warning, never a block: "French Beans"
                and "French Beans Cut" are different products.
              */}
              {similar.length > 0 && (
                <div className="alert-warn" style={{ marginTop: 6 }}>
                  {/* Naming the match was not enough: the operator still had to
                      abandon the form, find the item and map it there, so the
                      easy path stayed "create anyway" and duplicates kept
                      appearing. Now the alternative is one click. */}
                  <div style={{ marginBottom: 6 }}>
                    This looks like it already exists — map the channel SKU to it instead of
                    creating a second item:
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {similar.map((m) => (
                      <button
                        key={m.itemId}
                        type="button"
                        className="btn-secondary"
                        style={{ padding: '3px 10px', fontSize: 12 }}
                        title={m.reason}
                        onClick={() => {
                          setShowForm(false)
                          setForm(EMPTY_FORM)
                          navigate(`/items/${m.itemId}`)
                        }}
                      >
                        Use {m.nameEn} ({m.productCode}) — {m.reason}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </label>
            <label className="field">
              Name (Hindi)
              <input
                className="input"
                value={form.nameHi}
                onChange={(e) => setForm({ ...form, nameHi: e.target.value })}
                placeholder="seb"
              />
            </label>
            <label className="field">
              Category
              <input
                className="input"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder="Fruit"
              />
            </label>
            {/* Same wording and options as the item screen. It read "Base UOM"
                with bare unit names here and "Counted in" there, which are the
                same field asked twice in two vocabularies. */}
            <label className="field">
              Counted in
              <select
                className="input"
                value={form.baseUom}
                onChange={(e) => setForm({ ...form, baseUom: e.target.value })}
              >
                <option value="kg">kg — weighed</option>
                <option value="piece">piece — counted (a marketplace &ldquo;unit&rdquo;)</option>
                <option value="bunch">bunch</option>
                <option value="dozen">dozen</option>
              </select>
              <span className="helper-text">
                What stock, grading and packing count this item in — and what the conversions
                below are expressed in. Choose carefully: it can only be changed while the item
                has no orders or stock.
              </span>
            </label>
            {/* Weight per unit belongs with the unit decision, not a later edit:
                an item counted by the piece that also has a typical weight is
                exactly the catch-weight case. */}
            <label className="field" style={{ justifyContent: 'flex-end' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={form.catchWeight}
                  onChange={(e) => setForm({ ...form, catchWeight: e.target.checked })}
                />
                Catch-weight item
              </span>
              <span className="helper-text">
                Counted, but each one weighs a different amount.
              </span>
            </label>
            {form.catchWeight && (
              <>
                <label className="field">
                  Nominal pack weight (kg)
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.001"
                    value={form.nominalPackWeight}
                    onChange={(e) => setForm({ ...form, nominalPackWeight: e.target.value })}
                    placeholder="0.35"
                  />
                  <span className="helper-text">
                    What one of these typically weighs — 350 g is 0.35.
                  </span>
                </label>
                <label className="field">
                  Weight variance %
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.1"
                    value={form.weightVariancePct}
                    onChange={(e) => setForm({ ...form, weightVariancePct: e.target.value })}
                  />
                </label>
              </>
            )}
            <label className="field">
              Buffer %
              <input
                className="input"
                type="number"
                min="0"
                step="0.1"
                value={form.bufferPct}
                onChange={(e) => setForm({ ...form, bufferPct: e.target.value })}
                placeholder="0"
              />
              <span className="helper-text">
                Leave blank for no buffer — bought at the demand. Enter a % only to buy extra.
              </span>
            </label>
            <label className="field field-wide">
              Aliases
              <input
                className="input"
                value={form.aliases}
                onChange={(e) => setForm({ ...form, aliases: e.target.value })}
                placeholder="A100, A-100X"
              />
              <span className="helper-text">
                Comma separated — alternate codes and names used on purchase sheets or channel files.
              </span>
            </label>
            <div className="field field-wide">
              <span>Unit conversions</span>
              <span className="helper-text">
                1 unit = N {form.baseUom || 'kg'} (base UOM) — e.g. crate = 20, pack = 0.5, piece = 0.2.
                Used to convert purchase and import quantities to the base unit.
              </span>
              {conv.map((c, i) => (
                <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                  <select
                    className="input"
                    value={c.unit}
                    onChange={(e) => setConvRow(i, 'unit', e.target.value)}
                    aria-label={`New conversion unit ${i + 1}`}
                  >
                    <option value="">Choose a unit…</option>
                    {CONVERSION_UNITS.map((g) => (
                      <optgroup key={g.group} label={g.group}>
                        {g.units.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    {c.unit !== '' && !KNOWN_UNITS.includes(c.unit) && (
                      <option value={c.unit}>{c.unit} (unrecognised — please correct)</option>
                    )}
                  </select>
                  <span aria-hidden>=</span>
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.001"
                    style={{ width: 120 }}
                    value={c.factor}
                    onChange={(e) => setConvRow(i, 'factor', e.target.value)}
                    aria-label={`New conversion factor ${i + 1}`}
                  />
                  {/* The right side is a unit picker too: a crate is 35 bunch AND
                      17.5 kg, and forcing every row to end in the base unit meant
                      the second could not be typed. Converted back to the base
                      before saving — see toBaseFactor. */}
                  <select
                    className="input"
                    style={{ width: 130 }}
                    value={c.toUnit || form.baseUom}
                    onChange={(e) => setConvRow(i, 'toUnit', e.target.value)}
                    aria-label={`New conversion target unit ${i + 1}`}
                  >
                    <option value={form.baseUom}>{form.baseUom || 'kg'} (base)</option>
                    {KNOWN_UNITS.filter(
                      (u) => u.toLowerCase() !== (form.baseUom || '').toLowerCase(),
                    ).map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                  <button className="btn-secondary" type="button" onClick={() => removeConvRow(i)}>
                    Remove
                  </button>
                </div>
              ))}
              <div style={{ marginTop: 6 }}>
                <button className="btn-secondary" type="button" onClick={addConvRow}>
                  Add conversion
                </button>
              </div>
            </div>
          </div>
          {/* Every channel this sells on, here, not on a second screen
              afterwards — and not one at a time. Adding none is a first-class
              choice: a product only one channel lists needs a single row, and
              one nobody lists yet needs none. */}
          <div className="panel" style={{ marginTop: 12 }}>
            <p className="panel-title" style={{ margin: '0 0 4px' }}>
              Channel listings (optional)
            </p>
            <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
              The SKU codes this item is sold as. Add one line per channel that lists it —
              any demand already waiting under those codes is picked up the moment the item
              exists. Sold on only one channel? One line is all it needs. Not listed
              anywhere yet? Leave this empty and create the item on its own.
            </p>

            {links.map((l, idx) => (
              <div
                key={idx}
                className="form-grid"
                style={{
                  marginBottom: 10,
                  paddingBottom: 10,
                  borderBottom: idx < links.length - 1 ? '1px solid var(--border)' : 'none',
                }}
              >
                <label className="field">
                  Channel
                  <select
                    className="input"
                    value={l.channelId}
                    onChange={(e) => setLinkRow(idx, { channelId: e.target.value })}
                  >
                    <option value="">Pick a channel…</option>
                    {(channelsQuery.data?.channels ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Their SKU code
                  <input
                    className="input"
                    value={l.channelCode}
                    onChange={(e) => setLinkRow(idx, { channelCode: e.target.value })}
                  />
                </label>
                <label className="field">
                  Their listing name
                  <input
                    className="input"
                    value={l.channelName}
                    onChange={(e) => setLinkRow(idx, { channelName: e.target.value })}
                    placeholder={form.nameEn || 'same as the item name'}
                  />
                </label>
                <label className="field">
                  Bought in
                  <select
                    className="input"
                    value={l.purchaseUom}
                    onChange={(e) => setLinkRow(idx, { purchaseUom: e.target.value })}
                  >
                    {/* Empty = the item's own unit, which never splits a
                        product across two buy lines. The rest mirror the unit
                        vocabulary the conversion picker offers, so a purchase
                        unit always has a conversion that can reach the base. */}
                    <option value="">same as item ({form.baseUom})</option>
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
                        selectable so opening a link never rewrites it. */}
                    {l.purchaseUom !== '' && !KNOWN_UNITS.includes(l.purchaseUom) && (
                      <option value={l.purchaseUom}>{l.purchaseUom}</option>
                    )}
                  </select>
                </label>
                <label className="field">
                  One ordered pack =
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.001"
                    value={l.packQty}
                    onChange={(e) => setLinkRow(idx, { packQty: e.target.value })}
                    placeholder="leave blank if 1"
                  />
                </label>
                <div className="field" style={{ justifyContent: 'flex-end' }}>
                  <button
                    className="btn-secondary"
                    type="button"
                    onClick={() => setLinks(links.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}

            <button
              className="btn-secondary"
              type="button"
              onClick={() => setLinks([...links, { ...EMPTY_LINK }])}
            >
              {links.length === 0 ? 'Add a channel listing' : 'Add another channel'}
            </button>
          </div>

          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={createItem.isPending}>
              {createItem.isPending
                ? 'Creating…'
                : filledLinks.length > 0
                  ? `Create item and map ${filledLinks.length} channel${filledLinks.length === 1 ? '' : 's'}`
                  : 'Create item'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {itemsQuery.error instanceof Error && (
        <div className="alert-error">{itemsQuery.error.message}</div>
      )}
      {deleteError && (
        <div className="alert-error">{deleteError}</div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>
                <button type="button" style={SORT_TH} onClick={() => toggleSort('name')} title="Click to sort by item name" aria-label="Sort by item name">
                  Item <SortIcon active={sort?.key === 'name'} dir={sort?.dir} />
                </button>
              </th>
              <th>Code</th>
              <th>
                <button type="button" style={SORT_TH} onClick={() => toggleSort('alias')} title="Click to sort by alias" aria-label="Sort by alias">
                  Aliases <SortIcon active={sort?.key === 'alias'} dir={sort?.dir} />
                </button>
              </th>
              <th>Mapped to</th>
              <th className="num">Buffer %</th>
              <th className="num">Wastage %</th>
              <th className="num">Crate kg</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {itemsQuery.isPending && (
              <tr>
                <td colSpan={8} className="muted">Loading…</td>
              </tr>
            )}
            {!itemsQuery.isPending && displayed.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">No items match this search.</td>
              </tr>
            )}
            {displayed.map((it) => (
              <tr key={it.id} className="row-link" onClick={() => navigate(`/items/${it.id}`)}>
                <td>
                  {it.nameEn}
                  {it.nameHi && <span className="muted"> · {it.nameHi}</span>}
                  {/* FR-IND-05: the importer onboarded this from an unmapped
                      channel code — nobody has confirmed its details yet. */}
                  {it.autoCreated && (
                    <span
                      className="pill pill-amber"
                      style={{ marginLeft: 6 }}
                      title="Created automatically by an order import — review its name, UOM and pricing"
                    >
                      Needs review
                    </span>
                  )}
                </td>
                <td>{it.productCode}</td>
                <td>
                  {it.aliases.length === 0 && <span className="muted">—</span>}
                  {it.aliases.map((a) => (
                    <span className="chip" key={a}>
                      {a}
                    </span>
                  ))}
                </td>
                <td>
                  {/* Improvement #1: the channel listings this item answers
                      for. An item with none is either new or a duplicate
                      somebody created beside an already-mapped one — which is
                      invisible unless it is on this row. */}
                  {(it.channels ?? []).length === 0 ? (
                    <span className="muted" title="Not listed on any channel yet">
                      not mapped
                    </span>
                  ) : (
                    (it.channels ?? []).map((c) => (
                      <span
                        className="chip"
                        key={`${c.channel}/${c.channelCode}`}
                        title={`${c.channelName || c.channelCode} on ${c.channel}`}
                      >
                        {c.channel}: {c.channelCode}
                      </span>
                    ))
                  )}
                </td>
                <td className="num">{it.bufferPct !== null ? `${it.bufferPct}%` : '—'}</td>
                <td className="num">
                  <WastageCell item={it} />
                </td>
                <td className="num">{it.crateKg ?? '—'}</td>
                <td>
                  <span className={`pill ${it.status === 'active' ? 'pill-green' : 'pill-amber'}`}>
                    {it.status === 'active' ? 'Active' : 'Inactive'}
                  </span>
                </td>
                <td className="num" onClick={(e) => e.stopPropagation()}>
                  {/*
                    Deactivating an item with channel codes mapped to it has a
                    consequence nothing used to mention: the importer only
                    matches ACTIVE items, so every order arriving under those
                    codes drops into quarantine from that day on. It is a
                    reasonable thing to want — but only once, deliberately, not
                    as a surprise discovered a week later in the buy list.
                  */}
                  <button
                    className="btn-secondary"
                    type="button"
                    disabled={toggleStatus.isPending}
                    title={
                      it.status === 'active' && (it.channels?.length ?? 0) > 0
                        ? `${it.channels?.length} channel code${it.channels?.length === 1 ? '' : 's'} map to this item`
                        : undefined
                    }
                    onClick={() => {
                      const mapped = it.channels?.length ?? 0
                      if (it.status === 'active' && mapped > 0 && confirmingDeactivate !== it.id) {
                        setConfirmingDeactivate(it.id)
                        return
                      }
                      setConfirmingDeactivate(null)
                      toggleStatus.mutate(it)
                    }}
                  >
                    {confirmingDeactivate === it.id
                      ? 'Deactivate anyway'
                      : it.status === 'active'
                        ? 'Deactivate'
                        : 'Reactivate'}
                  </button>{' '}
                  {confirmingDeactivate === it.id && (
                    <div className="muted" style={{ fontSize: 12, textAlign: 'left', marginTop: 4 }}>
                      Orders arriving under{' '}
                      {(it.channels ?? []).map((c) => `${c.channel}: ${c.channelCode}`).join(', ')} will go to
                      quarantine instead of this item. Remove those mappings first if you want the
                      codes to go somewhere else.{' '}
                      <button
                        className="btn-link"
                        type="button"
                        onClick={() => setConfirmingDeactivate(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {/*
                    Delete is for an item nothing has happened to — created by
                    mistake, or mapped wrongly and abandoned. The server refuses
                    the moment anything points at it and says what, so the
                    button does not need to guess; it just relays the reason.
                  */}
                  <button
                    className="btn-secondary"
                    type="button"
                    disabled={remove.isPending}
                    title="Only possible while nothing references this item"
                    onClick={() => {
                      setDeleteError(null)
                      if (confirmingDelete === it.id) remove.mutate(it)
                      else setConfirmingDelete(it.id)
                    }}
                  >
                    {confirmingDelete === it.id ? 'Confirm delete' : 'Delete'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
