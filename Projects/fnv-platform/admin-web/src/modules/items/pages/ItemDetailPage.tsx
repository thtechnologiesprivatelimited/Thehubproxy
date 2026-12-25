import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../../../lib/api'
import type {
  Channel,
  Item,
  ItemActivity,
  ItemAuditEntry,
  ChannelArticle,
  ItemChannelLink,
  ItemRateBandSuggestion,
  ItemWastageLearning,
} from '../../../lib/apiTypes'
import { formatDate, formatDateTime, formatINR } from '../../../lib/format'
import { ItemSuppliers } from '../components/ItemSuppliers'
import { bridgeProblem, conversionMeaning, toBaseFactor, CONVERSION_UNITS, KNOWN_UNITS } from '../conversions'

/** Compact "field: old → new" summary of an audit entry's before/after. */
function auditSummary(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string {
  const fmt = (v: unknown) =>
    v === null || v === undefined || v === '' ? '∅' : typeof v === 'object' ? JSON.stringify(v) : String(v)
  if (!before) return after ? 'added' : ''
  if (!after) return 'removed'
  const changes: string[] = []
  for (const k of Object.keys(after)) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) changes.push(`${k}: ${fmt(before[k])} → ${fmt(after[k])}`)
  }
  return changes.join(', ') || 'no field change'
}

interface ItemForm {
  nameEn: string
  nameHi: string
  category: string
  buyGroup: string
  baseUom: string
  status: string
  bufferPct: string
  wastagePctOverride: string
  catchWeight: boolean
  nominalPackWeight: string
  weightVariancePct: string
  rateBandMin: string
  rateBandMax: string
  maxEntryQty: string
  hsnCode: string
  gstRate: string
  aliases: string
  uomConversions: Array<{ unit: string; factor: string; toUnit: string }>
}


/** Order-insensitive comparison key for a conversions map. */
function normConv(r: Record<string, number>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(r)
        .filter(([k]) => k)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  )
}

function toForm(item: Item): ItemForm {
  return {
    nameEn: item.nameEn,
    nameHi: item.nameHi,
    category: item.category,
    buyGroup: item.buyGroup ?? '',
    baseUom: item.baseUom,
    status: item.status,
    bufferPct: item.bufferPct ?? '',
    wastagePctOverride: item.wastagePctOverride ?? '',
    catchWeight: item.catchWeight,
    nominalPackWeight: item.nominalPackWeight ?? '',
    weightVariancePct: item.weightVariancePct ?? '',
    rateBandMin: item.rateBandMin ?? '',
    rateBandMax: item.rateBandMax ?? '',
    maxEntryQty: item.maxEntryQty ?? '',
    hsnCode: item.hsnCode ?? '',
    gstRate: item.gstRate ?? '',
    aliases: item.aliases.join(', '),
    uomConversions: Object.entries(item.uomConversions ?? {}).map(([unit, factor]) => ({
      unit,
      factor: String(factor),
      // Stored factors are always against the base unit; that is the shape of
      // the column. A row only differs once someone re-types it in another.
      toUnit: item.baseUom ?? '',
    })),
  }
}

/** Only fields that changed go into the PATCH body. */
function buildPatch(item: Item, form: ItemForm): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (form.nameEn !== item.nameEn) patch.nameEn = form.nameEn
  if (form.nameHi !== item.nameHi) patch.nameHi = form.nameHi
  if (form.category !== item.category) patch.category = form.category
  if (form.buyGroup !== (item.buyGroup ?? '')) patch.buyGroup = form.buyGroup.trim()
  if (form.baseUom !== item.baseUom) patch.baseUom = form.baseUom
  if (form.status !== item.status) patch.status = form.status
  const numeric = [
    'bufferPct', 'wastagePctOverride', 'nominalPackWeight',
    'weightVariancePct', 'rateBandMin', 'rateBandMax', 'maxEntryQty', 'gstRate',
  ] as const
  for (const key of numeric) {
    if (form[key] !== (item[key] ?? '')) patch[key] = form[key]
  }
  if (form.hsnCode !== (item.hsnCode ?? '')) patch.hsnCode = form.hsnCode
  if (form.catchWeight !== item.catchWeight) patch.catchWeight = form.catchWeight
  if (form.aliases !== item.aliases.join(', ')) patch.aliases = form.aliases
  const convRecord: Record<string, number> = {}
  for (const row of form.uomConversions) {
    const u = row.unit.trim()
    // Normalised to the base unit, whichever unit it was typed against.
    const f = toBaseFactor(form.uomConversions, row, form.baseUom)
    if (u && f !== null) convRecord[u] = f
  }
  if (normConv(convRecord) !== normConv(item.uomConversions ?? {})) {
    patch.uomConversions = convRecord
  }
  return patch
}

const EMPTY_LINK_FORM = { channelId: '', channelCode: '', channelName: '', channelPrice: '', qualitySpec: '', packQty: '', purchaseUom: '', nominalPackWeight: '', weightVariancePct: '' }

export default function ItemDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  // The contract has no GET /items/{id}; fetch the list and pick ours.
  // Include inactive items so a deactivated item can still be opened here and
  // reactivated — otherwise the default active-only list hides it and this
  // page would render "Item not found". A distinct query key keeps this
  // all-status result from overwriting the active-only list cache.
  const itemsQuery = useQuery({
    queryKey: ['items', 'all'],
    queryFn: () => api<{ items: Item[] }>('/api/v1/items?includeInactive=1'),
  })
  const item = itemsQuery.data?.items.find((it) => it.id === id)

  // FR-GRD-06: the learned wastage on its own is not reviewable — the window it
  // was computed over and when it last ran are what make it trustworthy. The
  // endpoint has always returned all three; nothing fetched it.
  const learningQuery = useQuery({
    queryKey: ['wastage-learning', id],
    queryFn: () => api<ItemWastageLearning>(`/api/v1/items/${id}/wastage-learning`),
    enabled: !!id,
  })

  const [form, setForm] = useState<ItemForm | null>(null)
  useEffect(() => {
    if (item) setForm(toForm(item))
    // Re-initialize only when navigating to a different item, not on every refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id])

  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api<Item>(`/api/v1/items/${id}`, { method: 'PATCH', body: patch }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['items'] })
    },
  })

  // The categories this tenant may file an item under: the configured list plus
  // every one already in use. Same source the bulk importer validates against,
  // so the form can no longer accept something the importer would reject.
  const categoriesQuery = useQuery({
    queryKey: ['item-categories'],
    queryFn: () => api<{ categories: string[] }>('/api/v1/items/categories'),
  })
  const categories = categoriesQuery.data?.categories ?? []
  const [addingCategory, setAddingCategory] = useState(false)
  const [newCategory, setNewCategory] = useState('')
  const [categoryError, setCategoryError] = useState<string | null>(null)
  const addCategory = useMutation({
    mutationFn: (name: string) =>
      api<{ name: string; created: boolean; categories: string[] }>('/api/v1/items/categories', {
        body: { name },
      }),
    onSuccess: (res) => {
      setCategoryError(null)
      setAddingCategory(false)
      setNewCategory('')
      // Select whatever the server settled on — an existing name in another
      // spelling comes back as the stored one, not as typed.
      set('category', res.name)
      void queryClient.invalidateQueries({ queryKey: ['item-categories'] })
    },
    onError: (e) => setCategoryError(e instanceof Error ? e.message : 'Could not add the category'),
  })

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const channels = channelsQuery.data?.channels ?? []

  const linksQuery = useQuery({
    queryKey: ['items', id, 'channel-links'],
    queryFn: () => api<{ links: ItemChannelLink[] }>(`/api/v1/items/${id}/channel-links`),
    enabled: id !== undefined,
  })
  const links = linksQuery.data?.links ?? []

  const auditQuery = useQuery({
    queryKey: ['items', id, 'audit'],
    queryFn: () => api<{ entries: ItemAuditEntry[] }>(`/api/v1/items/${id}/audit`),
    enabled: id !== undefined,
  })
  const audit = auditQuery.data?.entries ?? []

  // Rate-band auto-default from trailing-30-day purchase rates (FR-ITM-16).
  const rateBandQuery = useQuery({
    queryKey: ['items', id, 'rate-band-suggestion'],
    queryFn: () => api<ItemRateBandSuggestion>(`/api/v1/items/${id}/rate-band-suggestion`),
    enabled: id !== undefined,
  })
  const rateBand = rateBandQuery.data

  // Item activity rollup with a 7 / 9 / 30-day window (FR-ITM-11).
  const [activityDays, setActivityDays] = useState(30)
  const activityQuery = useQuery({
    queryKey: ['items', id, 'activity', activityDays],
    queryFn: () => api<ItemActivity>(`/api/v1/items/${id}/activity?days=${activityDays}`),
    enabled: id !== undefined,
  })
  const activity = activityQuery.data

  const [showLinkForm, setShowLinkForm] = useState(false)
  const [linkForm, setLinkForm] = useState(EMPTY_LINK_FORM)

  const addLink = useMutation({
    mutationFn: (body: typeof EMPTY_LINK_FORM) =>
      api<{ id: string }>(`/api/v1/items/${id}/channel-links`, { body }),
    onSuccess: () => {
      setLinkForm(EMPTY_LINK_FORM)
      setShowLinkForm(false)
      void queryClient.invalidateQueries({ queryKey: ['items', id, 'channel-links'] })
      void queryClient.invalidateQueries({ queryKey: ['items', id, 'audit'] })
    },
  })

  // Unmap: remove a channel mapping. The server undoes its effects too — the
  // ordered lines this code produced are removed and its quarantine rows reopen,
  // so the code is unmapped again and asks for a fresh decision.
  const unmapLink = useMutation({
    mutationFn: (linkId: string) =>
      api<{ ok: boolean }>(`/api/v1/items/${id}/channel-links/${linkId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['items', id, 'channel-links'] })
      void queryClient.invalidateQueries({ queryKey: ['items', id, 'audit'] })
      void queryClient.invalidateQueries({ queryKey: ['quarantine'] })
      void queryClient.invalidateQueries({ queryKey: ['requirements'] })
      void queryClient.invalidateQueries({ queryKey: ['cut-incoming'] })
    },
  })

  // EVERY hook must run before the early returns below. Declaring one after
  // them changes the hook count between the loading render and the loaded one,
  // which React rejects at runtime with "rendered more hooks than during the
  // previous render" — a rule `tsc` and the bundler cannot see.
  // ADR 0007 stage 6. Folds a duplicate INTO another item: its marketplace
  // codes and its demand move across and it retires. Refused by the server for
  // anything the warehouse or the ledger has acted on, so the dangerous cases
  // surface as a reason rather than as a silent reattribution.
  const [mergeOpen, setMergeOpen] = useState(false)
  const [mergeTarget, setMergeTarget] = useState<{ id: string; nameEn: string } | null>(null)
  const [mergeQuery, setMergeQuery] = useState('')
  const mergeCandidates = useQuery({
    queryKey: ['items', 'merge-search', mergeQuery],
    enabled: mergeOpen && mergeQuery.trim().length > 1,
    queryFn: () => api<{ items: Item[] }>(`/api/v1/items?q=${encodeURIComponent(mergeQuery.trim())}`),
  })
  const merge = useMutation({
    mutationFn: (targetItemId: string) =>
      api<{ poLinesMoved: number }>(`/api/v1/items/${id}/merge-into`, { body: { targetItemId } }),
    onSuccess: () => {
      setMergeOpen(false)
      void queryClient.invalidateQueries()
      navigate('/items')
    },
  })

  if (itemsQuery.isPending) {
    return <p className="muted">Loading…</p>
  }
  if (itemsQuery.error instanceof Error) {
    return <div className="alert-error">{itemsQuery.error.message}</div>
  }
  if (!item || !form) {
    return <div className="alert-error">Item not found.</div>
  }

  const patch = buildPatch(item, form)
  const dirty = Object.keys(patch).length > 0

  function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (dirty) save.mutate(patch)
  }

  function onAddLink(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    addLink.mutate(linkForm)
  }

  function set<K extends keyof ItemForm>(key: K, value: ItemForm[K]) {
    setForm((f) => (f ? { ...f, [key]: value } : f))
  }

  function setConv(idx: number, key: 'unit' | 'factor' | 'toUnit', value: string) {
    setForm((f) =>
      f ? { ...f, uomConversions: f.uomConversions.map((c, i) => (i === idx ? { ...c, [key]: value } : c)) } : f,
    )
  }
  function addConv() {
    setForm((f) => (f ? { ...f, uomConversions: [...f.uomConversions, { unit: '', factor: '', toUnit: f.baseUom }] } : f))
  }
  function removeConv(idx: number) {
    setForm((f) => (f ? { ...f, uomConversions: f.uomConversions.filter((_, i) => i !== idx) } : f))
  }

  return (
    <>
      <Link className="back-link" to="/items">← All items</Link>

      <div className="title-row">
        <h2 className="page-title">
          {item.nameEn}
          {item.nameHi && <span className="muted"> · {item.nameHi}</span>}
        </h2>
        <span className="chip">{item.productCode}</span>
        <span className={`pill ${item.status === 'active' ? 'pill-green' : 'pill-amber'}`}>
          {item.status === 'active' ? 'Active' : 'Inactive'}
        </span>
      </div>

      {item.status === 'active' && (
        <div className="panel" style={{ marginBottom: 12 }}>
          <div className="toolbar" style={{ marginBottom: 0 }}>
            <p className="panel-title" style={{ margin: 0 }}>Duplicate of another item?</p>
            <span className="toolbar-spacer" />
            <button className="btn-secondary" type="button" onClick={() => setMergeOpen((v) => !v)}>
              {mergeOpen ? 'Cancel' : 'Merge into another item'}
            </button>
          </div>
          {mergeOpen && (
            <>
              <p className="helper-text" style={{ margin: '8px 0' }}>
                <strong>{item.nameEn}</strong> will be retired. Its channel SKU codes and its
                ordered quantities move to the item you pick, so the two stop appearing as
                separate lines on the purchase list. History the warehouse has acted on —
                stock, purchases, packing, dispatch — is refused rather than moved.
              </p>
              {merge.error instanceof Error && <div className="alert-error">{merge.error.message}</div>}
              <input
                className="input"
                style={{ maxWidth: 380 }}
                placeholder="Search the item to keep…"
                value={mergeQuery}
                onChange={(e) => { setMergeQuery(e.target.value); setMergeTarget(null) }}
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {(mergeCandidates.data?.items ?? [])
                  .filter((c) => c.id !== id)
                  .slice(0, 8)
                  .map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={mergeTarget?.id === c.id ? 'btn-primary' : 'btn-secondary'}
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      onClick={() => setMergeTarget({ id: c.id, nameEn: c.nameEn })}
                    >
                      {c.nameEn} <span className="muted">{c.baseUom}</span>
                    </button>
                  ))}
              </div>
              {mergeTarget && (
                <p style={{ marginTop: 10 }}>
                  <button
                    className="btn-primary"
                    type="button"
                    disabled={merge.isPending}
                    onClick={() => merge.mutate(mergeTarget.id)}
                  >
                    {merge.isPending
                      ? 'Merging…'
                      : `Retire ${item.nameEn} and move everything into ${mergeTarget.nameEn}`}
                  </button>
                </p>
              )}
            </>
          )}
        </div>
      )}

      <form className="panel" onSubmit={onSave}>
        <p className="panel-title">Item details</p>
        {save.error instanceof Error && <div className="alert-error">{save.error.message}</div>}
        <div className="form-grid">
          <label className="field">
            Name (English)
            <input className="input" value={form.nameEn} onChange={(e) => set('nameEn', e.target.value)} required />
          </label>
          <label className="field">
            Name (Hindi)
            <input className="input" value={form.nameHi} onChange={(e) => set('nameHi', e.target.value)} />
          </label>
          <label className="field">
            Category
            {/* A picker rather than free text. Typing it was how "fruit" became
                a second category beside "Fruit": both are valid names, nothing
                folded them together, and every category filter then listed the
                pair with no way to merge them. Adding a genuinely new one is
                still one click — it just has to be deliberate. */}
            <select
              className="input"
              value={addingCategory ? '__new__' : form.category}
              onChange={(e) => {
                if (e.target.value === '__new__') {
                  setAddingCategory(true)
                  setNewCategory('')
                } else {
                  setAddingCategory(false)
                  set('category', e.target.value)
                }
              }}
            >
              {/* The item's own category leads even if it is not in the known
                  list — opening an item must never silently re-file it. */}
              {!categories.includes(form.category) && form.category !== '' && (
                <option value={form.category}>{form.category}</option>
              )}
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
              <option value="__new__">+ Add a new category…</option>
            </select>
          </label>
          {addingCategory && (
            <label className="field">
              New category name
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  placeholder="e.g. Flower, Exotic, Herb"
                  autoFocus
                />
                <button
                  className="btn-secondary"
                  type="button"
                  disabled={newCategory.trim() === '' || addCategory.isPending}
                  onClick={() => addCategory.mutate(newCategory.trim())}
                >
                  {addCategory.isPending ? 'Adding…' : 'Add'}
                </button>
              </div>
              {categoryError !== null && <span className="alert-error">{categoryError}</span>}
              <span className="helper-text">
                Added to the tenant's list straight away, so it can be picked here and
                accepted by the bulk importer before any item uses it. An existing name
                in another spelling resolves to the one already stored.
              </span>
            </label>
          )}
          <label className="field">
            Buy group
            <input
              className="input"
              value={form.buyGroup}
              onChange={(e) => set('buyGroup', e.target.value)}
              placeholder="e.g. Baby Potato — leave blank if bought on its own"
            />
            {/* Named rather than picked from a list on purpose: the group is a
                thing the buyer recognises at the mandi, and typing the same
                name on each SKU is what joins them. Deriving it from the item
                name instead would file "Onion 425 gm" and "Onion - Sambhar
                500 gm" under one heading, and nobody would find out until the
                wrong quantity had been bought. */}
            <span className="helper-text">
              Items sharing this name become one line on the buying list, with their
              requirements added up. What is bought is split back across them by what
              each still needs. Leave blank for an item bought on its own.
            </span>
          </label>
          {/* Editable, but only while nothing is counted in it. The server is
              the authority: it refuses with the reason once the item has
              orders, stock or invoices, and that message is shown on save. It
              used to be flatly read-only, which meant an item created by the
              Quarantine screen — always kilograms, never asked — could never be
              corrected to the unit the goods are actually traded in. */}
          <label className="field">
            Counted in
            <select
              className="input"
              value={form.baseUom}
              onChange={(e) => set('baseUom', e.target.value)}
            >
              <option value="kg">kg — weighed</option>
              <option value="piece">piece — counted (a marketplace &ldquo;unit&rdquo;)</option>
              <option value="bunch">bunch</option>
              <option value="dozen">dozen</option>
            </select>
            <span className="helper-text">
              What stock, grading and packing count this item in — and what the conversions
              below are expressed in. Can only be changed while the item has no orders, stock
              or history; after that, create the item you want and merge this one into it.
            </span>
          </label>
          <label className="field">
            Buffer %
            <input className="input" type="number" min="0" step="0.1" value={form.bufferPct} onChange={(e) => set('bufferPct', e.target.value)} />
            <span className="helper-text">
              Leave blank for no buffer — the item is bought at the demand. Enter a % only to buy
              that much extra as a safety margin.
            </span>
          </label>
          <label className="field">
            Wastage % override
            <input className="input" type="number" min="0" step="0.1" value={form.wastagePctOverride} onChange={(e) => set('wastagePctOverride', e.target.value)} />
            <span className="helper-text">
              Learned:{' '}
              {learningQuery.data?.learnedPct != null
                ? `${learningQuery.data.learnedPct}%`
                : item.wastagePctLearned !== null
                  ? `${item.wastagePctLearned}%`
                  : 'not yet available'}
              {learningQuery.data?.windowDays
                ? ` over the last ${learningQuery.data.windowDays} days`
                : ''}
              {learningQuery.data?.computedAt
                ? `, computed ${formatDateTime(learningQuery.data.computedAt)}`
                : learningQuery.data && learningQuery.data.learnedPct == null
                  ? ' (never computed — no grading history in the window)'
                  : ''}
              . Leave blank to use the learned value.
            </span>
          </label>
          <label className="field">
            Rate band min ₹
            <input className="input" type="number" min="0" step="0.01" value={form.rateBandMin} onChange={(e) => set('rateBandMin', e.target.value)} />
            <span className="helper-text">
              Leave blank for no limit — a buy outside the band needs an explicit
              confirmation. Do not enter 0: that is a limit of zero, not “unset”.
            </span>
          </label>
          <label className="field">
            Rate band max ₹
            <input className="input" type="number" min="0" step="0.01" value={form.rateBandMax} onChange={(e) => set('rateBandMax', e.target.value)} />
            <span className="helper-text">Leave blank for no limit.</span>
          </label>
          {rateBand && rateBand.count > 0 && rateBand.min !== null && rateBand.max !== null && (
            <div className="field field-wide" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <span className="helper-text" style={{ margin: 0 }}>
                Suggested from last 30 days: {formatINR(rateBand.min)}–{formatINR(rateBand.max)} ({rateBand.count}{' '}
                {rateBand.count === 1 ? 'purchase' : 'purchases'})
              </span>
              <button
                className="btn-secondary"
                type="button"
                onClick={() => {
                  set('rateBandMin', rateBand.min ?? '')
                  set('rateBandMax', rateBand.max ?? '')
                }}
              >
                Use
              </button>
            </div>
          )}
          <label className="field">
            Max entry qty
            <input className="input" type="number" min="0" step="1" value={form.maxEntryQty} onChange={(e) => set('maxEntryQty', e.target.value)} />
            <span className="helper-text">
              Largest quantity one purchase or stock-in may record before it has to
              be confirmed. Leave blank for no limit.
            </span>
          </label>
          <label className="field">
            HSN code
            <input className="input" value={form.hsnCode} onChange={(e) => set('hsnCode', e.target.value)} placeholder="e.g. 0709" />
          </label>
          <label className="field">
            GST rate %
            <input className="input" type="number" min="0" max="28" step="0.01" value={form.gstRate} onChange={(e) => set('gstRate', e.target.value)} placeholder="e.g. 5" />
          </label>
          <label className="field">
            Status
            <select className="input" value={form.status} onChange={(e) => set('status', e.target.value)}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
          <label className="field" style={{ justifyContent: 'flex-end' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={form.catchWeight}
                onChange={(e) => set('catchWeight', e.target.checked)}
              />
              Catch-weight item
            </span>
          </label>
          {form.catchWeight && (
            <>
              <label className="field">
                Nominal pack weight (kg)
                {/* step 0.001, matching NUMERIC(10,3). It was 0.1 — 100-gram
                    granularity — so a dragon fruit weighing 350 g could not be
                    entered at all: the browser refused 0.35 with "the two
                    nearest valid values are 0.3 and 0.4". Produce weights are
                    exactly the case this field exists for. */}
                <input className="input" type="number" min="0" step="0.001" value={form.nominalPackWeight} onChange={(e) => set('nominalPackWeight', e.target.value)} />
                <span className="helper-text">
                  What one of these typically weighs, in kg — 350 g is 0.35.
                </span>
              </label>
              <label className="field">
                Weight variance %
                <input className="input" type="number" min="0" step="0.1" value={form.weightVariancePct} onChange={(e) => set('weightVariancePct', e.target.value)} />
              </label>
            </>
          )}
          <label className="field field-wide">
            Aliases
            <input className="input" value={form.aliases} onChange={(e) => set('aliases', e.target.value)} placeholder="A100, A-100X" />
            <span className="helper-text">Comma separated.</span>
          </label>
          <div className="field field-wide">
            <span>Unit conversions</span>
            <span className="helper-text">
              1 unit = N {form.baseUom || 'kg'} (base UOM). Used to convert purchase and import quantities to the base
              unit — e.g. crate = 20, pack = 0.5, piece = 0.2. To say what one piece WEIGHS, add a kg row: 1 kg = 5 piece means 200 g each.
            </span>
            {form.uomConversions.map((c, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                <select
                  className="input"
                  value={c.unit}
                  onChange={(e) => setConv(i, 'unit', e.target.value)}
                  aria-label={`Conversion unit ${i + 1}`}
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
                  {/* An existing value the list does not offer stays selectable
                      and selected, so opening an item never silently rewrites
                      data that other rows already point at. It is labelled so
                      whoever opens the item can see it needs correcting. */}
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
                  onChange={(e) => setConv(i, 'factor', e.target.value)}
                  aria-label={`Conversion factor ${i + 1}`}
                />
                {/* The right side is selectable too. A crate is 35 bunches and
                    17.5 kg; forcing every row to end in the base unit meant the
                    second of those could not be typed at all. Whatever is
                    chosen, the row is converted back to the base before saving
                    — see toBaseFactor. */}
                <select
                  className="input"
                  style={{ width: 130 }}
                  value={c.toUnit || form.baseUom}
                  onChange={(e) => setConv(i, 'toUnit', e.target.value)}
                  aria-label={`Conversion target unit ${i + 1}`}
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
                <button className="btn-secondary" type="button" onClick={() => removeConv(i)}>
                  Remove
                </button>
              </div>
            ))}
            {form.uomConversions.some((c) => conversionMeaning(c.unit, c.factor, form.baseUom) !== '') && (
              <ul className="helper-text" style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                {form.uomConversions.map((c, i) => {
                  if (!c.unit.trim() || c.factor.trim() === '') return null
                  const to = (c.toUnit || form.baseUom).trim()
                  const viaBase = to.toLowerCase() !== (form.baseUom || '').toLowerCase()
                  const base = toBaseFactor(form.uomConversions, c, form.baseUom)
                  if (base === null) {
                    return (
                      <li key={i} style={{ color: 'var(--danger, #A32D2D)' }}>
                        1 {c.unit} = {c.factor} {to} — cannot be saved yet:{' '}
                        {bridgeProblem(form.uomConversions, c, form.baseUom)}
                      </li>
                    )
                  }
                  return (
                    <li key={i}>
                      {conversionMeaning(c.unit, String(base), form.baseUom)}
                      {viaBase ? ` (typed as 1 ${c.unit} = ${c.factor} ${to})` : ''}
                    </li>
                  )
                })}
              </ul>
            )}
            <div style={{ marginTop: 6 }}>
              <button className="btn-secondary" type="button" onClick={addConv}>
                Add conversion
              </button>
            </div>
          </div>
        </div>
        <div className="form-actions">
          <button className="btn-primary" type="submit" disabled={!dirty || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save changes'}
          </button>
          {dirty && !save.isPending && (
            <button className="btn-secondary" type="button" onClick={() => setForm(toForm(item))}>
              Discard
            </button>
          )}
          {!dirty && save.isSuccess && <span className="helper-text">Saved.</span>}
        </div>
      </form>

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Activity</h2>
        <span className="toolbar-spacer" />
        <div role="group" aria-label="Activity window" style={{ display: 'flex', gap: 6 }}>
          {[7, 9, 30].map((d) => (
            <button
              key={d}
              type="button"
              className={activityDays === d ? 'btn-primary' : 'btn-secondary'}
              aria-pressed={activityDays === d}
              onClick={() => setActivityDays(d)}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      <div className="panel">
        {activityQuery.error instanceof Error && <div className="alert-error">{activityQuery.error.message}</div>}
        <div className="form-grid">
          <div className="field">
            <span className="helper-text" style={{ margin: 0 }}>Purchased (last {activityDays}d)</span>
            <strong>{activity ? `${activity.purchased} ${item.baseUom}` : '…'}</strong>
          </div>
          <div className="field">
            <span className="helper-text" style={{ margin: 0 }}>Packed (last {activityDays}d)</span>
            <strong>{activity ? `${activity.packed} ${item.baseUom}` : '…'}</strong>
          </div>
          <div className="field">
            <span className="helper-text" style={{ margin: 0 }}>Dispatched (last {activityDays}d)</span>
            <strong>{activity ? `${activity.dispatched} ${item.baseUom}` : '…'}</strong>
          </div>
          <div className="field">
            <span className="helper-text" style={{ margin: 0 }}>Wastage (last {activityDays}d)</span>
            <strong>{activity ? `${activity.wastage} ${item.baseUom}` : '…'}</strong>
          </div>
          <div className="field">
            <span className="helper-text" style={{ margin: 0 }}>Current stock (on hand)</span>
            <strong>{activity ? `${activity.currentStock} ${item.baseUom}` : '…'}</strong>
          </div>
        </div>
      </div>

      {id !== undefined && <ItemSuppliers itemId={id} />}

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Channel links</h2>
        <span className="toolbar-spacer" />
        <button className="btn-secondary" type="button" onClick={() => setShowLinkForm((v) => !v)}>
          {showLinkForm ? 'Close' : 'Add channel link'}
        </button>
      </div>

      {showLinkForm && (
        <form className="panel" onSubmit={onAddLink}>
          <p className="panel-title">Link to a channel listing</p>
          {addLink.error instanceof Error && (
            <div className="alert-error">{addLink.error.message}</div>
          )}
          <div className="form-grid">
            <label className="field">
              Channel
              <select
                className="input"
                value={linkForm.channelId}
                onChange={(e) => setLinkForm({ ...linkForm, channelId: e.target.value })}
                required
              >
                <option value="">Select channel</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Channel SKU code
              <input
                className="input"
                value={linkForm.channelCode}
                onChange={(e) => setLinkForm({ ...linkForm, channelCode: e.target.value })}
                placeholder="BLK-APL-01"
                required
              />
              {/*
                Codes are 16 random characters — nobody types VEGF7EZ6NTGSCA9Y
                from memory. The channel already told us every code it uses and
                what it calls each one, so pick from that. Codes still waiting
                in quarantine are the ones you most likely want, so they lead.
              */}
              {linkForm.channelId && (
                <ChannelArticlePicker
                  channelId={linkForm.channelId}
                  onPick={(a) =>
                    setLinkForm({
                      ...linkForm,
                      channelCode: a.channelCode,
                      channelName: a.nameEn,
                      // Deliberately NOT guessed from the file's wording — see
                      // ADR 0007: the same pack is written "1 unit" by one
                      // marketplace and "1 unit (2 kg)" by another, so the
                      // string cannot tell two units apart. Empty means "same
                      // unit as the item", which never splits a product in two.
                      purchaseUom: '',
                      nominalPackWeight: '',
                      weightVariancePct: '',
                    })
                  }
                />
              )}
            </label>
            <label className="field">
              Listing name
              <input
                className="input"
                value={linkForm.channelName}
                onChange={(e) => setLinkForm({ ...linkForm, channelName: e.target.value })}
                placeholder="Apple Shimla (1 kg)"
              />
            </label>
            <label className="field">
              Bought in
              <select
                className="input"
                value={linkForm.purchaseUom}
                onChange={(e) => setLinkForm({ ...linkForm, purchaseUom: e.target.value })}
              >
                <option value="">{item?.baseUom ?? 'kg'} (item default)</option>
                {/* Same units the conversion picker offers, so a purchase unit
                    always has a conversion that can reach the base. */}
                {CONVERSION_UNITS.map((g) => (
                  <optgroup key={g.group} label={g.group}>
                    {g.units.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </optgroup>
                ))}
                {linkForm.purchaseUom !== '' && !KNOWN_UNITS.includes(linkForm.purchaseUom) && (
                  <option value={linkForm.purchaseUom}>{linkForm.purchaseUom}</option>
                )}
              </select>
              <small className="muted">
                One item can be bought in more than one unit — this channel by the piece and
                another by weight. The purchase list then shows a line per unit under this
                item&rsquo;s name.
              </small>
            </label>
            <label className="field">
              One ordered unit = ? {linkForm.purchaseUom || item?.baseUom || 'kg'}
              <input
                className="input"
                type="number"
                min="0"
                step="0.001"
                value={linkForm.packQty}
                onChange={(e) => setLinkForm({ ...linkForm, packQty: e.target.value })}
                placeholder={(linkForm.purchaseUom || item?.baseUom) === 'piece' ? '3' : '0.5'}
              />
              <small className="muted">
                What one unit on this channel&rsquo;s order amounts to. Set it here and no
                rewording of the pack in a future file can change it. Leave blank to keep
                reading the pack out of the file&rsquo;s own UOM text.
              </small>
            </label>
            {item?.catchWeight && (
              <label className="field">
                One pack weighs (kg) — this channel
                <input
                  className="input"
                  type="number"
                  min="0"
                  step="0.001"
                  value={linkForm.nominalPackWeight}
                  onChange={(e) => setLinkForm({ ...linkForm, nominalPackWeight: e.target.value })}
                  placeholder="0.175"
                />
                {/* The marketplaces disagree about the same produce — Blinkit
                    sells an avocado as 150-200 g where Flipkart says 140-170 g.
                    One figure on the item needs a tolerance wide enough to flag
                    nothing, so the packing check could never fire usefully. */}
                <small className="muted">
                  What one of this channel&rsquo;s packs typically weighs. Packing warns when a
                  packed weight strays from it. Leave blank to use the item&rsquo;s own figure
                  {item?.nominalPackWeight ? ` (${item.nominalPackWeight} kg)` : ''}.
                </small>
              </label>
            )}
            {item?.catchWeight && (
              <label className="field">
                Tolerance (%) — this channel
                <input
                  className="input"
                  type="number"
                  min="0"
                  step="0.1"
                  value={linkForm.weightVariancePct}
                  onChange={(e) => setLinkForm({ ...linkForm, weightVariancePct: e.target.value })}
                  placeholder="20"
                />
                {/* The tolerance has to sit with the weight it bounds. Bottle
                    gourd is 500 g on both marketplaces, but Blinkit takes
                    400-600 g and Flipkart wants 475-525 — one shared figure
                    either never fires or fires on every legitimate pack. */}
                <small className="muted">
                  How far a pack may stray from that weight before packing flags it. Blank uses the
                  item&rsquo;s own
                  {item?.weightVariancePct ? ` (${item.weightVariancePct}%)` : ' figure'}.
                </small>
              </label>
            )}
            <label className="field">
              Channel price ₹
              <input
                className="input"
                type="number"
                min="0"
                step="0.01"
                value={linkForm.channelPrice}
                onChange={(e) => setLinkForm({ ...linkForm, channelPrice: e.target.value })}
              />
            </label>
            <label className="field field-wide">
              Quality spec
              <input
                className="input"
                value={linkForm.qualitySpec}
                onChange={(e) => setLinkForm({ ...linkForm, qualitySpec: e.target.value })}
                placeholder="80–90 mm, Grade A"
              />
            </label>
          </div>
          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={addLink.isPending}>
              {addLink.isPending ? 'Linking…' : 'Add link'}
            </button>
          </div>
        </form>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Channel</th>
              <th>SKU code</th>
              <th>Listing name</th>
              <th>Bought in</th>
              <th className="num">1 unit =</th>
              <th className="num">Price</th>
              <th>Quality spec</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {linksQuery.isPending && (
              <tr>
                <td colSpan={9} className="muted">Loading…</td>
              </tr>
            )}
            {!linksQuery.isPending && links.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">Not linked to any channel yet.</td>
              </tr>
            )}
            {links.map((l) => {
              const channel = channels.find((c) => c.id === l.channelId)
              return (
                <tr key={l.id}>
                  <td>
                    {channel?.name ?? l.channelId}{' '}
                    {channel && <span className="chip">{channel.code}</span>}
                  </td>
                  <td>{l.channelCode}</td>
                  <td>{l.channelName}</td>
                  <td>
                    {/* The unit this channel's demand is bought in. Stored
                        since ADR 0007 rev 2 but never shown, so a unit picked
                        wrongly while mapping was invisible afterwards — the
                        buy list would quietly carry a second line under the
                        same product and nothing on screen said why. */}
                    {l.purchaseUom ? (
                      <span className="chip">{l.purchaseUom}</span>
                    ) : (
                      <span className="muted" title="This SKU feeds the item's own unit">
                        same as item ({item?.baseUom ?? '—'})
                      </span>
                    )}
                  </td>
                  <td className="num">
                    {l.packQty
                      ? /* packQty counts in the LINK's purchase unit, not the
                           item's base unit — labelling it with baseUom read as
                           "2 kg" for a pack actually bought by the piece. */
                        `${l.packQty} ${l.purchaseUom || item?.baseUom || ''}`
                      : <span className="muted" title="Resolved from the file's UOM text">from file</span>}
                  </td>
                  <td className="num">{l.channelPrice !== null ? formatINR(l.channelPrice) : '—'}</td>
                  <td className="muted">{l.qualitySpec ?? '—'}</td>
                  <td>
                    <span className={`pill ${l.status === 'active' ? 'pill-green' : 'pill-amber'}`}>
                      {l.status === 'active' ? 'Active' : l.status}
                    </span>
                  </td>
                  <td className="num">
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: '3px 10px', fontSize: 12, color: 'var(--danger, #A32D2D)' }}
                      disabled={unmapLink.isPending}
                      title="Remove this mapping — the SKU code stops resolving to this item, its ordered lines are removed, and it goes back to quarantine"
                      onClick={() => {
                        const ok = window.confirm(
                          `Unmap ${channel?.name ?? 'this channel'} code ${l.channelCode} from ${item?.nameEn ?? 'this item'}?\n\n` +
                            'Any order lines this code produced are removed and the code returns to quarantine ' +
                            'for a fresh decision. This cannot be undone.',
                        )
                        if (ok) unmapLink.mutate(l.id)
                      }}
                    >
                      {unmapLink.isPending && unmapLink.variables === l.id ? 'Unmapping…' : 'Unmap'}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <h2 className="section-title" style={{ marginTop: 24 }}>Audit trail</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>User</th>
              <th>Action</th>
              <th>Change</th>
            </tr>
          </thead>
          <tbody>
            {auditQuery.isPending && (
              <tr>
                <td colSpan={4} className="muted">Loading…</td>
              </tr>
            )}
            {!auditQuery.isPending && audit.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">No changes recorded yet.</td>
              </tr>
            )}
            {audit.map((a) => (
              <tr key={a.id}>
                <td className="muted">{formatDate(a.ts)}</td>
                <td>{a.userName ?? '—'}</td>
                <td>
                  <span className="chip">{a.action.replace(/^item\./, '')}</span>
                </td>
                <td className="muted">{auditSummary(a.before, a.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

/**
 * Pick a channel SKU from what that channel actually orders.
 *
 * Marketplace codes are opaque 16-character strings, so typing one is a
 * transcription exercise with no feedback until the save fails. The channel
 * article list already knows every code it uses and the name it uses for each;
 * codes still sitting in quarantine come first, because those are the ones with
 * demand waiting on a decision.
 */
function ChannelArticlePicker({
  channelId,
  onPick,
}: {
  channelId: string
  onPick: (a: ChannelArticle) => void
}) {
  const [search, setSearch] = useState('')
  const articles = useQuery({
    queryKey: ['channels', channelId, 'articles'],
    queryFn: () => api<{ articles: ChannelArticle[] }>(`/api/v1/channels/${channelId}/articles`),
  })

  const all = articles.data?.articles ?? []
  const q = search.trim().toLowerCase()
  const matches = all
    .filter((a) => !q || a.nameEn.toLowerCase().includes(q) || a.channelCode.toLowerCase().includes(q))
    // Unmapped first: those are the codes holding up a buy list.
    .sort((a, b) => Number(a.itemId !== null) - Number(b.itemId !== null))
    .slice(0, 8)

  return (
    <div style={{ marginTop: 6 }}>
      <input
        className="input"
        type="search"
        placeholder="…or find it in this channel's list"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {articles.isPending && <small className="muted">Loading this channel&rsquo;s codes…</small>}
      {!articles.isPending && all.length === 0 && (
        <small className="muted">This channel has not ordered anything yet.</small>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {matches.map((a) => (
          <button
            key={a.id}
            type="button"
            className="btn-secondary"
            style={{ padding: '2px 8px', fontSize: 12 }}
            onClick={() => onPick(a)}
            title={`${a.channelCode} — ordered as ${a.baseUom}`}
          >
            {a.nameEn}{' '}
            <span className="muted">
              {a.itemId === null ? '· unmapped' : '· mapped'}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
