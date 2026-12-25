import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, getCurrentUserId } from "../../../lib/api";
import type { AppUser, Role } from "../../../lib/apiTypes";
import { UsersNav } from "../components/UsersNav";

const EMPTY_FORM = { name: "", phone: "", roleId: "", password: "" };

type StatusAction = { user: AppUser; next: "active" | "deactivated" };

/** The user whose role set is being edited, and the set as it currently stands. */
type RoleEdit = { user: AppUser; roleIds: string[] };

/**
 * Setting a password for somebody who already has an account.
 *
 * Typed twice on purpose. Nobody sees this value again — not the admin, not the
 * server — so a single mistyped character locks the person out of their own
 * account with no way to find out what went in.
 */
type PasswordEdit = { user: AppUser; password: string; confirm: string };

/**
 * Correcting who somebody is: their name, and the number they sign in with.
 *
 * The phone was previously set once at creation and never again, so a person
 * who changed their number could not be corrected — only abandoned and
 * recreated, splitting their history across two accounts.
 */
type DetailsEdit = { user: AppUser; name: string; phone: string };

const MIN_PASSWORD = 6;

export default function EmployeesPage() {
  const queryClient = useQueryClient();
  // Who is signed in, so the screen can tell "you" from "someone else".
  const currentUserId = getCurrentUserId();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [confirmStatus, setConfirmStatus] = useState<StatusAction | null>(null);
  const [roleEdit, setRoleEdit] = useState<RoleEdit | null>(null);
  const [pwdEdit, setPwdEdit] = useState<PasswordEdit | null>(null);
  const [pwdDone, setPwdDone] = useState<string | null>(null);
  const [detailsEdit, setDetailsEdit] = useState<DetailsEdit | null>(null);

  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: () => api<{ users: AppUser[] }>("/api/v1/users"),
  });
  const users = usersQuery.data?.users ?? [];

  const rolesQuery = useQuery({
    queryKey: ["roles"],
    queryFn: () => api<{ roles: Role[] }>("/api/v1/roles"),
  });
  const roles = rolesQuery.data?.roles ?? [];

  const createUser = useMutation({
    mutationFn: (body: typeof EMPTY_FORM) =>
      api<{ id: string }>("/api/v1/users", {
        body: {
          name: body.name,
          phone: body.phone,
          roleId: body.roleId,
          ...(body.password.trim() !== "" ? { password: body.password } : {}),
          details: null,
        },
      }),
    onSuccess: () => {
      setForm(EMPTY_FORM);
      setShowForm(false);
      void queryClient.invalidateQueries({ queryKey: ["users"] });
      void queryClient.invalidateQueries({ queryKey: ["audit-log"] });
    },
  });

  const patchUser = useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string;
      name?: string;
      phone?: string;
      roleId?: string;
      roleIds?: string[];
      status?: string;
    }) =>
      api<{ ok: boolean }>(`/api/v1/users/${id}`, { method: "PATCH", body }),
    onSuccess: () => {
      setConfirmStatus(null);
      setRoleEdit(null);
      setDetailsEdit(null);
      void queryClient.invalidateQueries({ queryKey: ["users"] });
      void queryClient.invalidateQueries({ queryKey: ["audit-log"] });
    },
  });

  const setPassword = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) =>
      api<{ ok: boolean; name: string }>(`/api/v1/users/${id}/password`, {
        body: { password },
      }),
    onSuccess: (res) => {
      setPwdEdit(null);
      setPwdDone(res.name);
      void queryClient.invalidateQueries({ queryKey: ["audit-log"] });
    },
  });

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    createUser.mutate(form);
  }

  /** Opens one panel and closes the others, so two half-finished edits can
      never be on screen claiming the same row. */
  function openPanel(
    next: "status" | "roles" | "password" | "details",
    u: AppUser,
  ) {
    patchUser.reset();
    setPassword.reset();
    setPwdDone(null);
    setConfirmStatus(
      next === "status"
        ? { user: u, next: u.status === "active" ? "deactivated" : "active" }
        : null,
    );
    setRoleEdit(
      next === "roles"
        ? { user: u, roleIds: (u.roles ?? []).map((r) => r.id) }
        : null,
    );
    setPwdEdit(
      next === "password" ? { user: u, password: "", confirm: "" } : null,
    );
    setDetailsEdit(
      next === "details" ? { user: u, name: u.name, phone: u.phone } : null,
    );
  }

  return (
    <>
      <UsersNav />

      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>
          Employees
        </h2>
        <span className="toolbar-spacer" />
        <button
          className="btn-primary"
          type="button"
          onClick={() => setShowForm((v) => !v)}
        >
          {showForm ? "Close" : "New employee"}
        </button>
      </div>

      {showForm && (
        <form className="panel" onSubmit={onCreate}>
          <p className="panel-title">New employee</p>
          {createUser.error instanceof Error && (
            <div className="alert-error">{createUser.error.message}</div>
          )}
          <div className="form-grid">
            <label className="field">
              Name
              <input
                className="input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Sunita Devi"
                required
              />
            </label>
            <label className="field">
              Phone
              <input
                className="input"
                type="tel"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="98765 43210"
                required
              />
            </label>
            <label className="field">
              Role
              <select
                className="input"
                value={form.roleId}
                onChange={(e) => setForm({ ...form, roleId: e.target.value })}
                required
              >
                <option value="">Select a role</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Password
              <input
                className="input"
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                autoComplete="new-password"
              />
              <span className="helper-text">Leave blank for no login.</span>
            </label>
          </div>
          <div className="form-actions">
            <button
              className="btn-primary"
              type="submit"
              disabled={createUser.isPending}
            >
              {createUser.isPending ? "Creating…" : "Create employee"}
            </button>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => setShowForm(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {confirmStatus && (
        <div className="panel">
          <p className="panel-title">
            {confirmStatus.next === "deactivated"
              ? `Deactivate ${confirmStatus.user.name}?`
              : `Reactivate ${confirmStatus.user.name}?`}
          </p>
          {patchUser.error instanceof Error && (
            <div className="alert-error">{patchUser.error.message}</div>
          )}
          <p className="muted" style={{ margin: "0 0 4px", fontSize: 13 }}>
            {confirmStatus.next === "deactivated"
              ? "Their session ends immediately — they are signed out of the admin and the mobile app."
              : "They will be able to sign in again with their existing phone and password."}
          </p>
          <div className="form-actions">
            <button
              className="btn-primary"
              type="button"
              disabled={patchUser.isPending}
              onClick={() =>
                patchUser.mutate({
                  id: confirmStatus.user.id,
                  status: confirmStatus.next,
                })
              }
            >
              {patchUser.isPending
                ? "Saving…"
                : confirmStatus.next === "deactivated"
                  ? "Deactivate"
                  : "Reactivate"}
            </button>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => setConfirmStatus(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {detailsEdit && (
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault();
            patchUser.mutate({
              id: detailsEdit.user.id,
              name: detailsEdit.name,
              phone: detailsEdit.phone,
            });
          }}
        >
          <p className="panel-title">Edit {detailsEdit.user.name}</p>
          {patchUser.error instanceof Error && (
            <div className="alert-error">{patchUser.error.message}</div>
          )}
          <div className="form-grid">
            <label className="field">
              Name
              <input
                className="input"
                value={detailsEdit.name}
                onChange={(e) =>
                  setDetailsEdit({ ...detailsEdit, name: e.target.value })
                }
                required
              />
            </label>
            <label className="field">
              Phone
              <input
                className="input"
                type="tel"
                value={detailsEdit.phone}
                onChange={(e) =>
                  setDetailsEdit({ ...detailsEdit, phone: e.target.value })
                }
                required
              />
              <span className="helper-text">
                This is what they sign in with.
              </span>
            </label>
          </div>
          {/* Only when the number actually moves — saying it on every name
              correction would train people to ignore it. */}
          {detailsEdit.phone.trim() !== detailsEdit.user.phone && (
            <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
              Changing the number signs {detailsEdit.user.name} out everywhere.
              They sign in again with the new number and the same password.
            </p>
          )}
          <div className="form-actions">
            <button
              className="btn-primary"
              type="submit"
              disabled={
                patchUser.isPending ||
                detailsEdit.name.trim() === "" ||
                detailsEdit.phone.trim() === "" ||
                (detailsEdit.name === detailsEdit.user.name &&
                  detailsEdit.phone === detailsEdit.user.phone)
              }
            >
              {patchUser.isPending ? "Saving…" : "Save"}
            </button>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => setDetailsEdit(null)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {pwdEdit && (
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault();
            setPassword.mutate({
              id: pwdEdit.user.id,
              password: pwdEdit.password,
            });
          }}
        >
          <p className="panel-title">Set a password for {pwdEdit.user.name}</p>
          {setPassword.error instanceof Error && (
            <div className="alert-error">{setPassword.error.message}</div>
          )}
          <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
            They sign in with <strong>{pwdEdit.user.phone}</strong> and this
            password. Saving signs them out everywhere, so anyone already using
            their old password stops immediately — tell them the new one
            yourself, it is not shown again.
          </p>
          <div className="form-grid">
            <label className="field">
              New password
              <input
                className="input"
                type="password"
                value={pwdEdit.password}
                onChange={(e) =>
                  setPwdEdit({ ...pwdEdit, password: e.target.value })
                }
                autoComplete="new-password"
                autoFocus
                required
              />
              <span className="helper-text">
                At least {MIN_PASSWORD} characters.
              </span>
            </label>
            <label className="field">
              Type it again
              <input
                className="input"
                type="password"
                value={pwdEdit.confirm}
                onChange={(e) =>
                  setPwdEdit({ ...pwdEdit, confirm: e.target.value })
                }
                autoComplete="new-password"
                required
              />
              {/* Nobody ever sees this value again, so a typo would lock them
                  out with no way to discover what was actually saved. */}
              {pwdEdit.confirm !== "" &&
                pwdEdit.confirm !== pwdEdit.password && (
                  <span className="helper-text" style={{ color: "var(--danger, #B3261E)" }}>
                    The two do not match.
                  </span>
                )}
            </label>
          </div>
          <div className="form-actions">
            <button
              className="btn-primary"
              type="submit"
              disabled={
                setPassword.isPending ||
                pwdEdit.password.length < MIN_PASSWORD ||
                pwdEdit.password !== pwdEdit.confirm
              }
            >
              {setPassword.isPending ? "Saving…" : "Set password"}
            </button>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => setPwdEdit(null)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {pwdDone && (
        <div className="alert-success">
          Password set for {pwdDone}. They have been signed out — they can sign
          in again with the new one.
        </div>
      )}

      {roleEdit && (
        <div className="panel">
          <p className="panel-title">Roles for {roleEdit.user.name}</p>
          {patchUser.error instanceof Error && (
            <div className="alert-error">{patchUser.error.message}</div>
          )}
          <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
            Someone who does two jobs can hold both roles — they get everything
            either role allows, from one login. {roleEdit.user.roleName} is
            their main role and stays selected. Saving signs them out, so the
            change takes effect immediately.
          </p>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 12,
              marginBottom: 4,
            }}
          >
            {roles.map((r) => {
              const isPrimary = r.id === roleEdit.user.roleId;
              return (
                <label
                  key={r.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 13,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isPrimary || roleEdit.roleIds.includes(r.id)}
                    /* The main role cannot be unticked here — changing it is the
                       dropdown in the row, and a main role that granted nothing
                       would contradict the label on their name. */
                    disabled={isPrimary || patchUser.isPending}
                    onChange={(e) =>
                      setRoleEdit({
                        ...roleEdit,
                        roleIds: e.target.checked
                          ? [...roleEdit.roleIds, r.id]
                          : roleEdit.roleIds.filter((id) => id !== r.id),
                      })
                    }
                  />
                  {r.name}
                  {isPrimary && (
                    <span className="muted" style={{ fontSize: 11 }}>
                      (main)
                    </span>
                  )}
                </label>
              );
            })}
          </div>
          <div className="form-actions">
            <button
              className="btn-primary"
              type="button"
              disabled={patchUser.isPending}
              onClick={() =>
                patchUser.mutate({
                  id: roleEdit.user.id,
                  roleIds: roleEdit.roleIds,
                })
              }
            >
              {patchUser.isPending ? "Saving…" : "Save roles"}
            </button>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => setRoleEdit(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {usersQuery.error instanceof Error && (
        <div className="alert-error">{usersQuery.error.message}</div>
      )}
      {rolesQuery.error instanceof Error && (
        <div className="alert-error">{rolesQuery.error.message}</div>
      )}
      {!confirmStatus && !roleEdit && !detailsEdit && patchUser.error instanceof Error && (
        <div className="alert-error">{patchUser.error.message}</div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Phone</th>
              <th>Role</th>
              <th>Status</th>
              <th style={{ width: 380 }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {usersQuery.isPending && (
              <tr>
                <td colSpan={5} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {!usersQuery.isPending && users.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No employees yet.
                </td>
              </tr>
            )}
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td className="muted">{u.phone}</td>
                <td>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {/* The main role first and always present; extras follow it,
                        so a two-job person reads as one person with two roles
                        rather than as a row whose label is wrong half the day. */}
                    <span className="chip">{u.roleName}</span>
                    {(u.roles ?? [])
                      .filter((r) => r.id !== u.roleId)
                      .map((r) => (
                        <span key={r.id} className="chip">
                          {r.name}
                        </span>
                      ))}
                  </div>
                </td>
                <td>
                  <span
                    className={`pill ${u.status === "active" ? "pill-green" : "pill-red"}`}
                  >
                    {u.status === "active" ? "Active" : "Deactivated"}
                  </span>
                </td>
                <td>
                  <div
                    style={{
                      display: "flex",
                      gap: 8,
                      alignItems: "center",
                      flexWrap: "wrap",
                    }}
                  >
                    <select
                      className="input"
                      style={{ width: 140, padding: "3px 8px", fontSize: 12 }}
                      value={u.roleId}
                      disabled={patchUser.isPending}
                      aria-label={`Role for ${u.name}`}
                      onChange={(e) => {
                        patchUser.reset();
                        patchUser.mutate({ id: u.id, roleId: e.target.value });
                      }}
                    >
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: "3px 10px", fontSize: 12 }}
                      onClick={() => openPanel("details", u)}
                    >
                      Edit
                    </button>
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: "3px 10px", fontSize: 12 }}
                      onClick={() => openPanel("roles", u)}
                    >
                      Roles
                    </button>
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: "3px 10px", fontSize: 12 }}
                      onClick={() => openPanel("password", u)}
                    >
                      Password
                    </button>
                    {/* Not offered on your own row. Deactivating yourself ends
                        your session immediately, and the login that would undo
                        it is the login the change just blocked — the last Admin
                        on a tenant would need direct database access to get
                        back in. The server refuses it with a 409; this only
                        stops the button being there to press. */}
                    <button
                      className="btn-secondary"
                      type="button"
                      style={{ padding: "3px 10px", fontSize: 12 }}
                      disabled={u.id === currentUserId && u.status === "active"}
                      title={
                        u.id === currentUserId && u.status === "active"
                          ? "You cannot deactivate the account you are signed in as"
                          : undefined
                      }
                      onClick={() => openPanel("status", u)}
                    >
                      {u.status === "active" ? "Deactivate" : "Reactivate"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
