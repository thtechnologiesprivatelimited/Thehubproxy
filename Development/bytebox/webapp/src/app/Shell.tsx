import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Bell,
  Clock,
  Files,
  HardDrive,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu as MenuIcon,
  Search,
  Settings,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useSession } from "../lib/session";
import { Button, IconButton, Menu, type MenuItem } from "../components/ui";
import { DropZone } from "../features/upload/DropZone";
import { UploadPanel } from "../features/upload/UploadPanel";
import { uploadQueue } from "../features/upload/queue";
import { useUploadTarget } from "../features/upload/UploadTarget";

const nav = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/files", label: "My Files", icon: Files, end: false },
  { to: "/recent", label: "Recent", icon: Clock, end: true },
  { to: "/starred", label: "Starred", icon: Star, end: true },
  { to: "/shared", label: "Shared links", icon: Link2, end: true },
  { to: "/storage", label: "Storage", icon: HardDrive, end: true },
  { to: "/trash", label: "Recycle bin", icon: Trash2, end: true },
];

export function Shell() {
  const { user, signOut } = useSession();
  const [drawer, setDrawer] = useState(false);
  const location = useLocation();

  useEffect(() => setDrawer(false), [location.pathname]);

  return (
    <div className="flex h-full">
      <aside className="hidden w-[232px] shrink-0 flex-col border-r border-border bg-surface lg:flex">
        <SidebarContent used={user?.used_bytes ?? 0} quota={user?.quota_bytes ?? 0} />
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
          <aside className="rise absolute left-0 top-0 flex h-full w-[264px] flex-col border-r border-border bg-surface">
            <SidebarContent used={user?.used_bytes ?? 0} quota={user?.quota_bytes ?? 0} onClose={() => setDrawer(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <Header onOpenDrawer={() => setDrawer(true)} onSignOut={signOut} />
        <main className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>

      <DropZone />
      <UploadPanel />
    </div>
  );
}

function SidebarContent({ used, quota, onClose }: { used: number; quota: number; onClose?: () => void }) {
  const unlimited = quota < 0;
  const pct = unlimited || quota === 0 ? 0 : Math.min(100, (used / quota) * 100);

  return (
    <>
      <div className="flex items-center justify-between px-5 py-4">
        <Link to="/" className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-accent text-[15px] font-bold text-white">
            B
          </span>
          <span className="text-[15px] font-semibold tracking-tight">ByteBox</span>
        </Link>
        {onClose && (
          <IconButton label="Close menu" onClick={onClose}>
            <X size={18} />
          </IconButton>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3">
        {nav.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `mb-0.5 flex items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium transition-colors ${
                isActive ? "bg-accent-soft text-accent" : "text-text-muted hover:bg-surface-2 hover:text-text"
              }`
            }
          >
            <Icon size={17} />
            {label}
          </NavLink>
        ))}
      </nav>

      <div className="border-t border-border p-4">
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-[12px] font-medium text-text-muted">Storage</span>
          <span className="tnum text-[12px] text-text-faint">{unlimited ? "Unlimited" : `${Math.round(pct)}%`}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div
            className="h-full rounded-full transition-[width] duration-500"
            style={{ width: `${unlimited ? 4 : pct}%`, background: pct > 90 ? "var(--color-danger)" : "var(--color-accent)" }}
          />
        </div>
        <p className="tnum mt-2 text-[12px] text-text-muted">
          {formatBytes(used)} of {unlimited ? "Unlimited" : formatBytes(quota)}
        </p>
        <NavLink
          to="/settings"
          className="mt-3 flex items-center gap-2 rounded-[10px] px-1 py-1.5 text-[13px] text-text-muted transition-colors hover:text-text"
        >
          <Settings size={15} />
          Settings
        </NavLink>
      </div>
    </>
  );
}

function Header({ onOpenDrawer, onSignOut }: { onOpenDrawer: () => void; onSignOut: () => void }) {
  const { user } = useSession();
  const navigate = useNavigate();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [q, setQ] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const { current } = useUploadTarget();

  const { data: unread } = useQuery({
    queryKey: ["notifications", "unread"],
    queryFn: api.unreadCount,
    refetchInterval: 60_000,
  });

  // "/" focuses search the way every file manager does, but not while the user
  // is already typing into something.
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (e.key === "/" && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const items: MenuItem[] = [
    { label: "Settings", icon: <Settings size={15} />, onSelect: () => navigate("/settings") },
    { label: "Sign out", icon: <LogOut size={15} />, onSelect: onSignOut, danger: true, separatorBefore: true },
  ];

  const pick = (input: HTMLInputElement | null) => input?.click();

  const onPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length) uploadQueue.add(files, current());
    e.target.value = "";
  };

  return (
    <header className="sticky top-0 z-30 flex items-center gap-2 border-b border-border bg-surface/90 px-3 py-2.5 backdrop-blur sm:px-5">
      <IconButton label="Open menu" className="lg:hidden" onClick={onOpenDrawer}>
        <MenuIcon size={20} />
      </IconButton>

      <form
        className="relative min-w-0 flex-1 sm:max-w-md"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
        }}
      >
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-faint" />
        <input
          ref={searchRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search your files"
          className="w-full rounded-[10px] border border-border bg-surface-2 py-2 pl-9 pr-3 text-sm outline-none transition-colors placeholder:text-text-faint focus:border-accent focus:bg-surface focus:ring-2 focus:ring-accent/15"
        />
      </form>

      <div className="ml-auto flex items-center gap-1">
        <input ref={fileInput} type="file" multiple hidden onChange={onPicked} />
        <input
          ref={folderInput}
          type="file"
          hidden
          onChange={onPicked}
          // Not in the TS DOM lib, but every browser we target supports it.
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        />

        <Button variant="primary" className="hidden sm:inline-flex" onClick={() => pick(fileInput.current)}>
          <Upload size={16} />
          Upload
        </Button>
        <IconButton label="Upload" className="sm:hidden" onClick={() => pick(fileInput.current)}>
          <Upload size={19} />
        </IconButton>
        <IconButton label="Upload a folder" className="hidden md:inline-flex" onClick={() => pick(folderInput.current)}>
          <Files size={19} />
        </IconButton>

        <IconButton label="Notifications" onClick={() => navigate("/notifications")} className="relative">
          <Bell size={19} />
          {!!unread && (
            <span className="tnum absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </IconButton>

        <button
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMenu({ x: r.right - 200, y: r.bottom + 6 });
          }}
          className="ml-1 flex h-9 w-9 items-center justify-center rounded-full bg-accent-soft text-[13px] font-semibold text-accent"
          aria-label="Account"
        >
          {initials(user?.display_name || user?.username || user?.email || "?")}
        </button>
      </div>

      {menu && <Menu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </header>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/[\s@._-]+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts[1]?.[0] ?? "")).toUpperCase();
}
