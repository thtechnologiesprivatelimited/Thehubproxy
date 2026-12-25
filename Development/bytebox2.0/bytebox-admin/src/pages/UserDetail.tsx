import { useState, useEffect } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Send, Ban, RotateCcw, Trash2 } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { Card, Stat, Button, Field, inputClass, UserStatusBadge, formatBytes, fmtDate } from "../lib/ui";

export default function UserDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const { data: u, isLoading, error } = useQuery({
    queryKey: ["user", id],
    queryFn: () => api.getUser(id!),
  });

  const [plan, setPlan] = useState("free");
  const [savedPlan, setSavedPlan] = useState(false);
  useEffect(() => {
    if (u) setPlan(u.plan);
  }, [u]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["user", id] });
    qc.invalidateQueries({ queryKey: ["users"] });
  };

  const planMut = useMutation({
    mutationFn: () => api.setUserPlan(id!, plan),
    onSuccess: () => {
      invalidate();
      setSavedPlan(true);
      setTimeout(() => setSavedPlan(false), 2500);
    },
  });
  const statusMut = useMutation({
    mutationFn: (status: string) => api.setUserStatus(id!, status),
    onSuccess: invalidate,
  });
  const delMut = useMutation({
    mutationFn: () => api.deleteUser(id!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["users"] });
      navigate("/users");
    },
  });

  if (isLoading) return <div className="py-16 text-center text-sm text-[var(--color-text-faint)]">Loading…</div>;
  if (error || !u) return <Card className="p-6 text-sm text-[var(--color-danger)]">{(error as Error)?.message ?? "User not found"}</Card>;

  const mutErr = (planMut.error || statusMut.error || delMut.error) as ApiError | null;
  const isDeleted = u.status === "deleted";

  return (
    <div>
      <Link to="/users" className="mb-4 inline-flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
        <ArrowLeft size={16} /> Users
      </Link>

      <div className="mb-6 flex items-center gap-3">
        <h1 className="text-xl font-semibold">{u.display_name || "Unnamed user"}</h1>
        <UserStatusBadge status={u.status} />
      </div>

      <div className="mb-2 grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="Storage used" value={formatBytes(u.used_bytes)} sub={u.quota_bytes < 0 ? "of unlimited" : `of ${formatBytes(u.quota_bytes)}`} accent="accent" />
        <Stat label="Files" value={u.file_count} />
        <Stat label="Shares" value={u.share_count} />
        <Stat label="Last active" value={fmtDate(u.last_active_at)} />
        <Stat label="Joined" value={fmtDate(u.created_at)} />
        <Stat label="Plan" value={u.plan} accent={u.plan === "premium" ? "success" : undefined} />
      </div>

      <Card className="mb-3 p-4">
        <div className="mb-2 text-xs uppercase tracking-wide text-[var(--color-text-faint)]">Contact</div>
        <div className="grid grid-cols-1 gap-1 text-sm sm:grid-cols-2">
          <div>Email: <span className="text-[var(--color-text-muted)]">{u.email ?? "—"}</span>{u.email && u.email_verified ? " ✓" : ""}</div>
          <div>Phone: <span className="text-[var(--color-text-muted)]">{u.phone ?? "—"}</span>{u.phone && u.phone_verified ? " ✓" : ""}</div>
          <div>Username: <span className="text-[var(--color-text-muted)]">{u.username ?? "—"}</span></div>
          <div>ID: <span className="font-mono text-xs text-[var(--color-text-faint)]">{u.id}</span></div>
        </div>
      </Card>

      {isDeleted ? (
        <Card className="p-6 text-sm text-[var(--color-text-faint)]">This account has been deleted — no controls available.</Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Card className="p-4">
            <div className="mb-3 text-sm font-medium">Plan</div>
            <Field label="Subscription plan">
              <select value={plan} onChange={(e) => setPlan(e.target.value)} className={inputClass}>
                <option value="free">Free (1 TiB)</option>
                <option value="premium">Premium (unlimited)</option>
              </select>
            </Field>
            <div className="mt-3 flex items-center gap-3">
              <Button onClick={() => planMut.mutate()} disabled={planMut.isPending || plan === u.plan}>
                Save plan
              </Button>
              {savedPlan && <span className="flex items-center gap-1 text-sm text-[var(--color-success)]"><Check size={16} /> Saved</span>}
            </div>
          </Card>

          <Card className="p-4">
            <div className="mb-3 text-sm font-medium">Access</div>
            <div className="flex flex-col gap-2">
              {u.status === "active" ? (
                <Button variant="secondary" onClick={() => statusMut.mutate("suspended")} disabled={statusMut.isPending}>
                  <Ban size={16} /> Suspend access
                </Button>
              ) : (
                <Button onClick={() => statusMut.mutate("active")} disabled={statusMut.isPending}>
                  <RotateCcw size={16} /> Reactivate
                </Button>
              )}
              <Link to="/notifications/new" state={{ userId: u.id, userName: u.display_name || u.email || u.id }}>
                <Button variant="secondary" className="w-full"><Send size={16} /> Send notification</Button>
              </Link>
            </div>
            <div className="mt-1 text-xs text-[var(--color-text-faint)]">
              {u.status === "active"
                ? "Suspending revokes sessions; the user loses access within minutes and can't sign back in."
                : "Suspended — the user cannot sign in until reactivated."}
            </div>
          </Card>
        </div>
      )}

      {!isDeleted && (
        <Card className="mt-3 border-[var(--color-danger)] p-4">
          <div className="mb-1 text-sm font-medium text-[var(--color-danger)]">Danger zone</div>
          <div className="mb-3 text-xs text-[var(--color-text-muted)]">Permanently deletes the account, recycles their files, and frees the email/phone. Cannot be undone.</div>
          <DeleteButton pending={delMut.isPending} onConfirm={() => delMut.mutate()} name={u.display_name || u.email || "this user"} />
        </Card>
      )}

      {mutErr && <p className="mt-4 text-sm text-[var(--color-danger)]">{mutErr.message}</p>}
    </div>
  );
}

function DeleteButton({ pending, onConfirm, name }: { pending: boolean; onConfirm: () => void; name: string }) {
  const [armed, setArmed] = useState(false);
  if (!armed) {
    return (
      <Button variant="danger" onClick={() => setArmed(true)}>
        <Trash2 size={16} /> Delete user
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-3">
      <span className="text-sm text-[var(--color-text)]">Delete {name}?</span>
      <Button variant="danger" onClick={onConfirm} disabled={pending}>Yes, delete</Button>
      <Button variant="ghost" onClick={() => setArmed(false)} disabled={pending}>Cancel</Button>
    </div>
  );
}
