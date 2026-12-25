import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { isoDateLocal } from './format'

/**
 * The admin's ONE date filter, shared across every screen.
 *
 * Before this, each page declared its own `useState(today)` and a private
 * `<input type=date>`, so the whole app was pinned to today, each page forgot
 * the choice on navigation, and there was no way to see a range or all-time.
 * This lifts the selection into a single provider mounted in the shell, driven
 * by one control in the top bar, and persisted to localStorage so it survives
 * reloads.
 *
 * A single control has to serve two kinds of screen, so it exposes both shapes:
 *   - `dayParam`  — a single yyyy-mm-dd for day-scoped screens (`?date=`).
 *   - `range`     — {from,to} for range-capable screens, or `null` for all-time.
 * Day-scoped screens can't do all-time without backend work, so they fall back
 * to the most-recent day of the selection (today when all-time is chosen).
 */

export type DateFilterPreset =
  | 'today'
  | 'yesterday'
  | 'tomorrow'
  | '7d'
  | '30d'
  | 'month'
  | 'all'
  | 'custom'

interface StoredFilter {
  preset: DateFilterPreset
  from: string | null
  to: string | null
}

export interface DateFilterValue {
  preset: DateFilterPreset
  /** Range start (yyyy-mm-dd); null only when all-time. */
  from: string | null
  /** Range end (yyyy-mm-dd); null only when all-time. */
  to: string | null
  /** True when no date bound is applied (show everything). */
  isAll: boolean
  /** Human label for the trigger button, e.g. "Today", "1 – 25 Jul", "All time". */
  label: string
  /** `?date=` value for day-scoped screens: the most-recent day of the selection. */
  dayParam: string
  /** {from,to} for range screens; null = omit params = all-time. */
  range: { from: string; to: string } | null
  /** Query params for a range/all-time endpoint: `from=..&to=..`, or '' for all-time. */
  rangeParams: string
  setPreset(p: Exclude<DateFilterPreset, 'custom'>): void
  /** Pick a single specific day. */
  setDay(iso: string): void
  /** Pick an explicit custom range (to defaults to from when blank). */
  setCustomRange(from: string, to: string): void
}

const STORAGE_KEY = 'fnv.dateFilter'

function firstOfMonthISO(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`
}

/** The concrete {from,to} a preset resolves to (relative to today). */
function resolve(preset: Exclude<DateFilterPreset, 'custom'>): StoredFilter {
  switch (preset) {
    case 'today':
      return { preset, from: isoDateLocal(0), to: isoDateLocal(0) }
    case 'yesterday':
      return { preset, from: isoDateLocal(-1), to: isoDateLocal(-1) }
    case 'tomorrow':
      return { preset, from: isoDateLocal(1), to: isoDateLocal(1) }
    case '7d':
      return { preset, from: isoDateLocal(-6), to: isoDateLocal(0) }
    case '30d':
      return { preset, from: isoDateLocal(-29), to: isoDateLocal(0) }
    case 'month':
      return { preset, from: firstOfMonthISO(), to: isoDateLocal(0) }
    case 'all':
      return { preset, from: null, to: null }
  }
}

function loadInitial(): StoredFilter {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as StoredFilter
      if (parsed && typeof parsed.preset === 'string') return parsed
    }
  } catch {
    /* corrupt/unavailable storage — fall through to default */
  }
  return resolve('today')
}

function shortDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

function labelFor(f: StoredFilter): string {
  switch (f.preset) {
    case 'today':
      return 'Today'
    case 'yesterday':
      return 'Yesterday'
    case 'tomorrow':
      return 'Tomorrow'
    case '7d':
      return 'Last 7 days'
    case '30d':
      return 'Last 30 days'
    case 'month':
      return 'This month'
    case 'all':
      return 'All time'
    case 'custom':
      if (f.from && f.to && f.from === f.to) return shortDate(f.from)
      if (f.from && f.to) return `${shortDate(f.from)} – ${shortDate(f.to)}`
      return 'Custom'
  }
}

const DateFilterContext = createContext<DateFilterValue | null>(null)

export function DateFilterProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StoredFilter>(loadInitial)

  const persist = useCallback((next: StoredFilter) => {
    setState(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      /* ignore storage failures — in-memory state still updates */
    }
  }, [])

  const value = useMemo<DateFilterValue>(() => {
    const isAll = state.from === null && state.to === null
    // Anchor day for day-scoped screens: most-recent day of the selection.
    const dayParam = state.to ?? isoDateLocal(0)
    return {
      preset: state.preset,
      from: state.from,
      to: state.to,
      isAll,
      label: labelFor(state),
      dayParam,
      range: isAll ? null : { from: state.from!, to: state.to! },
      rangeParams: isAll ? '' : `from=${state.from}&to=${state.to}`,
      setPreset: (p) => persist(resolve(p)),
      setDay: (iso) => persist({ preset: 'custom', from: iso, to: iso }),
      setCustomRange: (from, to) => persist({ preset: 'custom', from, to: to || from }),
    }
  }, [state, persist])

  return <DateFilterContext.Provider value={value}>{children}</DateFilterContext.Provider>
}

export function useDateFilter(): DateFilterValue {
  const value = useContext(DateFilterContext)
  if (!value) throw new Error('useDateFilter must be used within a DateFilterProvider')
  return value
}
