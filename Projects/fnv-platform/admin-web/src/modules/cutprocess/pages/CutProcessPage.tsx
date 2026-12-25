import { useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { Channel, Indent, Item, QuarantineRow } from '../../../lib/apiTypes'
import { useDateFilter } from '../../../lib/dateFilter'
import { formatQty } from '../../../lib/format'

// Words that mark an imported name as a cut/processed product — a basket, not
// plain produce. Mirrors the backend's list (ind/quarantine.go) so the two
// screens agree on what "cut" means.
const CUT_WORDS = new Set([
  'cut', 'cuts', 'diced', 'dice', 'cubes', 'cubed', 'sliced', 'slices', 'shredded',
  'grated', 'chopped', 'florets', 'floret', 'peeled', 'chunks', 'chunk', 'strips',
  'julienne', 'chaat', 'mix', 'veggie',
])
function isCutName(name: string): boolean {
  return name
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((w) => CUT_WORDS.has(w))
}

/** One incoming cut SKU awaiting a recipe, with the stores that ordered it. */
interface IncomingCut {
  rowId: string
  indentId: string
  channel: string
  channelCode: string
  itemName: string
  totalQty: number
  uom: string
  /** A basket already suggested for this SKU (name/word match), if any. */
  suggestedBasket?: { itemId: string; nameEn: string }
}

/** The units a component quantity can be expressed in — same short vocabulary the
 *  item form uses, plus grams for the "250 g of apple" case. */
const UOM_OPTIONS = ['kg', 'g', 'piece', 'bunch', 'dozen'] as const

interface RecipeComponent {
  componentItemId: string
  nameEn: string
  baseUom: string
  qty: string
  uom: string
}
/** A marketplace SKU code this basket is ordered under, so an indent maps to it. */
interface RecipeChannel {
  linkId: string
  channelId: string
  channelName: string
  channelCode: string
}
interface Recipe {
  itemId: string
  productCode: string
  nameEn: string
  baseUom: string
  status: string
  components: RecipeComponent[]
  channels: RecipeChannel[]
}

/** A component row being assembled in the create form. */
interface DraftComponent {
  componentItemId: string
  qty: string
  uom: string
}

/**
 * Cut & Process — composite "basket" recipes.
 *
 * A basket (e.g. "Pooja Basket") is its own item with a bill of materials. It is
 * ordered by channels like any SKU, but never bought: purchasing explodes it
 * into its components, and packing assembles it from them. Created here because
 * the thing that defines it — the components — has no home on the item form.
 */
export default function CutProcessPage() {
  const queryClient = useQueryClient()
  const { dayParam: date } = useDateFilter()
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<Recipe | null>(null)
  const [prefill, setPrefill] = useState<RecipePrefill | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  // The incoming row to resolve after a recipe is created from it (onboarding).
  const pendingResolve = useRef<string | null>(null)

  const recipesQuery = useQuery({
    queryKey: ['recipes'],
    queryFn: () => api<{ recipes: Recipe[] }>('/api/v1/recipes'),
  })
  const recipes = recipesQuery.data?.recipes ?? []

  const del = useMutation({
    mutationFn: (itemId: string) => api<{ ok: boolean }>(`/api/v1/recipes/${itemId}`, { method: 'DELETE' }),
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not delete'),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['recipes'] }),
  })

  // ── Incoming cut items from the day's indent that have no recipe yet ──────
  // These are the unmatched (quarantined) SKUs whose name says "cut/processed".
  // Each becomes a basket by creating a recipe for it here, or mapping it to an
  // existing one — after which the order routes to Cut & Process and explodes
  // into the buying list.
  const indentsQuery = useQuery({
    queryKey: ['indents', date],
    queryFn: () => api<{ indents: Indent[] }>(`/api/v1/indents?date=${date}`),
  })
  const withOpen = (indentsQuery.data?.indents ?? []).filter((i) => i.openQuarantine > 0)
  const incomingQuery = useQuery({
    queryKey: ['cut-incoming', date, withOpen.map((i) => i.id).join(',')],
    enabled: indentsQuery.isSuccess,
    queryFn: async (): Promise<IncomingCut[]> => {
      const perIndent = await Promise.all(
        withOpen.map(async (ind) => {
          const res = await api<{ rows: QuarantineRow[] }>(`/api/v1/indents/${ind.id}/quarantine`)
          return res.rows
            .filter((r) => r.status === 'open' && isCutName(r.itemName))
            .map((r) => ({ row: r, indent: ind }))
        }),
      )
      // One entry per channel SKU (a code across many stores is one decision).
      const byCode = new Map<string, IncomingCut>()
      for (const { row, indent } of perIndent.flat()) {
        const key = `${indent.channelCode}/${row.channelCode}`
        const basket = (row.suggestions ?? []).find((s) => s.isRecipe)
        const existing = byCode.get(key)
        if (existing) {
          existing.totalQty += Number(row.qty || 0)
        } else {
          byCode.set(key, {
            rowId: row.id,
            indentId: indent.id,
            channel: indent.channelCode,
            channelCode: row.channelCode,
            itemName: row.itemName,
            totalQty: Number(row.qty || 0),
            uom: row.uom,
            suggestedBasket: basket ? { itemId: basket.itemId, nameEn: basket.nameEn } : undefined,
          })
        }
      }
      return [...byCode.values()]
    },
  })
  const incoming = incomingQuery.data ?? []

  // Map an incoming SKU to a basket (existing or freshly created): resolving the
  // quarantine row attaches the code to the basket and creates the order line.
  const resolveToBasket = useMutation({
    mutationFn: ({ rowId, itemId }: { rowId: string; itemId: string }) =>
      api<{ itemId: string }>(`/api/v1/quarantine/${rowId}/resolve`, { body: { itemId } }),
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not map the cut item'),
    onSuccess: () => {
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['cut-incoming'] })
      void queryClient.invalidateQueries({ queryKey: ['indents'] })
      void queryClient.invalidateQueries({ queryKey: ['requirements'] })
      void queryClient.invalidateQueries({ queryKey: ['recipes'] })
    },
  })

  function startCreateRecipe(c: IncomingCut) {
    setEditing(null)
    pendingResolve.current = c.rowId
    // Seed the name from the SKU and the code as a starting product code; the
    // operator picks the components. The code is attached by resolving the row
    // after the basket is created.
    setPrefill({ nameEn: c.itemName, productCode: c.channelCode })
    setShowForm(true)
  }

  function closeForm() {
    setShowForm(false)
    setEditing(null)
    setPrefill(undefined)
    pendingResolve.current = null
  }

  return (
    <>
      <div className="title-row">
        <h2 className="page-title">Cut &amp; Process</h2>
        <span className="muted">Baskets assembled during packing, bought as components</span>
        <span className="toolbar-spacer" />
        <button
          className="btn-primary"
          type="button"
          onClick={() => {
            if (showForm) {
              closeForm()
            } else {
              setEditing(null)
              setPrefill(undefined)
              pendingResolve.current = null
              setShowForm(true)
            }
          }}
        >
          {showForm ? 'Close' : 'Create recipe'}
        </button>
      </div>

      <p className="helper-text" style={{ margin: '0 0 12px' }}>
        A basket is ordered by channels like any item, but never appears on the buying list — each
        basket ordered adds its components to the day's buying instead. In packing it shows as
        whole baskets, and assembling one draws its components down from stock.
      </p>

      {error && <div className="alert-error">{error}</div>}
      {del.error instanceof Error && <div className="alert-error">{del.error.message}</div>}

      {incoming.length > 0 && (
        <div className="panel" style={{ marginBottom: 14, borderColor: 'var(--warn-border, #e6c200)' }}>
          <p className="panel-title" style={{ margin: '0 0 4px' }}>
            Cut items from the day&apos;s order — {incoming.length} need a recipe
          </p>
          <p className="helper-text" style={{ margin: '0 0 10px' }}>
            These arrived on the indent but aren&apos;t tied to a basket yet, so they&apos;re waiting
            in the order. Make each one a basket — reuse a matching recipe, or create a new one — and
            it routes to Cut &amp; Process with its components added to the buying list.
          </p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Channel</th>
                  <th className="num">Qty</th>
                  <th>Code</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {incoming.map((c) => (
                  <tr key={`${c.channel}/${c.channelCode}`}>
                    <td>{c.itemName}</td>
                    <td><span className="chip">{c.channel}</span></td>
                    <td className="num">{formatQty(String(c.totalQty))} <span className="muted">{c.uom}</span></td>
                    <td className="muted">{c.channelCode}</td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      {c.suggestedBasket && (
                        <button
                          className="btn-primary"
                          type="button"
                          style={{ padding: '3px 10px', fontSize: 12, marginRight: 6 }}
                          disabled={resolveToBasket.isPending}
                          title={`Map this SKU to the existing basket "${c.suggestedBasket.nameEn}"`}
                          onClick={() =>
                            resolveToBasket.mutate({ rowId: c.rowId, itemId: c.suggestedBasket!.itemId })
                          }
                        >
                          🧺 Use {c.suggestedBasket.nameEn}
                        </button>
                      )}
                      <button
                        className="btn-secondary"
                        type="button"
                        style={{ padding: '3px 10px', fontSize: 12 }}
                        onClick={() => startCreateRecipe(c)}
                      >
                        Create recipe
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showForm && (
        <RecipeForm
          editing={editing}
          prefill={prefill}
          onDone={closeForm}
          onSaved={(id) => {
            if (pendingResolve.current) {
              resolveToBasket.mutate({ rowId: pendingResolve.current, itemId: id })
              pendingResolve.current = null
            }
          }}
        />
      )}

      {recipesQuery.isPending && <p className="muted">Loading…</p>}
      {recipesQuery.data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Basket</th>
                <th>Code</th>
                <th>Unit</th>
                <th>Marketplace codes</th>
                <th>Recipe</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {recipes.map((r) => (
                <tr key={r.itemId} style={r.status !== 'active' ? { opacity: 0.5 } : undefined}>
                  <td>{r.nameEn}</td>
                  <td className="muted">{r.productCode}</td>
                  <td className="muted">{r.baseUom}</td>
                  <td>
                    {r.channels.length === 0 ? (
                      <span className="pill pill-amber" title="No indent will map to this basket until it has a marketplace code">
                        no code
                      </span>
                    ) : (
                      r.channels.map((ch) => (
                        <span key={ch.linkId} className="chip" style={{ marginRight: 4 }}>
                          {ch.channelName}: {ch.channelCode}
                        </span>
                      ))
                    )}
                  </td>
                  <td>
                    {r.components.map((c) => (
                      <span key={c.componentItemId} className="chip" style={{ marginRight: 4 }}>
                        {c.nameEn} {c.qty} {c.uom}
                      </span>
                    ))}
                  </td>
                  <td className="num" style={{ whiteSpace: 'nowrap' }}>
                    {r.status === 'active' && (
                      <>
                        <button
                          className="btn-secondary"
                          type="button"
                          style={{ padding: '3px 10px', fontSize: 12, marginRight: 6 }}
                          onClick={() => {
                            setPrefill(undefined)
                            pendingResolve.current = null
                            setEditing(r)
                            setShowForm(true)
                          }}
                        >
                          Edit
                        </button>
                        <button
                          className="btn-secondary"
                          type="button"
                          style={{ padding: '3px 10px', fontSize: 12 }}
                          disabled={del.isPending}
                          onClick={() => del.mutate(r.itemId)}
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {recipes.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 18 }}>
                    No baskets yet — create one to get started.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

/** Seed values when the form is opened to onboard an incoming cut item. */
interface RecipePrefill {
  nameEn?: string
  productCode?: string
}

function RecipeForm({
  editing,
  prefill,
  onDone,
  onSaved,
}: {
  editing: Recipe | null
  prefill?: RecipePrefill
  onDone: () => void
  /** Called with the new basket's id after a create (not on edit). */
  onSaved?: (itemId: string) => void
}) {
  const queryClient = useQueryClient()
  const isEditing = editing !== null
  const [productCode, setProductCode] = useState(editing?.productCode ?? prefill?.productCode ?? '')
  const [nameEn, setNameEn] = useState(editing?.nameEn ?? prefill?.nameEn ?? '')
  const [baseUom, setBaseUom] = useState(editing?.baseUom ?? 'piece')
  // The marketplace SKU codes this basket is ordered under. Prefilled on edit so
  // existing codes show and can be added to or removed. One row per channel SKU
  // (Blinkit / Flipkart / Zepto each have their own).
  const [links, setLinks] = useState<{ channelId: string; channelCode: string }[]>(
    editing && editing.channels.length > 0
      ? editing.channels.map((c) => ({ channelId: c.channelId, channelCode: c.channelCode }))
      : [{ channelId: '', channelCode: '' }],
  )
  const [components, setComponents] = useState<DraftComponent[]>(
    editing && editing.components.length > 0
      ? editing.components.map((c) => ({ componentItemId: c.componentItemId, qty: c.qty, uom: c.uom }))
      : [{ componentItemId: '', qty: '', uom: 'kg' }],
  )
  const [error, setError] = useState<string | null>(null)

  const itemsQuery = useQuery({
    queryKey: ['items', '', ''],
    queryFn: () => api<{ items: Item[] }>('/api/v1/items'),
  })
  // Components are ordinary produce items, never baskets themselves.
  const items = useMemo(
    () => (itemsQuery.data?.items ?? []).filter((i) => !(i as { isRecipe?: boolean }).isRecipe),
    [itemsQuery.data],
  )
  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const channels = channelsQuery.data?.channels ?? []

  const save = useMutation<unknown, Error, void>({
    mutationFn: () => {
      const comps = components
        .filter((c) => c.componentItemId && c.qty.trim() !== '')
        .map((c) => ({ componentItemId: c.componentItemId, qty: c.qty, uom: c.uom }))
      const channelLinks = links
        .filter((l) => l.channelId && l.channelCode.trim() !== '')
        .map((l) => ({ channelId: l.channelId, channelCode: l.channelCode.trim() }))
      if (isEditing) {
        // Editing reconciles the codes to exactly this set (added/removed), so
        // an indent under any of them maps to the basket → Cut & Process, not a
        // new plain item.
        return api<unknown>(`/api/v1/recipes/${editing.itemId}`, {
          method: 'PUT',
          body: { nameEn, components: comps, channelLinks },
        })
      }
      return api<{ id: string }>('/api/v1/recipes', {
        body: { productCode, nameEn, baseUom, components: comps, channelLinks },
      })
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not save'),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['recipes'] })
      // On a create, hand the new basket id back so the caller can map the
      // incoming cut item to it (onboarding flow).
      if (!isEditing && onSaved && res && typeof res === 'object' && 'id' in res) {
        onSaved((res as { id: string }).id)
      }
      onDone()
    },
  })

  const setComp = (i: number, patch: Partial<DraftComponent>) =>
    setComponents((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)))

  const canSave =
    (isEditing || productCode.trim() !== '') &&
    nameEn.trim() !== '' &&
    components.some((c) => c.componentItemId && c.qty.trim() !== '')

  return (
    <form
      className="panel"
      onSubmit={(e) => {
        e.preventDefault()
        setError(null)
        save.mutate()
      }}
    >
      <p className="panel-title">{isEditing ? `Edit ${editing.nameEn}` : 'New basket recipe'}</p>
      {error && <div className="alert-error">{error}</div>}

      <div className="form-grid">
        <label className="field">
          Name
          <input className="input" value={nameEn} onChange={(e) => setNameEn(e.target.value)} placeholder="Pooja Basket" />
        </label>
        <label className="field">
          Product code
          {/* The code identifies the item everywhere; it is not changed once the
              basket exists. Edit name and recipe here, code on the Items screen. */}
          <input
            className="input"
            value={productCode}
            onChange={(e) => setProductCode(e.target.value)}
            placeholder="PBSKT"
            disabled={isEditing}
          />
        </label>
        <label className="field">
          Counted in
          <select
            className="input"
            value={baseUom}
            onChange={(e) => setBaseUom(e.target.value)}
            disabled={isEditing}
          >
            <option value="piece">piece</option>
            <option value="bunch">bunch</option>
            <option value="dozen">dozen</option>
            <option value="kg">kg</option>
          </select>
        </label>
      </div>

      <p className="section-title" style={{ margin: '14px 0 4px' }}>Marketplace codes</p>
      <p className="helper-text" style={{ margin: '0 0 8px' }}>
        The SKU code each channel orders this basket under. An indent that carries one of these
        maps to the basket — routed to Cut &amp; Process and its components added to the buying
        list — instead of being created as a new item. Add one per channel it sells on.
      </p>
      <div className="table-wrap" style={{ marginBottom: 8 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Channel</th>
              <th>Code</th>
              <th style={{ width: 70 }} />
            </tr>
          </thead>
          <tbody>
            {links.map((l, i) => (
              <tr key={i}>
                <td>
                  <select
                    className="input"
                    value={l.channelId}
                    onChange={(e) => setLinks((ls) => ls.map((x, j) => (j === i ? { ...x, channelId: e.target.value } : x)))}
                  >
                    <option value="">— none —</option>
                    {channels.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    className="input"
                    value={l.channelCode}
                    placeholder="BLK-CUTVEG"
                    onChange={(e) => setLinks((ls) => ls.map((x, j) => (j === i ? { ...x, channelCode: e.target.value } : x)))}
                  />
                </td>
                <td>
                  {links.length > 1 && (
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: '3px 8px', fontSize: 12 }}
                      onClick={() => setLinks((ls) => ls.filter((_, j) => j !== i))}
                    >
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        className="btn-secondary"
        type="button"
        style={{ marginBottom: 4 }}
        onClick={() => setLinks((ls) => [...ls, { channelId: '', channelCode: '' }])}
      >
        + Add channel code
      </button>

      <p className="section-title" style={{ margin: '14px 0 8px' }}>Recipe — one basket contains</p>
      <div className="table-wrap" style={{ marginBottom: 10 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Qty</th>
              <th>Unit</th>
              <th style={{ width: 70 }} />
            </tr>
          </thead>
          <tbody>
            {components.map((c, i) => (
              <tr key={i}>
                <td>
                  <select
                    className="input"
                    value={c.componentItemId}
                    onChange={(e) => setComp(i, { componentItemId: e.target.value })}
                  >
                    <option value="">Select item</option>
                    {items.map((it) => (
                      <option key={it.id} value={it.id}>{it.nameEn}</option>
                    ))}
                  </select>
                </td>
                <td className="num">
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.001"
                    style={{ width: 90, textAlign: 'right' }}
                    value={c.qty}
                    onChange={(e) => setComp(i, { qty: e.target.value })}
                  />
                </td>
                <td>
                  <select className="input" style={{ width: 90 }} value={c.uom} onChange={(e) => setComp(i, { uom: e.target.value })}>
                    {UOM_OPTIONS.map((u) => (
                      <option key={u} value={u}>{u}</option>
                    ))}
                  </select>
                </td>
                <td>
                  {components.length > 1 && (
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: '3px 8px', fontSize: 12 }}
                      onClick={() => setComponents((cs) => cs.filter((_, j) => j !== i))}
                    >
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        className="btn-secondary"
        type="button"
        style={{ marginBottom: 12 }}
        onClick={() => setComponents((cs) => [...cs, { componentItemId: '', qty: '', uom: 'kg' }])}
      >
        + Add item
      </button>

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn-primary" type="submit" disabled={!canSave || save.isPending}>
          {save.isPending ? 'Saving…' : isEditing ? 'Save changes' : 'Create basket'}
        </button>
        <button className="btn-secondary" type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  )
}
