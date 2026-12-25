import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck, X } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { Button, EmptyState, ErrorState, IconButton, Skeleton, toast } from "../../components/ui";
import { formatRelative } from "../../lib/format";

// The inbox is shared with the app, so it carries chat and channel rails too.
// Those are out of scope here, and showing a "new message" row in a storage
// product would be a dead end: it links somewhere this app has no screen for.
const HIDDEN_KINDS = new Set(["chat", "message", "channel", "channel_post", "group", "story", "call", "contact"]);

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api.notifications(),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
  };

  const markAll = useMutation({
    mutationFn: () => api.markAllNotificationsRead(),
    onSuccess: invalidate,
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not update notifications"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteNotification(id),
    onSuccess: invalidate,
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not delete"),
  });

  const markRead = useMutation({
    mutationFn: (id: string) => api.markNotificationRead(id),
    onSuccess: invalidate,
  });

  const items = (data?.notifications ?? []).filter((n) => !HIDDEN_KINDS.has(n.kind));

  return (
    <div className="mx-auto max-w-2xl">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3.5 sm:px-5">
        <div className="min-w-0 flex-1">
          <h1 className="text-[17px] font-semibold">Notifications</h1>
          <p className="text-[13px] text-text-muted">Storage, sharing and account updates</p>
        </div>
        {!!data?.unread && (
          <Button variant="ghost" onClick={() => markAll.mutate()} loading={markAll.isPending}>
            <CheckCheck size={16} />
            <span className="hidden sm:inline">Mark all read</span>
          </Button>
        )}
      </div>

      {error ? (
        <ErrorState message="Could not load notifications." onRetry={() => void refetch()} />
      ) : isPending ? (
        <ul className="px-4 sm:px-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <li key={i} className="space-y-2 border-b border-border py-4">
              <Skeleton className="h-3.5 w-1/3" />
              <Skeleton className="h-3 w-2/3" />
            </li>
          ))}
        </ul>
      ) : !items.length ? (
        <EmptyState icon={<Bell size={36} />} title="Nothing here yet" body="Updates about your files and links show up here." />
      ) : (
        <ul>
          {items.map((n) => (
            <li
              key={n.id}
              onClick={() => !n.read && markRead.mutate(n.id)}
              className={`flex cursor-default items-start gap-3 border-b border-border px-4 py-3.5 sm:px-5 ${
                n.read ? "" : "bg-accent-soft/40"
              }`}
            >
              {!n.read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" />}
              <div className={`min-w-0 flex-1 ${n.read ? "pl-5" : ""}`}>
                <p className="text-sm font-medium">{n.title}</p>
                <p className="mt-0.5 text-[13px] leading-relaxed text-text-muted">{n.body}</p>
                <p className="mt-1 text-[12px] text-text-faint">{formatRelative(n.created_at)}</p>
              </div>
              <IconButton label="Delete" onClick={() => remove.mutate(n.id)}>
                <X size={15} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
