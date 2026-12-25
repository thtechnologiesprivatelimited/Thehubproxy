import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { Channel, ChannelStore, CrmEntityType, Vendor } from '../../../lib/apiTypes'

/**
 * CRM records point at a channel, store or vendor. This hook loads all
 * three directories once so pickers and labels work everywhere on the
 * CRM pages (stores are fetched per channel — the platform has no
 * global stores endpoint).
 */
export interface CrmEntities {
  channels: Channel[]
  vendors: Vendor[]
  stores: ChannelStore[]
  labelFor: (type: CrmEntityType, id: string) => string
}

export function useCrmEntities(): CrmEntities {
  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const channels = channelsQuery.data?.channels ?? []

  const vendorsQuery = useQuery({
    queryKey: ['vendors'],
    queryFn: () => api<{ vendors: Vendor[] }>('/api/v1/vendors'),
  })
  const vendors = vendorsQuery.data?.vendors ?? []

  const storesQuery = useQuery({
    queryKey: ['crm-stores', channels.map((c) => c.id).join(',')],
    enabled: channels.length > 0,
    queryFn: async () => {
      const results = await Promise.all(
        channels.map((c) => api<{ stores: ChannelStore[] }>(`/api/v1/channels/${c.id}/stores`)),
      )
      return results.flatMap((r) => r.stores)
    },
  })
  const stores = storesQuery.data ?? []

  function labelFor(type: CrmEntityType, id: string): string {
    if (type === 'channel') return channels.find((c) => c.id === id)?.name ?? id
    if (type === 'vendor') return vendors.find((v) => v.id === id)?.name ?? id
    const store = stores.find((s) => s.id === id)
    return store ? `${store.storeCode} — ${store.name}` : id
  }

  return { channels, vendors, stores, labelFor }
}

/**
 * Entity select matching the chosen type. For stores it becomes a
 * channel + store pair. Remount with `key={type}` so internal channel
 * state resets when the type changes.
 */
export function EntityPicker({
  type,
  value,
  onChange,
  entities,
  emptyLabel,
}: {
  type: CrmEntityType
  value: string
  onChange: (id: string) => void
  entities: CrmEntities
  /** Label of the empty option, e.g. "Select…" or "All stores". */
  emptyLabel?: string
}) {
  const [channelId, setChannelId] = useState('')

  if (type === 'channel' || type === 'vendor') {
    // A deactivated vendor (FR-VND-10) is kept for labelling existing records
    // but must not be a choice for a NEW association — hide inactive vendors
    // from the picker options while leaving the current value selectable.
    const options =
      type === 'channel'
        ? entities.channels.map((c) => ({ id: c.id, label: `${c.name} (${c.code})` }))
        : entities.vendors
            .filter((v) => v.status === 'active' || v.id === value)
            .map((v) => ({ id: v.id, label: v.name }))
    return (
      <label className="field">
        {type === 'channel' ? 'Channel' : 'Vendor'}
        <select
          className="input"
          style={{ width: 220 }}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">{emptyLabel ?? 'Select…'}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    )
  }

  // Stores hang off a channel — pick the channel first.
  const selectedStore = entities.stores.find((s) => s.id === value)
  const effectiveChannel = selectedStore?.channelId ?? channelId
  return (
    <>
      <label className="field">
        Channel
        <select
          className="input"
          style={{ width: 180 }}
          value={effectiveChannel}
          onChange={(e) => {
            setChannelId(e.target.value)
            onChange('')
          }}
        >
          <option value="">Select…</option>
          {entities.channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Store
        <select
          className="input"
          style={{ width: 220 }}
          value={value}
          disabled={effectiveChannel === ''}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">{emptyLabel ?? 'Select…'}</option>
          {entities.stores
            .filter((s) => s.channelId === effectiveChannel)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.storeCode} — {s.name}
              </option>
            ))}
        </select>
      </label>
    </>
  )
}
