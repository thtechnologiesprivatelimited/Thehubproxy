import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { api } from '../../../lib/api'
import { VendorItems } from '../components/VendorItems'
import { BulkImportPanel } from '../../../components/BulkImportPanel'
import type { Vendor } from '../../../lib/apiTypes'
import { formatINR } from '../../../lib/format'
import { KhataNav } from '../components/KhataNav'

const EMPTY_FORM = {
  name: '',
  type: 'mandi',
  phone: '',
  address: '',
  gstin: '',
  openingBalance: '',
}

export default function VendorsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // Which vendor's item assignment is open, if any.
  const [assigning, setAssigning] = useState<{ id: string; name: string } | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)

  const vendorsQuery = useQuery({
    queryKey: ['vendors'],
    queryFn: () => api<{ vendors: Vendor[] }>('/api/v1/vendors'),
  })
  const vendors = vendorsQuery.data?.vendors ?? []

  const createVendor = useMutation({
    mutationFn: (body: typeof EMPTY_FORM) => api<{ id: string }>('/api/v1/vendors', { body }),
    onSuccess: () => {
      setForm(EMPTY_FORM)
      setShowForm(false)
      void queryClient.invalidateQueries({ queryKey: ['vendors'] })
      void queryClient.invalidateQueries({ queryKey: ['khata'] })
    },
  })

  // Deactivate/reactivate is the FR-VND-10 soft state: a vendor with khata
  // history can't be deleted, only hidden from pickers. The row stays visible
  // here (with a status pill) so it can be reactivated later.
  const toggleStatus = useMutation({
    mutationFn: (v: Vendor) =>
      api<{ ok: boolean }>(`/api/v1/vendors/${v.id}`, {
        method: 'PATCH',
        body: { status: v.status === 'active' ? 'inactive' : 'active' },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['vendors'] })
    },
  })

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    createVendor.mutate(form)
  }

  // Deactivating hides the vendor from every picker, so guard it behind a
  // confirm the way channel/store deletes are (FR-CHN-06). Reactivating just
  // brings it back, so it needs no prompt.
  function onToggleStatus(v: Vendor) {
    if (
      v.status === 'active' &&
      !window.confirm(
        `Deactivate vendor "${v.name}"? It will be hidden from vendor pickers. You can reactivate it here anytime.`,
      )
    ) {
      return
    }
    toggleStatus.mutate(v)
  }

  return (
    <>
      <KhataNav />

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Vendors</h2>
        <span className="toolbar-spacer" />
        <button className="btn-secondary" type="button" onClick={() => setShowImport((v) => !v)}>
          {showImport ? 'Close import' : 'Bulk import'}
        </button>
        <button className="btn-primary" type="button" onClick={() => setShowForm((v) => !v)}>
          {showForm ? 'Close' : 'New vendor'}
        </button>
      </div>

      {showImport && (
        <BulkImportPanel
          endpoint="/api/v1/vendors/bulk-import"
          columns={['name', 'type', 'phone', 'gstin', 'opening balance', 'address']}
          templateName="vendors-template.csv"
          onImported={() => {
            void queryClient.invalidateQueries({ queryKey: ['vendors'] })
            void queryClient.invalidateQueries({ queryKey: ['khata'] })
          }}
        />
      )}

      {showForm && (
        <form className="panel" onSubmit={onCreate}>
          <p className="panel-title">New vendor</p>
          {createVendor.error instanceof Error && (
            <div className="alert-error">{createVendor.error.message}</div>
          )}
          <div className="form-grid">
            <label className="field">
              Name
              <input
                className="input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Ramesh & Sons"
                required
              />
            </label>
            <label className="field">
              Type
              <select
                className="input"
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value })}
              >
                <option value="mandi">Mandi</option>
                <option value="farm">Farm</option>
              </select>
            </label>
            <label className="field">
              Phone
              <input
                className="input"
                type="tel"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="98765 43210"
              />
            </label>
            <label className="field">
              GSTIN
              <input
                className="input"
                value={form.gstin}
                onChange={(e) => setForm({ ...form, gstin: e.target.value })}
                placeholder="29ABCFR1234K1Z5"
              />
            </label>
            <label className="field">
              Opening balance ₹
              <input
                className="input"
                type="number"
                step="0.01"
                value={form.openingBalance}
                onChange={(e) => setForm({ ...form, openingBalance: e.target.value })}
                placeholder="0"
              />
              <span className="helper-text">Amount already payable to this vendor, if any.</span>
            </label>
            <label className="field field-wide">
              Address
              <input
                className="input"
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                placeholder="Shop 14, Binny Mills Mandi"
              />
            </label>
          </div>
          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={createVendor.isPending}>
              {createVendor.isPending ? 'Creating…' : 'Create vendor'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {vendorsQuery.error instanceof Error && (
        <div className="alert-error">{vendorsQuery.error.message}</div>
      )}
      {toggleStatus.error instanceof Error && (
        <div className="alert-error">{toggleStatus.error.message}</div>
      )}
      {assigning && (
        <VendorItems
          vendorId={assigning.id}
          vendorName={assigning.name}
          onClose={() => setAssigning(null)}
        />
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Vendor · items supplied</th>
              <th>Type</th>
              <th>Phone</th>
              <th>GSTIN</th>
              <th className="num">Balance</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {vendorsQuery.isPending && (
              <tr>
                <td colSpan={7} className="muted">Loading…</td>
              </tr>
            )}
            {!vendorsQuery.isPending && vendors.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">No vendors yet.</td>
              </tr>
            )}
            {vendors.map((v) => {
              const balance = Number(v.balance)
              return (
                <tr
                  key={v.id}
                  className="row-link"
                  onClick={() => navigate(`/khata/vendors/${v.id}`)}
                >
                  <td>
                    {v.name}{' '}
                    {/* The way in to bulk assignment. On the row rather than
                        buried in the vendor page, because setting a trader up
                        is something you do while looking at the list of them. */}
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: '2px 8px', fontSize: 12, marginLeft: 6 }}
                      onClick={(e) => {
                        e.stopPropagation()
                        setAssigning(assigning?.id === v.id ? null : { id: v.id, name: v.name })
                      }}
                    >
                      {v.itemCount ?? 0} item{(v.itemCount ?? 0) === 1 ? '' : 's'}
                    </button>
                  </td>
                  <td>
                    <span className={`pill ${v.type === 'farm' ? 'pill-green' : 'pill-brand'}`}>
                      {v.type === 'farm' ? 'Farm' : 'Mandi'}
                    </span>
                  </td>
                  <td className="muted">{v.phone}</td>
                  <td className="muted">{v.gstin || '—'}</td>
                  <td className="num">
                    {balance < 0 ? (
                      <>
                        <span className="delta-neg">{formatINR(-balance)}</span>{' '}
                        <span className="pill pill-green">Advance</span>
                      </>
                    ) : (
                      formatINR(balance)
                    )}
                  </td>
                  <td>
                    <span className={`pill ${v.status === 'active' ? 'pill-green' : 'pill-amber'}`}>
                      {v.status === 'active' ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="num" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="btn-secondary"
                      type="button"
                      disabled={toggleStatus.isPending}
                      onClick={() => onToggleStatus(v)}
                    >
                      {v.status === 'active' ? 'Deactivate' : 'Reactivate'}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
