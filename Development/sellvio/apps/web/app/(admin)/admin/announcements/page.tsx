"use client";

import { useState, useEffect, useCallback } from "react";
import { apiCall } from "@/lib/api";
import {
  Loader2,
  Plus,
  Trash2,
  ToggleLeft,
  ToggleRight,
  Info,
  AlertTriangle,
  Wrench,
  Sparkles,
  X,
} from "lucide-react";

type Announcement = {
  id: string;
  title: string;
  message: string;
  type: "info" | "warning" | "maintenance" | "feature";
  isActive: boolean;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
};

const typeConfig: Record<string, { label: string; icon: typeof Info; color: string; bgColor: string }> = {
  info: { label: "Info", icon: Info, color: "text-blue-700", bgColor: "bg-blue-50" },
  warning: { label: "Warning", icon: AlertTriangle, color: "text-amber-700", bgColor: "bg-amber-50" },
  maintenance: { label: "Maintenance", icon: Wrench, color: "text-orange-700", bgColor: "bg-orange-50" },
  feature: { label: "Feature", icon: Sparkles, color: "text-purple-700", bgColor: "bg-purple-50" },
};

export default function AdminAnnouncementsPage() {
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Create form
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [type, setType] = useState<"info" | "warning" | "maintenance" | "feature">("info");
  const [expiresAt, setExpiresAt] = useState("");

  const fetchAnnouncements = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const result = await apiCall(`admin.announcements.list?${params}`);
      const parsed = result?.json || result;
      if (Array.isArray(parsed)) {
        setAnnouncements(parsed);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAnnouncements();
  }, [fetchAnnouncements]);

  const handleCreate = async () => {
    if (!title.trim() || !message.trim()) return;
    setCreating(true);
    try {
      await apiCall("admin.announcements.create", {
        method: "POST",
        body: JSON.stringify({
          json: {
            title: title.trim(),
            message: message.trim(),
            type,
            expiresAt: expiresAt || null,
          },
        }),
      });
      setTitle("");
      setMessage("");
      setType("info");
      setExpiresAt("");
      setShowCreate(false);
      await fetchAnnouncements();
    } finally {
      setCreating(false);
    }
  };

  const handleToggle = async (id: string) => {
    setTogglingId(id);
    try {
      await apiCall("admin.announcements.toggle", {
        method: "POST",
        body: JSON.stringify({ id }),
      });
      await fetchAnnouncements();
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await apiCall("admin.announcements.delete", {
        method: "POST",
        body: JSON.stringify({ id }),
      });
      await fetchAnnouncements();
    } finally {
      setDeletingId(null);
    }
  };

  const isExpired = (expiresAt: string | null) => {
    if (!expiresAt) return false;
    return new Date(expiresAt) < new Date();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Announcements</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Create and manage platform-wide announcements visible to all sellers.
          </p>
        </div>
        <button
          onClick={() => setShowCreate(true)}
          className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" />
          New Announcement
        </button>
      </div>

      {/* Create form */}
      {showCreate && (
        <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">Create Announcement</h2>
            <button onClick={() => setShowCreate(false)} className="text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-4 space-y-4">
            <div>
              <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Announcement title"
                className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
              />
            </div>
            <div>
              <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Message</label>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Announcement message..."
                rows={3}
                className="mt-1 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Type</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as typeof type)}
                  className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                >
                  <option value="info">Info</option>
                  <option value="warning">Warning</option>
                  <option value="maintenance">Maintenance</option>
                  <option value="feature">Feature</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Expires At (optional)</label>
                <input
                  type="datetime-local"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowCreate(false)}
                className="flex h-10 items-center rounded-lg border border-input px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted"
              >
                Cancel
              </button>
              <button
                onClick={handleCreate}
                disabled={creating || !title.trim() || !message.trim()}
                className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                Create
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Announcements list */}
      <div className="space-y-3">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : announcements.length > 0 ? (
          announcements.map((ann) => {
            const config = (typeConfig[ann.type] || typeConfig["info"])!;
            const expired = isExpired(ann.expiresAt);
            return (
              <div
                key={ann.id}
                className={`rounded-xl border bg-card p-5 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)] ${
                  !ann.isActive || expired ? "border-border opacity-60" : "border-border"
                }`}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${config.bgColor}`}>
                      <config.icon className={`h-4 w-4 ${config.color}`} />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-foreground">{ann.title}</h3>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${config.bgColor} ${config.color}`}>
                          {config.label}
                        </span>
                        {!ann.isActive && (
                          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-600">Disabled</span>
                        )}
                        {expired && (
                          <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-600">Expired</span>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">{ann.message}</p>
                      <div className="mt-2 flex items-center gap-4 text-xs text-muted-foreground">
                        <span>
                          Created{" "}
                          {new Date(ann.createdAt).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                        {ann.expiresAt && (
                          <span>
                            Expires{" "}
                            {new Date(ann.expiresAt).toLocaleDateString("en-IN", {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      onClick={() => handleToggle(ann.id)}
                      disabled={togglingId === ann.id}
                      className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                      title={ann.isActive ? "Disable" : "Enable"}
                    >
                      {togglingId === ann.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : ann.isActive ? (
                        <ToggleRight className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <ToggleLeft className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      onClick={() => handleDelete(ann.id)}
                      disabled={deletingId === ann.id}
                      className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                      title="Delete"
                    >
                      {deletingId === ann.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        ) : (
          <div className="flex flex-col items-center justify-center py-16">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <Info className="h-5 w-5 text-muted-foreground" />
            </div>
            <p className="mt-3 text-sm font-medium text-foreground">No announcements</p>
            <p className="mt-1 text-xs text-muted-foreground">Create your first announcement to notify sellers.</p>
          </div>
        )}
      </div>
    </div>
  );
}
