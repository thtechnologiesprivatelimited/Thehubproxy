import type { ReactNode } from 'react'
import type { RouteObject } from 'react-router-dom'

/**
 * A registerable feature module. Modules are declared once in
 * `src/modules/registry.ts`; the shell derives navigation and routing
 * from that list, and hides modules the current user has no permission
 * for (see `requiredModule`).
 */
export interface ModuleDef {
  /** Stable key, also the folder name under src/modules/. */
  key: string
  /** Sidebar label. */
  title: string
  /** Small inline SVG (16px, stroke: currentColor). */
  icon: ReactNode
  /** Absolute path used for the sidebar NavLink. */
  path: string
  /** Routes mounted as children of the authenticated shell layout. */
  routes: RouteObject[]
  /** Backend module code gating access, e.g. "ITM", "IND", "VND", "ANL". */
  requiredModule: string
}
