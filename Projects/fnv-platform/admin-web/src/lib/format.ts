/** Indian-locale display formatting helpers. */

const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
})

/** ₹ with Indian digit grouping; tolerates decimal strings and null. */
export function formatINR(value: string | number | null | undefined): string {
  const n = typeof value === 'number' ? value : Number(value ?? 0)
  return inr.format(Number.isFinite(n) ? n : 0)
}

/** "12 Jul 2026" from an ISO timestamp. */
export function formatDate(ts: string): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ts
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** "12 Jul, 7:40 am" from an ISO timestamp. */
export function formatDateTime(ts: string): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ts
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}

const qty = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 })

/** Quantity with Indian digit grouping; tolerates decimal strings and null. */
export function formatQty(value: string | number | null | undefined): string {
  const n = typeof value === 'number' ? value : Number(value ?? 0)
  return qty.format(Number.isFinite(n) ? n : 0)
}

/** Local-timezone yyyy-mm-dd (optionally offset by days) for date inputs. */
export function isoDateLocal(offsetDays = 0): string {
  const d = new Date()
  d.setDate(d.getDate() + offsetDays)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
