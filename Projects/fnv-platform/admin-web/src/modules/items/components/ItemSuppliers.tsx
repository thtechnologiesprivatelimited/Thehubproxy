import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { Vendor } from '../../../lib/apiTypes'

/**
 * Which vendors supply this item (developer request #4).
 *
 * At the mandi the buyer picks from a vendor list that grows with every vendor
 * ever added, and a mis-selection is one keystroke away. The association
 * already existed as purchase history nobody queried at entry time; this makes
 * it explicit so it can also be curated — a new vendor associated before their
 * first sale, one who stopped carrying an item removed without rewriting
 * history.
 *
 * The list starts seeded from every past purchase, so it is useful on day one
 * rather than empty until somebody fills it in.
 *
 * An item with NO suppliers listed is not a locked-out item: the buy screen
 * falls back to the whole vendor book. That is stated on screen, because a
 * filter whose "off" state looks identical to its "on" state is a filter
 * nobody can reason about.
 */
export function ItemSuppliers({ itemId }: { itemId: string }) {
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState('')

  // Every vendor, for the picker.
  const allVendors = useQuery({
    queryKey: ['vendors'],
    queryFn: () => api<{ vendors: Vendor[] }>('/api/v1/vendors'),
  })
  // The associations themselves, NOT the filtered vendor list. Those are
  // different questions: an item with none falls back to the whole book, so a
  // filtered list and an unfiltered one can be byte-identical. Inferring the
  // state by comparing list lengths told a business with no vendors yet that
  // this item may be bought from nobody — so the server says which it is.
  const suppliers = useQuery({
    queryKey: ['item-vendors', itemId],
    queryFn: () =>
      api<{ vendors: { vendorId: string; name: string; status: string }[]; allVendorsOffered: boolean }>(
        `/api/v1/items/${itemId}/vendors`,
      ),
  })

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['item-vendors', itemId] })
  }
  const link = useMutation({
    mutationFn: (vendorId: string) =>
      api<{ ok: boolean }>(`/api/v1/items/${itemId}/vendors`, { body: { vendorId } }),
    onSuccess: () => {
      setAdding('')
      invalidate()
    },
  })
  const unlink = useMutation({
    mutationFn: (vendorId: string) =>
      api<{ ok: boolean }>(`/api/v1/items/${itemId}/vendors/${vendorId}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  })

  const listed = suppliers.data?.vendors ?? []
  const everyone = allVendors.data?.vendors ?? []
  const unfiltered = suppliers.data?.allVendorsOffered ?? true

  return (
    <>
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>
          Suppliers
        </h2>
      </div>
      <div className="panel">
        <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>
          {unfiltered
            ? `No suppliers recorded for this item yet, so the buy screen offers all ${everyone.length} vendor${everyone.length === 1 ? '' : 's'}. Add one or more here to narrow it.`
            : 'The buy screen offers only these vendors when this item is being bought.'}
        </p>

        {(link.error instanceof Error || unlink.error instanceof Error) && (
          <div className="alert-error">
            {(link.error instanceof Error ? link.error : (unlink.error as Error)).message}
          </div>
        )}

        {!unfiltered && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {listed.map((v) => (
              <span key={v.vendorId} className="chip" style={{ display: 'inline-flex', gap: 6 }}>
                {v.name}
                <button
                  type="button"
                  aria-label={`Remove ${v.name}`}
                  disabled={unlink.isPending}
                  onClick={() => unlink.mutate(v.vendorId)}
                  style={{
                    border: 0,
                    background: 'none',
                    cursor: 'pointer',
                    padding: 0,
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              </span>
            ))}
            {listed.length === 0 && <span className="muted">None yet.</span>}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            className="input"
            style={{ maxWidth: 260 }}
            value={adding}
            disabled={link.isPending}
            aria-label="Add a supplier for this item"
            onChange={(e) => setAdding(e.target.value)}
          >
            <option value="">Add a supplier…</option>
            {everyone
              .filter((v) => !listed.some((s) => s.vendorId === v.id))
              .map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
          </select>
          <button
            className="btn-secondary"
            type="button"
            disabled={adding === '' || link.isPending}
            onClick={() => link.mutate(adding)}
          >
            {link.isPending ? 'Adding…' : 'Add'}
          </button>
        </div>
      </div>
    </>
  )
}
