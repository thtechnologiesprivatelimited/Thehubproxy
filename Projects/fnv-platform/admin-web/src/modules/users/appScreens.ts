/**
 * Screen → permission bundles for the role builder.
 *
 * A role is authored as "which app screens, at what level"; this table is the
 * single place that turns that into the module×level map the backend enforces.
 * Nothing else derives screen access — the phone already picks its tiles from
 * the permissions (src/features/registry.ts in the mobile app), so a role built
 * here and the tiles it produces cannot drift apart.
 *
 * The grants are taken from the route manifest, not guessed. Two traps they
 * encode:
 *   - the packing BOARD and worker list need PCK:full, not write — a role at
 *     PCK:write would see the Board tab and 403 on every call.
 *   - a screen needs more than its own module: Purchases is unusable without
 *     ITM and VND read (item search, vendor picker).
 */

import type { RolePermissionLevel } from '../../lib/apiTypes'

export const MODULE_CODES = [
  'ITM', 'CHN', 'VND', 'IND', 'PUR', 'STK', 'GRD', 'CRT', 'PCK',
  'BAR', 'SEG', 'DSP', 'RTV', 'INV', 'ANL', 'USR', 'TEN', 'CRM',
]

export const LEVELS: RolePermissionLevel[] = ['none', 'read', 'write_own', 'write', 'full']

const RANK: Record<RolePermissionLevel, number> = {
  none: 0, read: 1, write_own: 2, write: 3, full: 4,
}

export function atLeast(have: RolePermissionLevel | undefined, need: RolePermissionLevel): boolean {
  return RANK[have ?? 'none'] >= RANK[need]
}

type Grants = Record<string, RolePermissionLevel>

export interface ScreenOption {
  value: string
  label: string
  /** Plain-language description for someone who does not know the module codes. */
  description: string
  grants: Grants
}

export interface AppScreen {
  key: string
  label: string
  hint: string
  /** Highest access first — screensFromPermissions picks the first that fits. */
  options: ScreenOption[]
}

export const APP_SCREENS: AppScreen[] = [
  {
    key: 'purchases',
    label: 'Purchases',
    hint: "Today's buying list, mandi purchases, vendor rates",
    options: [
      {
        value: 'full',
        label: 'Full',
        description: 'Buy from any vendor and finalise rates',
        grants: { PUR: 'write', ITM: 'read', VND: 'read', ANL: 'read' },
      },
    ],
  },
  {
    key: 'stockIn',
    label: 'Stock-In',
    hint: 'Receive purchased goods into the warehouse',
    options: [
      {
        value: 'full',
        label: 'Full',
        description: 'Weigh in and confirm deliveries',
        grants: { STK: 'write', PUR: 'read' },
      },
    ],
  },
  {
    key: 'stockCount',
    label: 'Stock count',
    hint: 'Physical count against system stock',
    options: [
      {
        value: 'full',
        label: 'Full',
        description: 'Record counts and book the variance',
        grants: { STK: 'write' },
      },
    ],
  },
  {
    key: 'grading',
    label: 'Grading',
    hint: 'Split a lot into A / B / reject with video proof',
    options: [
      {
        value: 'full',
        label: 'Full',
        description: 'Grade lots and record wastage',
        grants: { GRD: 'write', STK: 'read' },
      },
    ],
  },
  {
    key: 'packing',
    label: 'Packing',
    hint: 'Work orders, packing, the live board',
    options: [
      {
        value: 'full',
        label: 'Full',
        description: 'See the board and create work orders for everyone',
        // Board and worker list are PCK:full routes — write is not enough.
        grants: { PCK: 'full', ITM: 'read', CHN: 'read' },
      },
      {
        value: 'own',
        label: 'Own work only',
        description: 'Only their own work orders, no board',
        grants: { PCK: 'write_own', ITM: 'read' },
      },
    ],
  },
  {
    key: 'seg',
    label: 'Segregation',
    hint: 'Store-wise split of what was packed',
    options: [
      {
        value: 'full',
        label: 'Full',
        description: 'Confirm lines and mark a store complete',
        grants: { SEG: 'write' },
      },
      {
        value: 'view',
        label: 'View only',
        description: 'Can look, cannot confirm or complete',
        grants: { SEG: 'read' },
      },
    ],
  },
  {
    key: 'dispatch',
    label: 'Dispatch',
    hint: 'Trips, send-off, store receiving',
    options: [
      {
        value: 'full',
        label: 'Full',
        description: 'Create trips and send vehicles off',
        grants: { DSP: 'write', RTV: 'write', CRT: 'write', SEG: 'read' },
      },
      {
        value: 'own',
        label: 'Own trips only',
        description: 'A driver: runs their own trips, cannot create or send off',
        grants: { DSP: 'write_own', RTV: 'write_own', CRT: 'write', SEG: 'read' },
      },
    ],
  },
  {
    key: 'crateReturns',
    label: 'Crate Returns',
    hint: 'Crates and boxes back from stores and vendors',
    options: [
      {
        value: 'full',
        label: 'Full',
        description: 'Record returns on both sides',
        grants: { CRT: 'write' },
      },
    ],
  },
]

/** Screen key → chosen option value ('none' when the role does not get it). */
export type ScreenSelection = Record<string, string>

export function emptySelection(): ScreenSelection {
  const out: ScreenSelection = {}
  for (const screen of APP_SCREENS) out[screen.key] = 'none'
  return out
}

/** Union of every selected screen's grants, taking the highest level per module. */
export function permissionsForScreens(selection: ScreenSelection): Record<string, RolePermissionLevel> {
  const out: Record<string, RolePermissionLevel> = {}
  for (const screen of APP_SCREENS) {
    const chosen = screen.options.find((o) => o.value === selection[screen.key])
    if (!chosen) continue
    for (const [module, level] of Object.entries(chosen.grants)) {
      if (RANK[level] > RANK[out[module] ?? 'none']) out[module] = level
    }
  }
  return out
}

/**
 * Best-fit reverse mapping, for showing what an existing role sees and for
 * pre-filling the edit form. A screen resolves to its highest option whose
 * every module requirement is met.
 */
export function screensFromPermissions(
  permissions: Record<string, RolePermissionLevel>,
): ScreenSelection {
  const out = emptySelection()
  for (const screen of APP_SCREENS) {
    const fit = screen.options.find((option) =>
      Object.entries(option.grants).every(([module, level]) => atLeast(permissions[module], level)),
    )
    if (fit) out[screen.key] = fit.value
  }
  return out
}

/**
 * True when a permission map is exactly what its screens would produce. False
 * means the role carries permissions no screen accounts for (admin-only
 * modules like USR/TEN, or a hand-tuned grid) — the editor opens in advanced
 * mode rather than silently discarding them on save.
 */
export function mapsCleanlyToScreens(
  permissions: Record<string, RolePermissionLevel>,
): boolean {
  const derived = permissionsForScreens(screensFromPermissions(permissions))
  const granted = Object.entries(permissions).filter(([, level]) => level !== 'none')
  if (granted.length !== Object.keys(derived).length) return false
  return granted.every(([module, level]) => derived[module] === level)
}

/** Human summary of the screens a role can open, e.g. "Dispatch (own trips)". */
export function describeScreens(permissions: Record<string, RolePermissionLevel>): string[] {
  const selection = screensFromPermissions(permissions)
  return APP_SCREENS.flatMap((screen) => {
    const chosen = screen.options.find((o) => o.value === selection[screen.key])
    if (!chosen) return []
    return [chosen.value === 'full' ? screen.label : `${screen.label} (${chosen.label.toLowerCase()})`]
  })
}
