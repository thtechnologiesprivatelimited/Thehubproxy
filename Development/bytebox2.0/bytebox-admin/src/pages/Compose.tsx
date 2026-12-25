import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Send, Clock, Save, X, Search, Upload } from "lucide-react";
import { api, ApiError } from "../lib/api";
import type { AdminUser, CampaignAction, NotificationKind, Segment } from "../lib/types";
import { Button, Card, Field, inputClass } from "../lib/ui";

const SEGMENTS: { value: Segment; label: string }[] = [
  { value: "all", label: "All users" },
  { value: "plan:free", label: "Free plan" },
  { value: "plan:premium", label: "Premium plan" },
  { value: "users", label: "Selected users" },
];

const KINDS: NotificationKind[] = ["system", "info", "upload", "share", "storage", "referral"];

export default function Compose() {
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const location = useLocation();

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [link, setLink] = useState("");
  const [kind, setKind] = useState<NotificationKind>("system");
  const [segment, setSegment] = useState<Segment>("all");
  const [selected, setSelected] = useState<AdminUser[]>([]);
  const [scheduledAt, setScheduledAt] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState("");

  async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file
    if (!file) return;
    setUploadErr("");
    setUploading(true);
    try {
      const { url } = await api.uploadImage(file);
      setImageUrl(url);
    } catch (err) {
      setUploadErr(err instanceof ApiError ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  // Edit mode: prefill from the existing draft.
  const existing = useQuery({
    queryKey: ["campaign", id],
    queryFn: () => api.getCampaign(id!),
    enabled: isEdit,
  });
  useEffect(() => {
    const c = existing.data;
    if (!c) return;
    setTitle(c.title);
    setBody(c.body);
    setImageUrl(c.image_url ?? "");
    setLink(c.link ?? "");
    setKind(c.kind);
    setSegment(c.segment);
  }, [existing.data]);

  // New-campaign prefill from "Send notification" on a user's detail page:
  // target just that one user (segment=users + that user pre-selected).
  useEffect(() => {
    if (isEdit) return;
    const s = location.state as { userId?: string; userName?: string } | null;
    if (s?.userId) {
      setSegment("users");
      setSelected([{ id: s.userId, display_name: s.userName ?? s.userId, email: null, phone: null, username: null, plan: "" }]);
    }
  }, [isEdit, location.state]);

  const selectedIds = useMemo(() => selected.map((u) => u.id), [selected]);

  const audience = useQuery({
    queryKey: ["audience", segment, selectedIds.join(",")],
    queryFn: () => api.audience(segment, selectedIds),
    enabled: segment !== "users" || selectedIds.length > 0,
  });

  async function run(action: CampaignAction) {
    setError("");
    if (!title.trim()) {
      setError("Title is required.");
      return;
    }
    if (segment === "users" && selected.length === 0) {
      setError("Select at least one user.");
      return;
    }
    if (action === "schedule" && !scheduledAt) {
      setError("Pick a date and time to schedule.");
      return;
    }
    setBusy(true);
    const payload = {
      title: title.trim(),
      body: body.trim(),
      image_url: imageUrl.trim() || undefined,
      link: link.trim() || undefined,
      kind,
      segment,
      target_user_ids: segment === "users" ? selectedIds : undefined,
    };
    try {
      if (isEdit) {
        await api.updateCampaign(id!, payload);
        if (action === "send_now") await api.sendCampaign(id!);
        navigate(`/notifications/${id}`);
      } else {
        const scheduled =
          action === "schedule" ? new Date(scheduledAt).toISOString() : undefined;
        const c = await api.createCampaign({ ...payload, action, scheduled_at: scheduled });
        navigate(`/notifications/${c.id}`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
      setBusy(false);
    }
  }

  return (
    <div>
      <header className="mb-6">
        <h1 className="text-xl font-semibold">{isEdit ? "Edit draft" : "New notification"}</h1>
      </header>

      <div className="grid grid-cols-[1fr_300px] gap-6">
        <div className="space-y-5">
          <Card className="space-y-5 p-6">
            <Field label="Title">
              <input value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} maxLength={120} />
            </Field>
            <Field label="Message">
              <textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} className={inputClass} maxLength={500} />
            </Field>
            <Field label="Image / banner" hint="Optional. Upload from your device, or paste an https URL.">
              <div className="flex items-center gap-2">
                <input
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://…"
                  className={`${inputClass} flex-1`}
                />
                <label
                  className={`flex shrink-0 cursor-pointer items-center gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-medium hover:bg-[var(--color-surface-2)] ${uploading ? "pointer-events-none opacity-50" : ""}`}
                >
                  <Upload size={16} />
                  {uploading ? "Uploading…" : "Upload"}
                  <input type="file" accept="image/*" className="hidden" onChange={onPickImage} />
                </label>
                {imageUrl && (
                  <button
                    type="button"
                    onClick={() => setImageUrl("")}
                    className="shrink-0 rounded-[var(--radius-md)] p-2 text-[var(--color-text-faint)] hover:bg-[var(--color-surface-2)]"
                    title="Remove image"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
              {uploadErr && <span className="mt-1 block text-xs text-[var(--color-danger)]">{uploadErr}</span>}
            </Field>
            <Field label="Deep link" hint="Optional. In-app route opened on tap, e.g. /account.">
              <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="/home" className={inputClass} />
            </Field>
            <Field label="Kind">
              <select value={kind} onChange={(e) => setKind(e.target.value as NotificationKind)} className={inputClass}>
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </Field>
          </Card>

          <Card className="space-y-4 p-6">
            <Field label="Audience">
              <select value={segment} onChange={(e) => setSegment(e.target.value as Segment)} className={inputClass}>
                {SEGMENTS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Field>

            {segment === "users" && (
              <UserPicker selected={selected} onChange={setSelected} />
            )}

            <div className="rounded-[var(--radius-md)] bg-[var(--color-surface-2)] px-4 py-3 text-sm text-[var(--color-text-muted)]">
              {audience.isFetching ? (
                "Counting…"
              ) : audience.data ? (
                <>
                  Reaches <strong className="text-[var(--color-text)]">{audience.data.devices}</strong> device
                  {audience.data.devices === 1 ? "" : "s"} across{" "}
                  <strong className="text-[var(--color-text)]">{audience.data.users}</strong> user
                  {audience.data.users === 1 ? "" : "s"}.
                </>
              ) : (
                "Select recipients to preview reach."
              )}
            </div>
          </Card>

          {error && <p className="text-sm text-[var(--color-danger)]">{error}</p>}

          <Card className="space-y-4 p-6">
            {!isEdit && (
              <Field label="Schedule for">
                <input
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className={inputClass}
                />
              </Field>
            )}
            <div className="flex flex-wrap gap-3">
              <Button variant="secondary" disabled={busy} onClick={() => run("draft")}>
                <Save size={16} /> Save draft
              </Button>
              {!isEdit && (
                <Button variant="secondary" disabled={busy || !scheduledAt} onClick={() => run("schedule")}>
                  <Clock size={16} /> Schedule
                </Button>
              )}
              <Button disabled={busy} onClick={() => run("send_now")}>
                <Send size={16} /> Send now
              </Button>
            </div>
          </Card>
        </div>

        <Preview title={title} body={body} imageUrl={imageUrl} />
      </div>
    </div>
  );
}

function UserPicker({
  selected,
  onChange,
}: {
  selected: AdminUser[];
  onChange: (u: AdminUser[]) => void;
}) {
  const [q, setQ] = useState("");
  const results = useQuery({
    queryKey: ["user-search", q],
    queryFn: () => api.searchUsers(q),
    enabled: q.trim().length > 0,
  });

  const add = (u: AdminUser) => {
    if (!selected.find((s) => s.id === u.id)) onChange([...selected, u]);
    setQ("");
  };
  const remove = (uid: string) => onChange(selected.filter((s) => s.id !== uid));

  return (
    <div>
      <div className="relative">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-faint)]" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search users by name, email, phone…"
          className={`${inputClass} pl-9`}
        />
      </div>
      {q.trim() && results.data && results.data.users.length > 0 && (
        <div className="mt-1 max-h-48 overflow-auto rounded-[var(--radius-md)] border border-[var(--color-border)]">
          {results.data.users.map((u) => (
            <button
              key={u.id}
              onClick={() => add(u)}
              className="flex w-full flex-col items-start px-3 py-2 text-left text-sm hover:bg-[var(--color-surface-2)]"
            >
              <span className="font-medium">{u.display_name || "(no name)"}</span>
              <span className="text-xs text-[var(--color-text-faint)]">
                {u.email ?? u.phone ?? u.username ?? u.id} · {u.plan}
              </span>
            </button>
          ))}
        </div>
      )}
      {selected.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {selected.map((u) => (
            <span
              key={u.id}
              className="flex items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 text-xs text-[var(--color-accent)]"
            >
              {u.display_name || u.email || u.phone || "user"}
              <button onClick={() => remove(u.id)}>
                <X size={13} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Preview({ title, body, imageUrl }: { title: string; body: string; imageUrl: string }) {
  return (
    <div className="sticky top-8">
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--color-text-faint)]">
        Preview
      </div>
      <div className="rounded-[var(--radius-lg)] bg-[#0b0e14] p-3">
        <div className="rounded-xl bg-white/95 p-3 shadow">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] text-[var(--color-text-faint)]">
            <div className="h-3.5 w-3.5 rounded bg-[var(--color-accent)]" /> BYTEBOX · now
          </div>
          <div className="text-sm font-semibold text-[var(--color-text)]">
            {title || "Notification title"}
          </div>
          <div className="text-xs text-[var(--color-text-muted)]">
            {body || "Your message body appears here."}
          </div>
          {imageUrl && (
            <img
              src={imageUrl}
              alt=""
              className="mt-2 h-24 w-full rounded-lg object-cover"
              onError={(e) => ((e.target as HTMLImageElement).style.display = "none")}
            />
          )}
        </div>
      </div>
    </div>
  );
}
