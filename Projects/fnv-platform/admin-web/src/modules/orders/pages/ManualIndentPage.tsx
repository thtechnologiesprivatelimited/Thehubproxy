import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { Channel, Item } from '../../../lib/apiTypes'
import { OrdersNav } from '../components/OrdersNav'

/** Indents are for next-day fulfilment, so default the date to tomorrow. */
function tomorrowISO(): string {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return d.toISOString().slice(0, 10)
}

interface DraftLine {
  itemId: string
  storeCode: string
  qty: string
  uom: string
  rate: string
}

const EMPTY_LINE: DraftLine = { itemId: '', storeCode: '', qty: '', uom: '', rate: '' }

export default function ManualIndentPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [channelId, setChannelId] = useState('')
  const [fulfilmentDate, setFulfilmentDate] = useState(tomorrowISO())
  const [lines, setLines] = useState<DraftLine[]>([{ ...EMPTY_LINE }])

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const itemsQuery = useQuery({
    queryKey: ['items'],
    queryFn: () => api<{ items: Item[] }>('/api/v1/items'),
  })
  const channels = channelsQuery.data?.channels ?? []
  const items = itemsQuery.data?.items ?? []
  const itemById = (id: string) => items.find((it) => it.id === id)

  const validLines = lines.filter((l) => l.itemId && l.storeCode.trim() && Number(l.qty) > 0)
  const canSubmit = channelId !== '' && fulfilmentDate !== '' && validLines.length > 0

  const create = useMutation({
    mutationFn: () => {
      const body = {
        channelId,
        fulfilmentDate,
        lines: validLines.map((l) => ({
          storeCode: l.storeCode.trim(),
          itemId: l.itemId,
          qty: l.qty,
          uom: l.uom.trim() || itemById(l.itemId)?.baseUom || 'kg',
          ...(l.rate.trim() ? { rate: l.rate.trim() } : {}),
        })),
      }
      return api<{ id: string }>('/api/v1/indents/manual', { body })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['indents'] })
      void queryClient.invalidateQueries({ queryKey: ['requirements'] })
      navigate('/orders')
    },
  })

  function setLine(i: number, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)))
  }
  function addLine() {
    setLines((prev) => [...prev, { ...EMPTY_LINE }])
  }
  function removeLine(i: number) {
    setLines((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev))
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (canSubmit) create.mutate()
  }

  return (
    <>
      <OrdersNav />
      <Link className="back-link" to="/orders">
        ← Orders
      </Link>
      <div className="title-row">
        <h2 className="page-title">Create manual indent</h2>
      </div>
      <p className="helper-text">
        Enter a channel order by hand — it joins the day&rsquo;s requirement and purchase planning
        exactly like an imported file. Unknown store codes are created automatically.
      </p>

      <form className="panel" onSubmit={onSubmit}>
        {create.error instanceof Error && <div className="alert-error">{create.error.message}</div>}
        <div className="form-grid">
          <label className="field">
            Channel
            <select
              className="input"
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              required
            >
              <option value="">Select a channel…</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.code})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Fulfilment date
            <input
              className="input"
              type="date"
              value={fulfilmentDate}
              onChange={(e) => setFulfilmentDate(e.target.value)}
              required
            />
          </label>
        </div>

        <p className="panel-title" style={{ marginTop: 12 }}>
          Lines
        </p>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Store code</th>
                <th className="num">Qty</th>
                <th>UOM</th>
                <th className="num">Rate ₹ (optional)</th>
                <th aria-label="Remove" style={{ width: 44 }} />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>
                    <select
                      className="input"
                      value={l.itemId}
                      onChange={(e) => {
                        const it = itemById(e.target.value)
                        setLine(i, { itemId: e.target.value, uom: l.uom || it?.baseUom || '' })
                      }}
                    >
                      <option value="">Select item…</option>
                      {items.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.nameEn}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      className="input"
                      value={l.storeCode}
                      onChange={(e) => setLine(i, { storeCode: e.target.value })}
                      placeholder="Jab_103_6_Sarvodya Nagar"
                    />
                  </td>
                  <td>
                    <input
                      className="input"
                      type="number"
                      min="0"
                      step="0.001"
                      value={l.qty}
                      onChange={(e) => setLine(i, { qty: e.target.value })}
                      style={{ width: 90 }}
                    />
                  </td>
                  <td>
                    <input
                      className="input"
                      value={l.uom}
                      onChange={(e) => setLine(i, { uom: e.target.value })}
                      placeholder={itemById(l.itemId)?.baseUom ?? 'kg'}
                      style={{ width: 90 }}
                    />
                  </td>
                  <td>
                    <input
                      className="input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={l.rate}
                      onChange={(e) => setLine(i, { rate: e.target.value })}
                      style={{ width: 100 }}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      onClick={() => removeLine(i)}
                      disabled={lines.length === 1}
                      aria-label="Remove line"
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="form-actions">
          <button type="button" className="btn-secondary" onClick={addLine}>
            + Add line
          </button>
          <span className="toolbar-spacer" />
          <button className="btn-primary" type="submit" disabled={!canSubmit || create.isPending}>
            {create.isPending
              ? 'Creating…'
              : `Create indent (${validLines.length} line${validLines.length === 1 ? '' : 's'})`}
          </button>
        </div>
      </form>
    </>
  )
}
