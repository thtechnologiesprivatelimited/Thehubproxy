import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { AuditEntry } from '../../../lib/apiTypes'
import { formatDateTime } from '../../../lib/format'
import { UsersNav } from '../components/UsersNav'

const PRE_STYLE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 11,
  background: 'var(--bg-muted)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  padding: '6px 8px',
  margin: '4px 0 0',
  maxWidth: 420,
  overflowX: 'auto',
} as const

function BeforeAfter({ entry }: { entry: AuditEntry }) {
  if (entry.before === null && entry.after === null) {
    return <span className="muted">—</span>
  }
  return (
    <details>
      <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-muted)' }}>
        Before / after
      </summary>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <div>
          <span className="helper-text">before</span>
          <pre style={PRE_STYLE}>{JSON.stringify(entry.before, null, 2)}</pre>
        </div>
        <div>
          <span className="helper-text">after</span>
          <pre style={PRE_STYLE}>{JSON.stringify(entry.after, null, 2)}</pre>
        </div>
      </div>
    </details>
  )
}

export default function AuditLogPage() {
  const [entity, setEntity] = useState('')

  const auditQuery = useQuery({
    queryKey: ['audit-log', entity],
    queryFn: () =>
      api<{ entries: AuditEntry[] }>(
        entity ? `/api/v1/audit-log?entity=${entity}` : '/api/v1/audit-log',
      ),
  })
  const entries = auditQuery.data?.entries ?? []

  return (
    <>
      <UsersNav />

      <div className="toolbar">
        <label className="field">
          Entity
          <select
            className="input"
            style={{ width: 160 }}
            value={entity}
            onChange={(e) => setEntity(e.target.value)}
          >
            <option value="">All entities</option>
            <option value="user">Users</option>
            <option value="role">Roles</option>
          </select>
        </label>
        <span className="toolbar-spacer" />
        <span className="muted" style={{ fontSize: 12 }}>
          Every user and role change is recorded — expand a row for the exact diff.
        </span>
      </div>

      {auditQuery.error instanceof Error && (
        <div className="alert-error">{auditQuery.error.message}</div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>By</th>
              <th>Action</th>
              <th>Entity</th>
              <th>Change</th>
            </tr>
          </thead>
          <tbody>
            {auditQuery.isPending && (
              <tr>
                <td colSpan={5} className="muted">Loading…</td>
              </tr>
            )}
            {!auditQuery.isPending && entries.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">No audit entries yet.</td>
              </tr>
            )}
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                  {formatDateTime(entry.ts)}
                </td>
                <td>{entry.userName ?? '—'}</td>
                <td>
                  <span className="pill pill-brand">{entry.action}</span>
                </td>
                <td>
                  <span className="chip">{entry.entity}</span>{' '}
                  <span className="muted" style={{ fontSize: 12 }}>
                    {entry.entityId}
                  </span>
                </td>
                <td>
                  <BeforeAfter entry={entry} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
