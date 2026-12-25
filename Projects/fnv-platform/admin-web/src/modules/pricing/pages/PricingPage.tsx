import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, API_BASE, getAccessToken } from '../../../lib/api'
import { formatINR } from '../../../lib/format'

/** Mirrors prc.row. Every decimal is a STRING on this wire, as everywhere else. */
interface PricingRow {
  linkId: string
  itemId: string
  /** OUR code for the item — the one used everywhere else in the system. */
  productCode: string
  /** The MARKETPLACE's code for this item — Blinkit's or Flipkart's, not our
   *  internal one. This screen is used alongside their conversation. */
  channelCode: string
  nameEn: string
  channel: string
  category: string
  baseUom: string
  /** A Cut & Process basket: base price is the summed cost of its components. */
  isRecipe?: boolean
  /** Null when the item has never been purchased — no cost is known. */
  basePrice: string | null
  /** Seeded from the channel link, editable here. Null leaves the price
   *  uncomputable rather than guessing a pack. */
  packQty: string | null
  gradingPct: string
  gradingMode: 'pct' | 'inr'
  vendorMargin: string
  vendorMarginMode: 'pct' | 'inr'
  packagingCost: string
  labourCost: string
  transitCost: string
  /** Null when an input it depends on is missing. Blank means "cannot be
   *  worked out", never zero. */
  finalLp: string | null
  steps: { label: string; value: string }[]
}

interface Manual {
  basePrice: string
  baseUom: string
  packQty: string
  gradingPct: string
  gradingMode: 'pct' | 'inr'
  vendorMargin: string
  vendorMarginMode: 'pct' | 'inr'
  packagingCost: string
  labourCost: string
  transitCost: string
}

/** The plain rupee columns — grading and margin carry a ₹/% toggle instead. */
const FLAT_KEYS: (keyof Manual)[] = ['packagingCost', 'labourCost', 'transitCost']

/** The units a price can be worked out in — the same short list the Items form
 *  offers, so a unit chosen here means the same thing there. */
const UOM_OPTIONS = ['kg', 'piece', 'bunch', 'dozen'] as const

/**
 * Landed price per marketplace SKU.
 *
 * One row per CHANNEL LINK, not per item: Green Chilli sells in three pack
 * sizes and the landed price of each differs, because the pack size multiplies
 * the material cost. A per-item row would have to pick one and be wrong about
 * the other two.
 *
 * Base price and pack size are read live — the first from the purchaser's most
 * recent rate, the second from the channel link — so a price cannot go stale
 * against a cost that has since moved. Everything else is typed here once and
 * edited when it changes.
 */
export default function PricingPage() {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<Record<string, Manual>>({})
  // Which marketplace's prices are being worked on. null = all of them.
  const [channel, setChannel] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savedId, setSavedId] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['pricing'],
    queryFn: () => api<{ rows: PricingRow[] }>('/api/v1/pricing'),
  })

  const save = useMutation({
    mutationFn: ({ linkId, body }: { linkId: string; body: Manual }) =>
      api<{ ok: boolean }>(`/api/v1/pricing/${linkId}`, { method: 'PUT', body }),
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not save'),
    onSuccess: (_r, v) => {
      setError(null)
      setSavedId(v.linkId)
      // Drop the local edit so the row goes back to showing the server's
      // figures — including the recomputed Final LP.
      setDraft((d) => {
        const next = { ...d }
        delete next[v.linkId]
        return next
      })
      void queryClient.invalidateQueries({ queryKey: ['pricing'] })
    },
  })

  /** Only the channels actually present — a chip that can only empty the
   *  screen is not a filter. */
  const channels = useMemo(() => {
    const seen = new Set((query.data?.rows ?? []).map((r) => r.channel))
    return [...seen].sort((a, b) => a.localeCompare(b))
  }, [query.data])

  /**
   * Streams the export with the bearer token — a plain <a href> cannot set an
   * Authorization header, and the endpoint is authenticated like any other.
   */
  const download = async (format: 'xlsx' | 'pdf') => {
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/api/v1/pricing?export=${format}`, {
        headers: {
          ...(getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {}),
        },
      })
      if (!res.ok) throw new Error(`Download failed (${res.status})`)
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `pricing.${format}`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed')
    }
  }

  const clear = useMutation({
    mutationFn: (linkId: string) =>
      api<{ ok: boolean }>(`/api/v1/pricing/${linkId}`, { method: 'DELETE' }),
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not clear'),
    onSuccess: () => {
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['pricing'] })
    },
  })

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (query.data?.rows ?? []).filter((r) => {
      if (channel !== null && r.channel !== channel) return false
      if (!q) return true
      return (
        r.nameEn.toLowerCase().includes(q) ||
        r.channelCode.toLowerCase().includes(q) ||
        r.channel.toLowerCase().includes(q)
      )
    })
  }, [query.data, search, channel])

  const valueOf = (r: PricingRow, k: keyof Manual): string => {
    const d = draft[r.linkId]?.[k]
    if (d !== undefined) return d
    // basePrice and packQty are the fields that can be null on the row — a blank
    // means "use the derived value", never zero.
    if (k === 'basePrice') return r.basePrice ?? ''
    if (k === 'packQty') return r.packQty ?? ''
    return (r as unknown as Record<string, string>)[k] ?? ''
  }

  const edit = (r: PricingRow, k: keyof Manual, v: string) => {
    setSavedId(null)
    setDraft((d) => {
      // Seed from the SERVER row the first time this SKU is touched, so a save
      // sends the whole set — a partial PUT would reset the fields left alone
      // back to zero.
      const current: Manual = d[r.linkId] ?? {
        basePrice: r.basePrice ?? '',
        baseUom: r.baseUom,
        packQty: r.packQty ?? '',
        gradingPct: r.gradingPct,
        gradingMode: r.gradingMode,
        vendorMargin: r.vendorMargin,
        vendorMarginMode: r.vendorMarginMode,
        packagingCost: r.packagingCost,
        labourCost: r.labourCost,
        transitCost: r.transitCost,
      }
      return { ...d, [r.linkId]: { ...current, [k]: v } }
    })
  }

  return (
    <>
      <div className="title-row">
        <h2 className="page-title">Pricing</h2>
        <span className="muted">Landed price per marketplace pack</span>
        <span className="toolbar-spacer" />
        {/* Built from the channels actually present, so a new marketplace
            appears here the moment it has a listing — nothing to maintain. */}
        <select
          className="input"
          style={{ maxWidth: 180 }}
          value={channel ?? ''}
          onChange={(e) => setChannel(e.target.value === '' ? null : e.target.value)}
          aria-label="Filter by channel"
        >
          <option value="">All channels</option>
          {channels.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          className="input"
          style={{ maxWidth: 240 }}
          placeholder="Search item, code or channel"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search pricing"
        />
        {/* The download carries whatever the filter is showing, so what is
            exported is what is on screen. */}
        <button className="btn-secondary" type="button" onClick={() => void download('xlsx')}>
          Excel
        </button>
        <button className="btn-secondary" type="button" onClick={() => void download('pdf')}>
          PDF
        </button>
      </div>

      <p className="helper-text" style={{ margin: '0 0 12px' }}>
        Base price defaults to the purchaser’s most recent rate for the item, per {' '}
        <strong>base unit</strong>, and pack size to the channel link — both can be overridden
        here, along with the unit they are worked out in. Grading and vendor margin are added as
        percentages — grading is a <strong>markup</strong>, not a yield loss. Nothing on this
        screen feeds buying, rate bands or invoicing.
      </p>


      {error && <div className="alert-error">{error}</div>}
      {query.error instanceof Error && <div className="alert-error">{query.error.message}</div>}
      {query.isPending && <p className="muted">Loading…</p>}

      {query.data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Item code</th>
                <th>Channel code</th>
                <th>Item name</th>
                <th>Channel</th>
                <th className="num">Base price</th>
                <th className="num">UOM (pack)</th>
                <th className="num">Grading</th>
                <th className="num">Vendor margin</th>
                <th className="num">Packaging ₹</th>
                <th className="num">Labour ₹</th>
                <th className="num">Transit ₹</th>
                <th className="num">Final LP</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const dirty = draft[r.linkId] !== undefined
                const missing = r.basePrice === null || r.packQty === null
                return (
                  <tr key={r.linkId}>
                    <td className="muted">{r.productCode}</td>
                    <td className="muted">{r.channelCode}</td>
                    <td>
                      {r.nameEn}
                      {r.isRecipe && (
                        <span
                          className="chip"
                          style={{ marginLeft: 6 }}
                          title="Cut & Process basket — base price is the summed cost of its components"
                        >
                          basket
                        </span>
                      )}
                    </td>
                    <td className="muted">{r.channel}</td>
                    {/* Base price seeds from the purchaser's latest rate but is
                        editable: an item can be priced before it has ever been
                        bought, and a rate can be overridden for a quote. Blank
                        falls back to the latest purchase rate. The unit is a
                        dropdown so the price can be worked out against whichever
                        unit the marketplace conversation uses. */}
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      <input
                        className="input"
                        type="number"
                        min="0"
                        step="0.01"
                        style={{ width: 82, textAlign: 'right' }}
                        value={valueOf(r, 'basePrice')}
                        placeholder={r.basePrice === null ? 'not bought' : undefined}
                        title={
                          r.basePrice === null
                            ? 'This item has never been purchased — enter a price to work one out'
                            : "The purchaser's latest rate; edit to override"
                        }
                        onChange={(e) => edit(r, 'basePrice', e.target.value)}
                        aria-label={`Base price for ${r.nameEn} on ${r.channel}`}
                      />
                      <span className="muted">/</span>
                      <select
                        className="input"
                        style={{ width: 68, marginLeft: 2 }}
                        value={valueOf(r, 'baseUom')}
                        onChange={(e) => edit(r, 'baseUom', e.target.value)}
                        aria-label={`Base unit for ${r.nameEn} on ${r.channel}`}
                      >
                        {UOM_OPTIONS.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      {/* Seeded from the channel link but editable: pricing may
                          be done against a pack the marketplace does not order
                          in, and the link's figure is only a starting point. */}
                      <input
                        className="input"
                        type="number"
                        min="0"
                        step="0.001"
                        style={{ width: 82, textAlign: 'right' }}
                        value={valueOf(r, 'packQty')}
                        onChange={(e) => edit(r, 'packQty', e.target.value)}
                        aria-label={`Pack size for ${r.nameEn} on ${r.channel}`}
                      />
                      <span className="muted"> {valueOf(r, 'baseUom')}</span>
                    </td>

                    {/* Grading and margin each carry a ₹/% toggle. A toggle
                        rather than parsing a typed "%": a number field stays a
                        number field, and nobody has to wonder whether they
                        remembered the sign. */}
                    {(
                      [
                        ['gradingPct', 'gradingMode', 'Grading'],
                        ['vendorMargin', 'vendorMarginMode', 'Vendor margin'],
                      ] as const
                    ).map(([valueKey, modeKey, label]) => (
                      <td className="num" key={valueKey} style={{ whiteSpace: 'nowrap' }}>
                        <input
                          className="input"
                          type="number"
                          min="0"
                          step="0.01"
                          style={{ width: 70, textAlign: 'right' }}
                          value={valueOf(r, valueKey)}
                          onChange={(e) => edit(r, valueKey, e.target.value)}
                          aria-label={`${label} for ${r.nameEn} on ${r.channel}`}
                        />
                        <select
                          className="input"
                          style={{ width: 52, marginLeft: 4 }}
                          value={valueOf(r, modeKey)}
                          onChange={(e) => edit(r, modeKey, e.target.value)}
                          aria-label={`${label} unit for ${r.nameEn} on ${r.channel}`}
                        >
                          <option value="pct">%</option>
                          <option value="inr">₹</option>
                        </select>
                      </td>
                    ))}

                    {FLAT_KEYS.map((k) => (
                      <td className="num" key={k}>
                        <input
                          className="input"
                          type="number"
                          min="0"
                          step="0.01"
                          style={{ width: 78, textAlign: 'right' }}
                          value={valueOf(r, k)}
                          onChange={(e) => edit(r, k, e.target.value)}
                          aria-label={`${k} for ${r.nameEn} on ${r.channel}`}
                        />
                      </td>
                    ))}

                    <td className="num" style={{ fontWeight: 650 }}>
                      {dirty ? (
                        <span className="muted" title="Save to recalculate">—</span>
                      ) : r.finalLp === null ? (
                        <span
                          className="muted"
                          title={
                            missing
                              ? 'Needs a purchase rate and a pack size before it can be worked out'
                              : 'Cannot be worked out'
                          }
                        >
                          —
                        </span>
                      ) : (
                        <span
                          title={r.steps.map((s) => `${s.label}: ${s.value}`).join('  →  ')}
                        >
                          {formatINR(r.finalLp)}
                        </span>
                      )}
                    </td>
                    <td className="num">
                      {dirty ? (
                        <button
                          className="btn-primary"
                          type="button"
                          disabled={save.isPending}
                          onClick={() =>
                            save.mutate({ linkId: r.linkId, body: draft[r.linkId] })
                          }
                        >
                          {save.isPending ? 'Saving…' : 'Save'}
                        </button>
                      ) : savedId === r.linkId ? (
                        <span className="pill pill-green">Saved</span>
                      ) : (
                        // Clears the COSTS, not the item or the marketplace
                        // listing — removing a SKU mapping from a pricing
                        // screen would be a surprising way to lose it.
                        <button
                          className="btn-secondary"
                          type="button"
                          style={{ padding: '3px 10px', fontSize: 12 }}
                          disabled={clear.isPending}
                          title="Clear this row's costs — the item and its listing stay"
                          onClick={() => clear.mutate(r.linkId)}
                        >
                          Clear
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={12} className="muted" style={{ textAlign: 'center', padding: 18 }}>
                    {search ? 'No SKU matches that search.' : 'No marketplace SKUs yet.'}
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
