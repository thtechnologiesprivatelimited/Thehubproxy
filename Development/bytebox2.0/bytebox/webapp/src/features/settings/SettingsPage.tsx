import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, Monitor, ShieldCheck, Trash2, User as UserIcon } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { Button, ConfirmDialog, Field, IconButton, inputClass, Skeleton, toast } from "../../components/ui";
import { formatBytes, formatRelative } from "../../lib/format";
import { useSession } from "../../lib/session";

export function SettingsPage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-5 sm:px-5">
      <h1 className="text-[17px] font-semibold">Settings</h1>
      <p className="text-[13px] text-text-muted">Your profile, security and devices</p>

      <ProfileCard />
      <PasswordCard />
      <SessionsCard />
      <DangerCard />
    </div>
  );
}

function Card({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mt-4 rounded-[14px] border border-border bg-surface p-5">
      <div className="mb-4 flex items-center gap-2">
        <span className="text-text-faint">{icon}</span>
        <h2 className="text-[15px] font-semibold">{title}</h2>
      </div>
      {children}
    </section>
  );
}

function ProfileCard() {
  const { user, setUser } = useSession();
  const [name, setName] = useState(user?.display_name ?? "");
  const [username, setUsername] = useState(user?.username ?? "");
  const [check, setCheck] = useState<{ available: boolean; reason?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live availability, the same indicator the app shows while typing.
  useEffect(() => {
    const value = username.trim().toLowerCase();
    if (!value || value === user?.username) return setCheck(null);
    const t = setTimeout(async () => {
      try {
        const res = await api.checkUsername(value);
        setCheck({ available: res.available, reason: res.reason });
      } catch {
        setCheck(null);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [username, user?.username]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.updateMe({
        display_name: name.trim() || undefined,
        username: username.trim() && username.trim() !== user?.username ? username.trim().toLowerCase() : undefined,
      });
      setUser(next);
      toast.show("Profile updated");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save your profile");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Profile" icon={<UserIcon size={16} />}>
      <div className="space-y-3.5">
        <Field label="Name">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
        </Field>

        <Field
          label="Username"
          hint={user?.username_is_auto ? "You still have an auto-assigned handle" : undefined}
          error={check && !check.available ? (check.reason ?? "Username already taken") : undefined}
        >
          <input
            className={inputClass}
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))}
            placeholder="username"
          />
        </Field>

        <dl className="grid grid-cols-2 gap-3 border-t border-border pt-3 text-[13px]">
          <div>
            <dt className="text-text-faint">Email</dt>
            <dd className="truncate">{user?.email ?? "Not set"}</dd>
          </div>
          <div>
            <dt className="text-text-faint">Phone</dt>
            <dd className="tnum truncate">{user?.phone ?? "Not set"}</dd>
          </div>
          <div>
            <dt className="text-text-faint">Plan</dt>
            <dd className="capitalize">{user?.plan}</dd>
          </div>
          <div>
            <dt className="text-text-faint">Storage used</dt>
            <dd className="tnum">{formatBytes(user?.used_bytes ?? 0)}</dd>
          </div>
        </dl>

        {error && <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}

        <div className="flex justify-end">
          <Button variant="primary" onClick={save} loading={busy} disabled={!!check && !check.available}>
            Save changes
          </Button>
        </div>
      </div>
    </Card>
  );
}

function PasswordCard() {
  const { user } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A phone-only account has no password to change.
  if (!user?.email) {
    return (
      <Card title="Password" icon={<ShieldCheck size={16} />}>
        <p className="text-[13px] text-text-muted">
          This account signs in with a phone number, so there is no password to change.
        </p>
      </Card>
    );
  }

  const submit = async () => {
    if (next.length < 8) return setError("New password must be at least 8 characters.");
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, next);
      setCurrent("");
      setNext("");
      toast.show("Password changed");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not change your password");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Password" icon={<ShieldCheck size={16} />}>
      <div className="space-y-3.5">
        <Field label="Current password">
          <input
            className={inputClass}
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            autoComplete="current-password"
          />
        </Field>
        <Field label="New password" hint="At least 8 characters">
          <input
            className={inputClass}
            type="password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            autoComplete="new-password"
          />
        </Field>
        {error && <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}
        <div className="flex justify-end">
          <Button variant="primary" onClick={submit} loading={busy} disabled={!current || !next}>
            Change password
          </Button>
        </div>
      </div>
    </Card>
  );
}

function SessionsCard() {
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({ queryKey: ["sessions"], queryFn: api.sessions });

  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeSession(id),
    onSuccess: () => {
      toast.show("Session revoked");
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not revoke the session"),
  });

  return (
    <Card title="Devices and sessions" icon={<Monitor size={16} />}>
      {isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : !data?.length ? (
        <p className="text-[13px] text-text-muted">No other active sessions.</p>
      ) : (
        <ul className="divide-y divide-border">
          {data.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium">{s.user_agent || "Unknown device"}</p>
                <p className="text-[12px] text-text-muted">Signed in {formatRelative(s.created_at)}</p>
              </div>
              <IconButton label="Revoke" onClick={() => revoke.mutate(s.id)} className="hover:bg-danger-soft hover:text-danger">
                <LogOut size={15} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function DangerCard() {
  const { signOut } = useSession();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteAccount();
      await signOut();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not delete the account");
      setBusy(false);
    }
  };

  return (
    <Card title="Delete account" icon={<Trash2 size={16} />}>
      <p className="text-[13px] leading-relaxed text-text-muted">
        Deleting your account permanently removes your files, links and history. This cannot be undone.
      </p>
      <div className="mt-3 flex justify-end">
        <Button variant="ghost" className="text-danger hover:bg-danger-soft" onClick={() => setConfirming(true)}>
          Delete my account
        </Button>
      </div>

      <ConfirmDialog
        open={confirming}
        title="Delete your account"
        body="Every file, folder and share link you own will be permanently deleted. This cannot be undone."
        confirmLabel="Delete everything"
        onConfirm={remove}
        onClose={() => setConfirming(false)}
        busy={busy}
      />
    </Card>
  );
}
