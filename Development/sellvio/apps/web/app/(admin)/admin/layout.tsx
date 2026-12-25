"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getApiUrl } from "@/lib/api";
import {
  LayoutDashboard,
  Users,
  Activity,
  LogOut,
  Loader2,
  Menu,
  X,
  ScrollText,
  CreditCard,
  Megaphone,
} from "lucide-react";
import { useState, useEffect } from "react";
import { useSession, signOut } from "@/lib/auth-client";

const API_URL = getApiUrl();

const adminNavItems = [
  { href: "/admin", label: "Overview", icon: LayoutDashboard },
  { href: "/admin/sellers", label: "Sellers", icon: Users },
  { href: "/admin/health", label: "Health", icon: Activity },
  { href: "/admin/announcements", label: "Announcements", icon: Megaphone },
  { href: "/admin/audit", label: "Audit Log", icon: ScrollText },
  { href: "/admin/pricing", label: "Pricing", icon: CreditCard },
  // Features page hidden — all features active on all plans for now
  // Re-enable when Phase 2-4 premium features are built:
  // { href: "/admin/features", label: "Features", icon: ToggleRight },
];

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session, isPending } = useSession();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isSuperAdmin, setIsSuperAdmin] = useState<boolean | null>(null);
  const [checkingAdmin, setCheckingAdmin] = useState(true);

  useEffect(() => {
    if (isPending || !session?.user) return;

    async function checkSuperAdmin() {
      try {
        const params = new URLSearchParams();
        params.set("input", JSON.stringify({}));
        const res = await fetch(`${API_URL}/api/trpc/auth.me?${params}`, {
          credentials: "include",
        });
        const data = await res.json();
        const parsed = data?.result?.data?.json || data?.result?.data;
        setIsSuperAdmin(parsed?.user?.isSuperAdmin === true);
      } catch {
        setIsSuperAdmin(false);
      } finally {
        setCheckingAdmin(false);
      }
    }

    checkSuperAdmin();
  }, [isPending, session]);

  // Loading state while checking auth
  if (isPending || checkingAdmin) {
    return (
      <div className="flex h-screen items-center justify-center bg-muted/30">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  // Not logged in or not super admin
  if (!session?.user || !isSuperAdmin) {
    router.replace("/");
    return (
      <div className="flex h-screen items-center justify-center bg-muted/30">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  const handleSignOut = async () => {
    await signOut();
    router.replace("/login");
  };

  return (
    <div className="flex h-screen bg-muted/30">
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-[#09090b] transition-transform duration-200 lg:static lg:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        {/* Logo */}
        <div className="flex h-16 items-center gap-2 border-b border-white/10 px-6">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-white">
            <span className="text-sm font-bold text-[#09090b]">S</span>
          </div>
          <span className="text-lg font-semibold tracking-tight text-white">
            Sellvio Admin
          </span>
          <button
            onClick={() => setSidebarOpen(false)}
            className="ml-auto lg:hidden"
          >
            <X className="h-5 w-5 text-white/60" />
          </button>
        </div>

        {/* Nav */}
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {adminNavItems.map((item) => {
            const isActive =
              item.href === "/admin"
                ? pathname === "/admin"
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setSidebarOpen(false)}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  isActive
                    ? "border-l-4 border-white bg-white/10 pl-2 text-white"
                    : "text-white/60 hover:bg-white/5 hover:text-white"
                }`}
              >
                <item.icon className="h-[18px] w-[18px] shrink-0" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Admin badge */}
        <div className="border-t border-white/10 p-4">
          <div className="rounded-lg bg-white/5 px-3 py-2.5">
            <p className="text-xs font-medium text-white/80">Super Admin</p>
            <p className="mt-0.5 text-xs text-white/50">
              {session.user.email}
            </p>
          </div>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Top bar */}
        <header className="flex h-16 items-center gap-4 border-b border-border bg-card px-4 lg:px-8">
          <button
            onClick={() => setSidebarOpen(true)}
            className="lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
            Sellvio Admin
          </span>
          <div className="flex-1" />
          <div className="flex items-center gap-3">
            <span className="hidden text-sm text-muted-foreground sm:block">
              {session.user.name}
            </span>
            <button
              onClick={handleSignOut}
              className="flex h-8 items-center gap-2 rounded-md px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        {/* Page content */}
        <main className="flex-1 overflow-y-auto p-4 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
