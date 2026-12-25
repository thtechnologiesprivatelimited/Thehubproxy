/** Client-side CSV export — builds the file from already-loaded rows. */

function escapeCell(value: string | number): string {
  const s = String(value)
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

/** Assembles a CSV and triggers a browser download. No network, no deps. */
export function downloadCsv(
  filename: string,
  headers: string[],
  rows: (string | number)[][],
): void {
  const text = [headers, ...rows].map((row) => row.map(escapeCell).join(',')).join('\r\n')
  // BOM so Excel opens ₹ and Hindi names as UTF-8.
  const blob = new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
