import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Send, RotateCw, Pencil, Trash2 } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { Button, Card, StatusBadge, fmtDate } from "../lib/ui";

const segmentLabel: Record<string, string> = {
  all: "All users",
  "plan:free": "Free plan",
  "plan:premium": "Premium plan",
  users: "Selected users",
};

export default function CampaignDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const { data: c, isLoading, error } = useQuery({
    queryKey: ["campaign", id],
    queryFn: () => api.getCampaign(id!),
    refetchInterval: (query) => {
      const s = query.state.data?.status;
      return s === "sending" || s === "scheduled" ? 4000 : false;
    },
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["campaign", id] });
    qc.invalidateQueries({ queryKey: ["campaigns"] });
  };

  const send = useMutation({ mutationFn: () => api.sendCampaign(id!), onSuccess: invalidate });
  const resend = useMutation({
    mutationFn: () => api.resendCampaign(id!),
    onSuccess: (n) => {
      invalidate();
      navigate(`/notifications/${n.id}`);
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteCampaign(id!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["campaigns"] });
      navigate("/notifications");
    },
  });

  if (isLoading) return <p className="text-sm text-[var(--color-text-muted)]">Loading…</p>;
  if (error) return <p className="text-sm text-[var(--color-danger)]">{(error as ApiError).message}</p>;
  if (!c) return null;

  const canSendNow = c.status === "draft" || c.status === "scheduled";
  const canEdit = c.status === "draft";
  const deleteLabel = c.status === "scheduled" ? "Cancel" : "Delete";

  return (
    <div>
      <Link to="/notifications" className="mb-4 inline-flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-accent)]">
        <ArrowLeft size={16} /> Notifications
      </Link>

      <header className="mb-6 flex items-start justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-3">
            <h1 className="text-xl font-semibold">{c.title}</h1>
            <StatusBadge status={c.status} />
          </div>
          <p className="text-sm text-[var(--color-text-muted)]">{c.body || <em>No body</em>}</p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          {canEdit && (
            <Link to={`/notifications/${c.id}/edit`}>
              <Button variant="secondary">
                <Pencil size={16} /> Edit
              </Button>
            </Link>
          )}
          {canSendNow && (
            <Button onClick={() => send.mutate()} disabled={send.isPending}>
              <Send size={16} /> Send now
            </Button>
          )}
          {(c.status === "sent" || c.status === "failed") && (
            <Button variant="secondary" onClick={() => resend.mutate()} disabled={resend.isPending}>
              <RotateCw size={16} /> Resend
            </Button>
          )}
          {c.status !== "sending" && (
            <Button variant="danger" onClick={() => del.mutate()} disabled={del.isPending}>
              <Trash2 size={16} /> {deleteLabel}
            </Button>
          )}
        </div>
      </header>

      <div className="grid grid-cols-3 gap-4">
        <Stat label="Recipients (devices)" value={c.recipients} />
        <Stat label="Delivered" value={c.sent_count} accent="success" />
        <Stat label="Failed" value={c.failed_count} accent={c.failed_count > 0 ? "danger" : undefined} />
      </div>

      <Card className="mt-6 divide-y divide-[var(--color-border)]">
        <Row label="Audience" value={segmentLabel[c.segment] ?? c.segment} />
        <Row label="Kind" value={c.kind} />
        <Row label="Deep link" value={c.link ?? "—"} />
        <Row label="Image" value={c.image_url ?? "—"} />
        <Row label="Scheduled for" value={c.status === "scheduled" ? fmtDate(c.scheduled_at) : "—"} />
        <Row label="Created" value={fmtDate(c.created_at)} />
        <Row label="Sent" value={fmtDate(c.sent_at)} />
      </Card>

      {(send.error || resend.error || del.error) && (
        <p className="mt-4 text-sm text-[var(--color-danger)]">
          {((send.error || resend.error || del.error) as ApiError).message}
        </p>
      )}
    </div>
  );
}

function Stat({ label, value, accent }: { label: string; value: number; accent?: "success" | "danger" }) {
  const color =
    accent === "success"
      ? "text-[var(--color-success)]"
      : accent === "danger"
        ? "text-[var(--color-danger)]"
        : "text-[var(--color-text)]";
  return (
    <Card className="p-5">
      <div className="text-xs uppercase tracking-wide text-[var(--color-text-faint)]">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${color}`}>{value}</div>
    </Card>
  );
}

function Row({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex items-center justify-between px-5 py-3 text-sm">
      <span className="text-[var(--color-text-muted)]">{label}</span>
      <span className="max-w-[60%] truncate text-right text-[var(--color-text)]">{value}</span>
    </div>
  );
}
