import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../../lib/api'
import type { Role, RolePermissionLevel } from '../../../lib/apiTypes'
import { UsersNav } from '../components/UsersNav'
import {
  APP_SCREENS,
  LEVELS,
  MODULE_CODES,
  describeScreens,
  emptySelection,
  mapsCleanlyToScreens,
  permissionsForScreens,
  screensFromPermissions,
  type ScreenSelection,
} from '../appScreens'

function LevelBadge({ level }: { level: RolePermissionLevel }) {
  if (level === 'none') return <span className="muted">none</span>
  const tone =
    level === 'full' ? 'pill-green'
    : level === 'write' ? 'pill-brand'
    : level === 'write_own' ? 'pill-amber'
    : 'pill-blue'
  return <span className={`pill ${tone}`}>{level}</span>
}

/** module × level grid, read-only. */
function PermissionGrid({ permissions }: { permissions: Record<string, RolePermissionLevel> }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(128px, 1fr))',
        gap: 6,
      }}
    >
      {MODULE_CODES.map((code) => (
        <div key={code} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
          <span className="chip">{code}</span>
          <LevelBadge level={permissions[code] ?? 'none'} />
        </div>
      ))}
    </div>
  )
}

type Mode = 'screens' | 'advanced'

interface Editing {
  /** null = creating a new role. */
  role: Role | null
  name: string
  mode: Mode
  selection: ScreenSelection
  grid: Record<string, RolePermissionLevel>
}

function newEditing(): Editing {
  return { role: null, name: '', mode: 'screens', selection: emptySelection(), grid: {} }
}

function editingFor(role: Role): Editing {
  // A role whose permissions no screen combination reproduces (admin-only
  // modules, or a hand-tuned grid) opens in advanced mode — saving from the
  // screen picker would quietly drop what the picker cannot express.
  const clean = mapsCleanlyToScreens(role.permissions)
  return {
    role,
    name: role.name,
    mode: clean ? 'screens' : 'advanced',
    selection: screensFromPermissions(role.permissions),
    grid: { ...role.permissions },
  }
}

export default function RolesPage() {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Role | null>(null)

  const rolesQuery = useQuery({
    queryKey: ['roles'],
    queryFn: () => api<{ roles: Role[] }>('/api/v1/roles'),
  })
  const roles = rolesQuery.data?.roles ?? []

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['roles'] })
    void queryClient.invalidateQueries({ queryKey: ['audit-log'] })
  }

  const permissionsOf = (draft: Editing) =>
    draft.mode === 'screens'
      ? permissionsForScreens(draft.selection)
      : Object.fromEntries(Object.entries(draft.grid).filter(([, level]) => level !== 'none'))

  const saveRole = useMutation({
    mutationFn: (draft: Editing) => {
      const body = { name: draft.name, permissions: permissionsOf(draft) }
      // Update returns {ok}, create returns {id}; the caller only resets and
      // refetches, so the union of both shapes is the mutation's result type.
      return draft.role
        ? api<{ ok: true } | { id: string }>(`/api/v1/roles/${draft.role.id}`, {
            method: 'PATCH',
            body,
          })
        : api<{ ok: true } | { id: string }>('/api/v1/roles', { body })
    },
    onSuccess: () => {
      setEditing(null)
      invalidate()
    },
  })

  const deleteRole = useMutation({
    mutationFn: (role: Role) => api<{ ok: true }>(`/api/v1/roles/${role.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setConfirmDelete(null)
      invalidate()
    },
  })

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (editing) saveRole.mutate(editing)
  }

  const preview = editing ? permissionsOf(editing) : {}
  const previewScreens = editing ? describeScreens(preview) : []

  return (
    <>
      <UsersNav />

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Roles</h2>
        <span className="toolbar-spacer" />
        <button
          className="btn-primary"
          type="button"
          onClick={() => setEditing((cur) => (cur && !cur.role ? null : newEditing()))}
        >
          {editing && !editing.role ? 'Close' : 'New role'}
        </button>
      </div>

      {editing && (
        <form className="panel" onSubmit={onSubmit}>
          <p className="panel-title">{editing.role ? `Edit ${editing.role.name}` : 'New role'}</p>
          {saveRole.error instanceof Error && (
            <div className="alert-error">{saveRole.error.message}</div>
          )}

          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label className="field" style={{ maxWidth: 280, flex: '1 1 220px' }}>
              Role name
              <input
                className="input"
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="Purchaser"
                required
              />
            </label>
            <button
              className="btn-secondary"
              type="button"
              onClick={() =>
                setEditing({
                  ...editing,
                  mode: editing.mode === 'screens' ? 'advanced' : 'screens',
                  // Carry the screen choices into the grid so switching to
                  // advanced starts from what the picker built, not from blank.
                  grid:
                    editing.mode === 'screens'
                      ? permissionsForScreens(editing.selection)
                      : editing.grid,
                  selection:
                    editing.mode === 'advanced'
                      ? screensFromPermissions(editing.grid)
                      : editing.selection,
                })
              }
            >
              {editing.mode === 'screens' ? 'Advanced (modules)' : 'Back to screens'}
            </button>
          </div>

          {editing.mode === 'screens' ? (
            <>
              <p className="helper-text" style={{ marginTop: 12, marginBottom: 8 }}>
                Pick the app screens this role can open. Everything not chosen stays hidden on
                their phone.
              </p>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
                  gap: 10,
                }}
              >
                {APP_SCREENS.map((screen) => {
                  const value = editing.selection[screen.key] ?? 'none'
                  return (
                    <div
                      key={screen.key}
                      className="panel"
                      style={{ margin: 0, padding: 12, background: value !== 'none' ? 'var(--brand-light)' : undefined }}
                    >
                      <strong style={{ display: 'block' }}>{screen.label}</strong>
                      <span className="muted" style={{ fontSize: 12 }}>{screen.hint}</span>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                        {[{ value: 'none', label: 'Off', description: 'Hidden on their phone' },
                          ...screen.options].map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            title={option.description}
                            className={value === option.value ? 'btn-primary' : 'btn-secondary'}
                            style={{ padding: '4px 10px', fontSize: 12 }}
                            onClick={() =>
                              setEditing({
                                ...editing,
                                selection: { ...editing.selection, [screen.key]: option.value },
                              })
                            }
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )
                })}
              </div>
            </>
          ) : (
            <>
              <p className="helper-text" style={{ marginTop: 12, marginBottom: 8 }}>
                Raw module permissions. write_own — the user can create records and edit only the
                ones they created themselves. write covers everyone&rsquo;s records; full adds
                destructive actions like deletes and overrides.
              </p>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
                  gap: 8,
                }}
              >
                {MODULE_CODES.map((code) => (
                  <label key={code} className="field">
                    {code}
                    <select
                      className="input"
                      value={editing.grid[code] ?? 'none'}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          grid: { ...editing.grid, [code]: e.target.value as RolePermissionLevel },
                        })
                      }
                    >
                      {LEVELS.map((level) => (
                        <option key={level} value={level}>{level}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </>
          )}

          <div className="panel" style={{ marginTop: 12, padding: 12 }}>
            <p className="panel-title" style={{ marginTop: 0 }}>They will see</p>
            {previewScreens.length === 0 ? (
              <span className="muted">
                No app screens — this role can only be used in the admin panel.
              </span>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {previewScreens.map((label) => (
                  <span key={label} className="pill pill-green">{label}</span>
                ))}
              </div>
            )}
            <div style={{ marginTop: 10 }}>
              <PermissionGrid permissions={preview} />
            </div>
          </div>

          <div className="form-actions">
            <button className="btn-primary" type="submit" disabled={saveRole.isPending}>
              {saveRole.isPending ? 'Saving…' : editing.role ? 'Save changes' : 'Create role'}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {rolesQuery.error instanceof Error && (
        <div className="alert-error">{rolesQuery.error.message}</div>
      )}
      {rolesQuery.isPending && <p className="muted">Loading…</p>}

      {roles.map((role) => {
        const screens = describeScreens(role.permissions)
        return (
          <div key={role.id} className="panel">
            <div className="toolbar" style={{ marginBottom: 8 }}>
              <p className="panel-title" style={{ margin: 0 }}>
                {role.name}{' '}
                {role.isCore ? (
                  <span className="pill pill-brand">Built-in — read-only</span>
                ) : (
                  <span className="chip">Custom</span>
                )}
              </p>
              <span className="toolbar-spacer" />
              {!role.isCore && (
                <>
                  <button
                    className="btn-secondary"
                    type="button"
                    onClick={() => setEditing(editingFor(role))}
                  >
                    Edit
                  </button>
                  <button
                    className="btn-secondary"
                    type="button"
                    onClick={() => setConfirmDelete(role)}
                  >
                    Delete
                  </button>
                </>
              )}
            </div>

            {confirmDelete?.id === role.id && (
              <div className="alert-error" style={{ marginBottom: 8 }}>
                {deleteRole.error instanceof Error
                  ? deleteRole.error.message
                  : `Delete the ${role.name} role?`}
                <div className="form-actions" style={{ marginTop: 8 }}>
                  <button
                    className="btn-primary"
                    type="button"
                    disabled={deleteRole.isPending}
                    onClick={() => deleteRole.mutate(role)}
                  >
                    {deleteRole.isPending ? 'Deleting…' : 'Delete'}
                  </button>
                  <button
                    className="btn-secondary"
                    type="button"
                    onClick={() => {
                      deleteRole.reset()
                      setConfirmDelete(null)
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {screens.length === 0 ? (
                <span className="muted" style={{ fontSize: 12 }}>No app screens (admin only)</span>
              ) : (
                screens.map((label) => (
                  <span key={label} className="pill pill-green">{label}</span>
                ))
              )}
            </div>
            <PermissionGrid permissions={role.permissions} />
          </div>
        )
      })}
    </>
  )
}
