import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { BarChart3, Bell, SmartphoneNfc, Users, LogOut } from "lucide-react";
import { auth, BASE } from "../lib/api";

const navItems = [
  { to: "/analytics", label: "Analytics", icon: BarChart3 },
  { to: "/users", label: "Users", icon: Users },
  { to: "/notifications", label: "Notifications", icon: Bell },
  { to: "/force-update", label: "Force Update", icon: SmartphoneNfc },
];

export default function Layout() {
  const navigate = useNavigate();
  const apiHost = (() => {
    try {
      return new URL(BASE).host;
    } catch {
      return BASE;
    }
  })();

  return (
    <div className="flex min-h-full">
      <aside className="flex w-60 shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="flex items-center gap-2 px-5 py-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--color-accent)] text-sm font-bold text-white">
            B
          </div>
          <div>
            <div className="text-sm font-semibold leading-tight">ByteBox</div>
            <div className="text-xs text-[var(--color-text-faint)]">Admin</div>
          </div>
        </div>
        <nav className="flex-1 px-3 py-2">
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `mb-1 flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 text-sm font-medium transition ${
                  isActive
                    ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                    : "text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)]"
                }`
              }
            >
              <Icon size={18} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-[var(--color-border)] px-3 py-3">
          <div className="px-3 pb-2 text-xs text-[var(--color-text-faint)]">{apiHost}</div>
          <button
            onClick={() => {
              auth.clear();
              navigate("/login");
            }}
            className="flex w-full items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 text-sm font-medium text-[var(--color-text-muted)] transition hover:bg-[var(--color-surface-2)]"
          >
            <LogOut size={18} />
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 overflow-auto">
        <div className="mx-auto max-w-5xl px-8 py-8">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
