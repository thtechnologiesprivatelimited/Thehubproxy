import { useState } from 'react'
import { api } from '../lib/api'

interface BulkReport {
  created: number
  rejected: { row: number; reason: string }[]
}

/**
 * Bulk-import panel (FR-ITM-13 / FR-VND-02): download a column template, fill
 * it in and upload an XLSX. The server creates the valid rows and returns the
 * rejected ones with row numbers and reasons — no partial garbage is created.
 */
export function BulkImportPanel({
  endpoint,
  columns,
  templateName,
  onImported,
}: {
  endpoint: string
  columns: string[]
  templateName: string
  onImported?: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<BulkReport | null>(null)
  const [error, setError] = useState<string | null>(null)

  function downloadTemplate() {
    // A header-only CSV: open it in Excel, add rows, and save as .xlsx to upload.
    const blob = new Blob([columns.join(',') + '\n'], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = templateName
    a.click()
    URL.revokeObjectURL(url)
  }

  async function onUpload() {
    if (!file) return
    setBusy(true)
    setError(null)
    setReport(null)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await api<BulkReport>(endpoint, { body: fd })
      setReport(res)
      if (res.created > 0) onImported?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel">
      <p className="panel-title">Bulk import</p>
      <p className="helper-text" style={{ marginTop: 0 }}>
        Download the template, fill it in and save as .xlsx, then upload. Valid rows are created;
        rows that fail validation are listed below with the reason. Columns: {columns.join(', ')}.
      </p>
      <div className="toolbar">
        <button type="button" className="btn-secondary" onClick={downloadTemplate}>
          Download template
        </button>
        <input
          type="file"
          accept=".xlsx"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null)
            setReport(null)
            setError(null)
          }}
        />
        <button type="button" className="btn-primary" disabled={!file || busy} onClick={() => void onUpload()}>
          {busy ? 'Importing…' : 'Import'}
        </button>
      </div>
      {error && <div className="alert-error">{error}</div>}
      {report && (
        <div style={{ marginTop: 8 }}>
          <div className="alert-success" role="status">
            {report.created} created
            {report.rejected.length > 0 ? `, ${report.rejected.length} rejected` : ''}.
          </div>
          {report.rejected.length > 0 && (
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th className="num">Row</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rejected.map((r, i) => (
                    <tr key={i}>
                      <td className="num">{r.row}</td>
                      <td>{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
