import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { TenantBranding } from '../../../lib/apiTypes'
import { SettingsNav } from '../components/SettingsNav'

const DEFAULT_COLOR = '#0F6E56'

const EMPTY: TenantBranding = { business_name: '' }

/** A labelled text/textarea field bound to the branding form. */
function Field(props: {
  label: string
  value: string | undefined
  onChange: (v: string) => void
  wide?: boolean
  placeholder?: string
  helper?: string
  textarea?: boolean
}) {
  const { label, value, onChange, wide, placeholder, helper, textarea } = props
  return (
    <label className={'field' + (wide ? ' field-wide' : '')}>
      {label}
      {textarea ? (
        <textarea
          className="input"
          rows={2}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
        />
      ) : (
        <input
          className="input"
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
        />
      )}
      {helper && <span className="helper-text">{helper}</span>}
    </label>
  )
}

export default function BrandingPage() {
  const queryClient = useQueryClient()
  const [form, setForm] = useState<TenantBranding>(EMPTY)
  const [saved, setSaved] = useState(false)

  const brandingQuery = useQuery({
    queryKey: ['tenant-branding'],
    queryFn: () => api<{ branding: TenantBranding }>('/api/v1/tenant/branding'),
  })

  // Seed the form once the current branding arrives.
  useEffect(() => {
    if (brandingQuery.data?.branding) setForm(brandingQuery.data.branding)
  }, [brandingQuery.data])

  const save = useMutation({
    mutationFn: (body: TenantBranding) =>
      api<{ branding: TenantBranding }>('/api/v1/tenant/branding', { method: 'PUT', body }),
    onSuccess: (res) => {
      setForm(res.branding)
      setSaved(true)
      void queryClient.invalidateQueries({ queryKey: ['tenant-branding'] })
    },
  })

  function set<K extends keyof TenantBranding>(key: K, value: TenantBranding[K]) {
    setSaved(false)
    save.reset()
    setForm((f) => ({ ...f, [key]: value }))
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    save.mutate(form)
  }

  const color = form.primary_color || DEFAULT_COLOR

  return (
    <>
      <SettingsNav />

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Branding &amp; identity</h2>
      </div>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        These details appear on the admin shell, printed labels, and the GST invoice.
      </p>

      {brandingQuery.error instanceof Error && (
        <div className="alert-error">{brandingQuery.error.message}</div>
      )}

      {brandingQuery.isPending ? (
        <p className="muted">Loading…</p>
      ) : (
        <form className="panel" onSubmit={onSubmit}>
          {save.error instanceof Error && <div className="alert-error">{save.error.message}</div>}
          {saved && (
            <p style={{ margin: '0 0 12px' }}>
              <span className="pill pill-green">Saved</span>{' '}
              <span className="muted">Branding updated.</span>
            </p>
          )}

          <p className="panel-title">Business</p>
          <div className="form-grid">
            <Field label="Business name" value={form.business_name}
              onChange={(v) => set('business_name', v)} placeholder="Nilgiri Fresh" />
            <Field label="Legal name" value={form.legal_name}
              onChange={(v) => set('legal_name', v)} placeholder="Nilgiri Fresh Pvt Ltd" />
            <Field label="GSTIN" value={form.gstin}
              onChange={(v) => set('gstin', v)} placeholder="23ABCDE1234F1Z5" />
            <Field label="PAN" value={form.pan}
              onChange={(v) => set('pan', v)} placeholder="ABCDE1234F" />
            <label className="field">
              Brand colour
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="color"
                  aria-label="Brand colour"
                  value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : DEFAULT_COLOR}
                  onChange={(e) => set('primary_color', e.target.value)}
                  style={{ width: 40, height: 34, padding: 0, border: 'none', background: 'none' }}
                />
                <input
                  className="input"
                  value={form.primary_color ?? ''}
                  onChange={(e) => set('primary_color', e.target.value)}
                  placeholder={DEFAULT_COLOR}
                  style={{ width: 120 }}
                />
              </div>
              <span className="helper-text">Defaults to {DEFAULT_COLOR}.</span>
            </label>
            <Field label="Logo URL" value={form.logo_asset_id}
              onChange={(v) => set('logo_asset_id', v)}
              placeholder="https://…/logo.png" helper="A hosted image URL." />
          </div>

          <p className="panel-title" style={{ marginTop: 18 }}>Address &amp; contact</p>
          <div className="form-grid">
            <Field label="Address line 1" value={form.address_line1}
              onChange={(v) => set('address_line1', v)} wide placeholder="12, Mandi Complex" />
            <Field label="Address line 2" value={form.address_line2}
              onChange={(v) => set('address_line2', v)} wide />
            <Field label="City" value={form.city} onChange={(v) => set('city', v)} placeholder="Jabalpur" />
            <Field label="State" value={form.state} onChange={(v) => set('state', v)} placeholder="Madhya Pradesh" />
            <Field label="GST state code" value={form.state_code}
              onChange={(v) => set('state_code', v)} placeholder="23"
              helper="Two-digit code for place of supply." />
            <Field label="Pincode" value={form.pincode} onChange={(v) => set('pincode', v)} placeholder="482004" />
            <Field label="Phone" value={form.phone} onChange={(v) => set('phone', v)} />
            <Field label="Email" value={form.email} onChange={(v) => set('email', v)} />
          </div>

          <p className="panel-title" style={{ marginTop: 18 }}>Invoice</p>
          <div className="form-grid">
            <Field label="Invoice header" value={form.invoice_header}
              onChange={(v) => set('invoice_header', v)} placeholder="TAX INVOICE" />
            <Field label="Label footer" value={form.label_footer}
              onChange={(v) => set('label_footer', v)}
              helper="Printed at the bottom of pack labels." />
            <Field label="Invoice footer" value={form.invoice_footer}
              onChange={(v) => set('invoice_footer', v)} wide textarea />
            <Field label="Terms &amp; conditions" value={form.invoice_terms}
              onChange={(v) => set('invoice_terms', v)} wide textarea />
          </div>

          <p className="panel-title" style={{ marginTop: 18 }}>Bank (for invoice remittance)</p>
          <div className="form-grid">
            <Field label="Bank name" value={form.bank_name} onChange={(v) => set('bank_name', v)} />
            <Field label="Account number" value={form.bank_account_no}
              onChange={(v) => set('bank_account_no', v)} />
            <Field label="IFSC" value={form.bank_ifsc} onChange={(v) => set('bank_ifsc', v)} />
            <Field label="Branch" value={form.bank_branch} onChange={(v) => set('bank_branch', v)} />
          </div>

          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save branding'}
            </button>
          </div>
        </form>
      )}
    </>
  )
}
