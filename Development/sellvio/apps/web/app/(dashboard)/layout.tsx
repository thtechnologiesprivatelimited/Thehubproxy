"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getApiUrl } from "@/lib/api";
import {
  LayoutDashboard,
  ShoppingCart,
  Package,
  Warehouse,
  Truck,
  RotateCcw,
  AlertTriangle,
  CreditCard,
  BarChart3,
  PlugZap,
  Settings,
  Crown,
  ClipboardList,
  FileText,
  Users,
  Menu,
  X,
  Bell,
  Search,
  LogOut,
  Loader2,
  Clock,
  Eye,
  Video,
  ScanLine,
  ShieldAlert,
} from "lucide-react";
import { useState, useEffect, useCallback, useMemo } from "react";
import { useSession, signOut } from "@/lib/auth-client";
import { CommandPalette } from "@/components/command-palette";
import { ToastContainer } from "@/components/toast-container";
import { QueryProvider } from "@/components/query-provider";
import { usePermissions, type Permission } from "@/lib/permissions";

const API_URL = getApiUrl();

const navGroup1 = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/orders", label: "Orders", icon: ShoppingCart, badgeColor: "bg-red", badgeKey: "orders" as const, requiredPermission: "orders.view" as Permission },
  { href: "/products", label: "Products", icon: Package, requiredPermission: "products.view" as Permission },
  { href: "/inventory", label: "Inventory", icon: Warehouse, requiredPermission: "inventory.view" as Permission },
  { href: "/scan", label: "Scan", icon: ScanLine, requiredPermission: "inventory.view" as Permission },
];

const navGroup2 = [
  { href: "/pick", label: "Pick List", icon: ClipboardList, requiredPermission: "orders.view" as Permission },
  { href: "/shipping", label: "Shipping", icon: Truck, requiredPermission: "shipping.view" as Permission },
  { href: "/returns", label: "Returns", icon: RotateCcw, requiredPermission: "returns.view" as Permission },
  { href: "/ndr", label: "NDR", icon: AlertTriangle },
  { href: "/cod", label: "COD Risk", icon: ShieldAlert, requiredPermission: "orders.view" as Permission },
  { href: "/capture", label: "Packing Videos", icon: Video },
];

const navGroup3 = [
  { href: "/purchase-orders", label: "Purchase Orders", icon: ClipboardList },
  { href: "/vendors", label: "Vendors", icon: Users },
  { href: "/invoices", label: "Invoices", icon: FileText, requiredPermission: "orders.view" as Permission },
  { href: "/payments", label: "Payments", icon: CreditCard, requiredPermission: "payments.view" as Permission },
  { href: "/analytics", label: "Reports", icon: BarChart3, requiredPermission: "analytics.view" as Permission },
  { href: "/channels", label: "Channels", icon: PlugZap, requiredPermission: "channels.view" as Permission },
  { href: "/activity", label: "Activity Log", icon: FileText },
  { href: "/billing", label: "Billing", icon: Crown, requiredPermission: "billing.view" as Permission },
  { href: "/settings", label: "Settings", icon: Settings, requiredPermission: "settings.view" as Permission },
];

type NavItem = {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  badge?: number;
  badgeColor?: string;
  badgeKey?: "orders";
  requiredPermission?: Permission;
};

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session, isPending } = useSession();
  const { hasPermission, role } = usePermissions();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [pendingOrderCount, setPendingOrderCount] = useState(0);
  const [activeChannels, setActiveChannels] = useState(0);
  const [planInfo, setPlanInfo] = useState<{ name: string; current: number; limit: number } | null>(null);
  const [tenantActive, setTenantActive] = useState<boolean | null>(null);

  const filterNavItems = useCallback(
    (items: NavItem[]) =>
      items.filter(
        (item) =>
          // A packer gets Orders and nothing else. Several nav entries carry no
          // required permission at all, so permission filtering alone would
          // still leave them the dashboard, vendors and the activity log.
          (role !== "packer" || item.href === "/orders") &&
          (!item.requiredPermission || hasPermission(item.requiredPermission))
      ),
    [hasPermission, role]
  );

  const filteredNavGroup1 = useMemo(() => filterNavItems(navGroup1), [filterNavItems]);
  const filteredNavGroup2 = useMemo(() => filterNavItems(navGroup2), [filterNavItems]);
  const filteredNavGroup3 = useMemo(() => filterNavItems(navGroup3), [filterNavItems]);

  // Global keyboard shortcut for command palette
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (!session?.user) return;

    const params = new URLSearchParams();
    params.set("input", JSON.stringify({}));

    // Check if tenant is active (approved by admin) or user is super admin
    fetch(`${API_URL}/api/trpc/auth.me?${params}`, { credentials: "include" })
      .then(r => r.json())
      .then(d => {
        const data = d.result?.data?.json || d.result?.data;
        const tenant = data?.tenant;
        const user = data?.user;
        const isSuperAdmin = user?.isSuperAdmin === true;
        setTenantActive(isSuperAdmin || (tenant?.isActive ?? false));
      })
      .catch(() => setTenantActive(false));

    // Fetch pending order count
    fetch(`${API_URL}/api/trpc/orders.stats?${params}`, { credentials: "include" })
      .then(r => r.json())
      .then(d => {
        const statsData = d.result?.data?.json || d.result?.data;
        if (statsData) setPendingOrderCount(statsData.pendingOrders);
      })
      .catch(() => {});

    // Fetch active channel count
    fetch(`${API_URL}/api/trpc/channels.activeCount?${params}`, { credentials: "include" })
      .then(r => r.json())
      .then(d => {
        const chData = d.result?.data?.json ?? d.result?.data;
        if (chData !== undefined) setActiveChannels(chData);
      })
      .catch(() => {});

    // Fetch current plan
    fetch(`${API_URL}/api/trpc/billing.currentPlan?${params}`, { credentials: "include" })
      .then(r => r.json())
      .then(d => {
        const planData = d.result?.data?.json || d.result?.data;
        if (planData?.name) {
          setPlanInfo(planData);
        } else {
          setPlanInfo({ name: "Free", current: 0, limit: 200 });
        }
      })
      .catch(() => {
        setPlanInfo({ name: "Free", current: 0, limit: 200 });
      });
  }, [session]);

  // "View as seller" banner: a super admin scoped into a seller's account
  const [viewingAs, setViewingAs] = useState<string | null>(null);
  useEffect(() => {
    const m = document.cookie.match(/(?:^|;\s*)sellvio_view_as_name=([^;]*)/);
    setViewingAs(m ? decodeURIComponent(m[1]!) : null);
  }, [pathname]);

  if (isPending) {
    return (
      <div className="flex h-screen items-center justify-center" style={{ background: "#f9fafb" }}>
        <Loader2 className="h-5 w-5 animate-spin text-text4" />
      </div>
    );
  }

  if (!session?.user) {
    router.replace("/login");
    return (
      <div className="flex h-screen items-center justify-center" style={{ background: "#f9fafb" }}>
        <Loader2 className="h-5 w-5 animate-spin text-text4" />
      </div>
    );
  }

  // Show pending approval screen for inactive tenants (skip for super admins)
  if (tenantActive === false && !(session.user as any).isSuperAdmin) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-md text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-accent-bg">
            <Clock className="h-7 w-7 text-primary" />
          </div>
          <h1 className="mt-6 text-xl font-semibold text-foreground">Account Pending Approval</h1>
          <p className="mt-3 text-sm text-muted-foreground leading-relaxed">
            Your account has been created successfully. Our team will review and activate it shortly.
            You&apos;ll receive a notification once approved.
          </p>
          <div className="mt-6 rounded-lg border border-border bg-card p-4 text-left">
            <p className="text-xs font-medium text-text3">Registered as</p>
            <p className="mt-1 text-sm font-semibold text-foreground">{session.user.name}</p>
            <p className="text-xs text-text4">{session.user.email}</p>
          </div>
          <button
            onClick={async () => { await signOut(); router.replace("/"); }}
            className="mt-6 flex h-10 w-full items-center justify-center rounded-lg border border-border text-sm font-medium text-foreground hover:bg-muted"
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  const exitViewAs = () => {
    document.cookie = "sellvio_view_as=; path=/; max-age=0";
    document.cookie = "sellvio_view_as_name=; path=/; max-age=0";
    window.location.href = "/admin/sellers";
  };

  const handleSignOut = async () => {
    await signOut();
    router.replace("/login");
  };

  const pageTitle = pathname === "/" ? "Dashboard" : pathname.split("/")[1]?.replace(/^\w/, c => c.toUpperCase()) || "Dashboard";

  const renderNavItem = (item: NavItem) => {
    const isActive = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={() => setSidebarOpen(false)}
        className={`flex items-center gap-2 rounded-md px-2 py-2 text-xs font-medium transition-all duration-100 ${
          isActive
            ? "border-l-[3px] border-primary bg-accent-bg pl-[7px] font-semibold text-primary"
            : "text-text3 hover:bg-background hover:text-foreground"
        }`}
      >
        <item.icon className="h-4 w-4 shrink-0" />
        {item.label}
        {item.badgeKey === "orders" && pendingOrderCount > 0 ? (
          <span className={`ml-auto rounded px-1 text-[10px] font-bold leading-4 text-primary-foreground ${item.badgeColor}`}>
            {pendingOrderCount}
          </span>
        ) : null}
      </Link>
    );
  };

  return (
    <QueryProvider>
    {viewingAs && (
      <div className="flex items-center justify-center gap-3 bg-amber-500 px-4 py-1.5 text-[11px] font-semibold text-amber-950">
        <Eye className="h-3.5 w-3.5" />
        Viewing as {viewingAs} — actions are logged against your admin account
        <button
          onClick={exitViewAs}
          className="rounded bg-amber-950/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide hover:bg-amber-950/25"
        >
          Exit
        </button>
      </div>
    )}
    <div className={`grid overflow-hidden max-md:grid-cols-[1fr] md:grid-cols-[192px_1fr] ${viewingAs ? "h-[calc(100vh-28px)]" : "h-screen"}`}>
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[192px] flex-col border-r border-border bg-card transition-transform duration-200 md:static md:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "max-md:-translate-x-full"
        }`}
      >
        {/* Logo */}
        <div className="flex items-center gap-2 px-3.5 py-3.5">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-primary">
            <span className="text-xs font-extrabold text-primary-foreground">S</span>
          </div>
          <span className="text-sm font-bold tracking-[-0.3px] text-foreground">Sellvio</span>
          <button
            onClick={() => setSidebarOpen(false)}
            className="ml-auto md:hidden"
          >
            <X className="h-4 w-4 text-text3" />
          </button>
        </div>

        {/* Nav */}
        <nav className="flex-1 space-y-px overflow-y-auto px-1.5 py-0.5">
          {filteredNavGroup1.map(renderNavItem)}
          {filteredNavGroup2.length > 0 && <div className="mx-2.5 my-1 h-px bg-border" />}
          {filteredNavGroup2.map(renderNavItem)}
          {filteredNavGroup3.length > 0 && <div className="mx-2.5 my-1 h-px bg-border" />}
          {filteredNavGroup3.map(renderNavItem)}
        </nav>

        {/* Footer */}
        <div className="border-t border-border px-4 py-2">
          <div className="text-xs font-semibold text-foreground">{session.user.name || "My Store"}</div>
          <div className="text-[10px] text-text4">
            {planInfo ? `${planInfo.name} Plan \u00B7 ${planInfo.current}/${planInfo.limit} orders` : "Loading..."}
          </div>
        </div>
      </aside>

      {/* Main */}
      <div className="flex flex-col overflow-hidden">
        {/* Topbar */}
        <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border bg-card px-5">
          <button
            onClick={() => setSidebarOpen(true)}
            className="md:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>
          <span className="text-[13px] font-semibold">{pageTitle}</span>
          {activeChannels > 0 ? (
            <div className="flex items-center gap-1 text-[10px] font-medium text-green">
              <span className="block h-[5px] w-[5px] rounded-full bg-green animate-sync-pulse" />
              {activeChannels} channel{activeChannels !== 1 ? "s" : ""} connected
            </div>
          ) : (
            <div className="flex items-center gap-1 text-[10px] font-medium text-text4">
              <span className="block h-[5px] w-[5px] rounded-full bg-text4" />
              No channels
            </div>
          )}
          <div className="flex-1" />
          <Link href="/focus" className="rounded-[5px] border border-accent-border bg-accent-bg px-2.5 py-[3px] text-[10px] font-semibold text-primary transition-all duration-150 hover:bg-primary hover:text-primary-foreground max-md:hidden">
            Focus Mode
          </Link>
          <button
            onClick={() => setCommandPaletteOpen(true)}
            className="relative flex h-7 w-[180px] items-center rounded-md border border-border2 bg-background pl-7 pr-2 text-xs text-text4 hover:border-primary max-md:hidden"
          >
            <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-text4" />
            Search... ⌘K
          </button>
          <button
            onClick={() => router.push("/orders")}
            title={pendingOrderCount > 0 ? `${pendingOrderCount} new orders` : "Orders"}
            className="relative flex h-7 w-7 items-center justify-center rounded-md border border-border2 bg-card text-text3 hover:bg-background"
          >
            <Bell className="h-3.5 w-3.5" />
            {pendingOrderCount > 0 && (
              <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full border-[1.5px] border-card bg-red" />
            )}
          </button>
          <button
            onClick={handleSignOut}
            className="flex h-7 w-7 items-center justify-center rounded-md text-text3 hover:bg-background hover:text-foreground"
            title="Sign out"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </header>

        {/* Content */}
        <main className="flex-1 overflow-y-auto p-4 md:px-6 md:py-4">{children}</main>
      </div>

      {/* Command Palette */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
      />

      {/* Toast notifications */}
      <ToastContainer />
    </div>
    </QueryProvider>
  );
}
