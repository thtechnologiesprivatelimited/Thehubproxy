import { useEffect } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import { api } from '../lib/api'
import type { TenantBranding } from '../lib/apiTypes'
import { modules } from '../modules/registry'
import { DateFilterProvider } from '../lib/dateFilter'
import { GlobalDateFilter } from './GlobalDateFilter'

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('')
}

export function AppShell() {
  const { user, logout } = useAuth()
  const location = useLocation()

  // White-label: the tenant's brand colour and business name drive the shell.
  // Stored/edited under Settings → Branding; here we consume it.
  const brandingQuery = useQuery({
    queryKey: ['tenant-branding'],
    queryFn: () => api<{ branding: TenantBranding }>('/api/v1/tenant/branding'),
    staleTime: 5 * 60 * 1000,
  })
  const branding = brandingQuery.data?.branding
  const businessName = branding?.business_name?.trim() || 'Nilgiri FnV'

  useEffect(() => {
    const root = document.documentElement
    const color = branding?.primary_color
    if (color && /^#[0-9a-fA-F]{6}$/.test(color)) {
      root.style.setProperty('--brand-primary', color)
      // A translucent tint of the same hue keeps soft backgrounds on-brand.
      root.style.setProperty('--brand-primary-soft', color + '1A')
    } else {
      root.style.removeProperty('--brand-primary')
      root.style.removeProperty('--brand-primary-soft')
    }
  }, [branding?.primary_color])

  if (!user) return null // ProtectedRoute guards; this is a type narrowing aid.

  // Nav is derived from the module registry, filtered by the user's
  // backend module permissions. "none" or missing = hidden.
  const visibleModules = modules.filter((m) => {
    const level = user.permissions[m.requiredModule]
    return level !== undefined && level !== 'none'
  })

  const activeModule =
    visibleModules.find((m) =>
      m.path === '/' ? location.pathname === '/' : location.pathname.startsWith(m.path),
    ) ?? null

  return (
    <DateFilterProvider>
    <div className="shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">{businessName}</span>
        </div>
        <nav aria-label="Modules">
          {visibleModules.map((m) => (
            <NavLink
              key={m.key}
              to={m.path}
              end={m.path === '/'}
              className={({ isActive }) => 'nav-item' + (isActive ? ' active' : '')}
            >
              {m.icon}
              <span>{m.title}</span>
            </NavLink>
          ))}
        </nav>
      </aside>

      <div className="main">
        <header className="topbar">
          <h1 className="topbar-title">{activeModule?.title ?? businessName}</h1>
          <GlobalDateFilter />
          <button
            type="button"
            className="avatar"
            title={`${user.name} — sign out`}
            onClick={logout}
          >
            {initials(user.name)}
          </button>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
    </DateFilterProvider>
  )
}
