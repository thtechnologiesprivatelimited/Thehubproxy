/**
 * Server-side XLSX export (FR-ANL-06). The reports render from a filtered API
 * query; this re-issues that exact query with `export=xlsx`, so the workbook
 * always matches what is on screen. The bytes need the Bearer token, so a bare
 * href cannot fetch them — download as a blob and save it under the filename
 * the server sends.
 */
import { API_BASE, getAccessToken } from './api'

/**
 * @param path  API path with the report's current filters already applied
 *              (e.g. `/api/v1/analytics/wastage?from=…&to=…&items=…`).
 * @param fallbackName used only when the server omits Content-Disposition.
 */
export async function downloadXlsx(path: string, fallbackName: string): Promise<void> {
  const url = new URL(`${API_BASE}${path}`, window.location.origin)
  url.searchParams.set('export', 'xlsx')

  const token = getAccessToken()
  const res = await fetch(url.toString(), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw new Error(`Export failed (HTTP ${res.status})`)

  const cd = res.headers.get('Content-Disposition') ?? ''
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd)
  const filename = match ? decodeURIComponent(match[1]) : fallbackName

  const objectUrl = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = filename
  a.click()
  URL.revokeObjectURL(objectUrl)
}
