import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { TenantConfig } from '../../../lib/apiTypes'
import { SettingsNav } from '../components/SettingsNav'

const EMPTY: TenantConfig = {}

export default function ConfigPage() {
  const queryClient = useQueryClient()
  const [form, setForm] = useState<TenantConfig>(EMPTY)
  const [saved, setSaved] = useState(false)

  const configQuery = useQuery({
    queryKey: ['tenant-config'],
    queryFn: () => api<{ config: TenantConfig }>('/api/v1/tenant/config'),
  })

  useEffect(() => {
    if (configQuery.data?.config) setForm(configQuery.data.config)
  }, [configQuery.data])

  const save = useMutation({
    mutationFn: (body: TenantConfig) =>
      api<{ config: TenantConfig }>('/api/v1/tenant/config', { method: 'PUT', body }),
    onSuccess: (res) => {
      setForm(res.config)
      setSaved(true)
      void queryClient.invalidateQueries({ queryKey: ['tenant-config'] })
    },
  })

  function set<K extends keyof TenantConfig>(key: K, value: TenantConfig[K]) {
    setSaved(false)
    save.reset()
    setForm((f) => ({ ...f, [key]: value }))
  }

  function num(v: string): number | undefined {
    if (v.trim() === '') return undefined
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    save.mutate(form)
  }

  return (
    <>
      <SettingsNav />

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Configuration</h2>
      </div>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        Operational defaults that drive purchase gross-up, wastage learning, returns, and invoice numbering.
      </p>

      {configQuery.error instanceof Error && (
        <div className="alert-error">{configQuery.error.message}</div>
      )}

      {configQuery.isPending ? (
        <p className="muted">Loading…</p>
      ) : (
        <form className="panel" onSubmit={onSubmit}>
          {save.error instanceof Error && <div className="alert-error">{save.error.message}</div>}
          {saved && (
            <p style={{ margin: '0 0 12px' }}>
              <span className="pill pill-green">Saved</span>{' '}
              <span className="muted">Configuration updated.</span>
            </p>
          )}

          <div className="form-grid">
            <label className="field">
              Purchase formula
              <select
                className="input"
                value={form.purchase_formula ?? 'additive'}
                onChange={(e) => set('purchase_formula', e.target.value as 'additive' | 'yield')}
              >
                <option value="additive">Additive (default)</option>
                <option value="yield">Yield-based</option>
              </select>
              <span className="helper-text">
                How gross purchase quantity is grossed up from buffer and wastage.
              </span>
            </label>

            <label className="field">
              Default buffer %
              <input
                className="input"
                type="number"
                min={0}
                step="0.1"
                value={form.default_buffer_pct ?? ''}
                onChange={(e) => set('default_buffer_pct', e.target.value)}
                placeholder="0"
              />
              <span className="helper-text">Fallback buffer when an item has none set.</span>
            </label>

            <label className="field">
              Wastage learning window (days)
              <input
                className="input"
                type="number"
                min={7}
                max={90}
                value={form.wastage_window_days ?? ''}
                onChange={(e) => set('wastage_window_days', num(e.target.value))}
                placeholder="30"
              />
              <span className="helper-text">Grading history used to learn wastage (7–90).</span>
            </label>

            <label className="field">
              Returns (RTV) window (days)
              <input
                className="input"
                type="number"
                min={1}
                value={form.rtv_window_days ?? ''}
                onChange={(e) => set('rtv_window_days', num(e.target.value))}
                placeholder="7"
              />
              <span className="helper-text">How long returns may be logged against a dispatch.</span>
            </label>

            <label className="field">
              Invoice series
              <input
                className="input"
                value={form.invoice_series ?? ''}
                onChange={(e) => set('invoice_series', e.target.value)}
                placeholder="e.g. NF"
              />
              <span className="helper-text">Prefix/series applied to invoice numbers.</span>
            </label>

            <label className="field">
              Day-close time
              <input
                className="input"
                type="time"
                value={form.day_close_time ?? ''}
                onChange={(e) => set('day_close_time', e.target.value)}
                placeholder="22:00"
              />
              <span className="helper-text">Proposed daily cut-off (IST).</span>
            </label>
          </div>

          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save configuration'}
            </button>
          </div>
        </form>
      )}
    </>
  )
}
