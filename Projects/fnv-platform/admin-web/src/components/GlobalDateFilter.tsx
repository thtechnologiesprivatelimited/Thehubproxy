import { useEffect, useRef, useState } from 'react'
import { useDateFilter } from '../lib/dateFilter'
import type { DateFilterPreset } from '../lib/dateFilter'

/**
 * The single date control in the top bar. Drives the app-wide DateFilter
 * context, so picking a day / range / all-time here re-scopes every screen at
 * once. Replaces the old cosmetic date chip.
 */

const PRESETS: { key: Exclude<DateFilterPreset, 'custom'>; label: string }[] = [
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'today', label: 'Today' },
  { key: 'tomorrow', label: 'Tomorrow' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'month', label: 'This month' },
  { key: 'all', label: 'All time' },
]

export function GlobalDateFilter() {
  const df = useDateFilter()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDocMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onEsc)
    }
  }, [open])

  return (
    <div className="datefilter" ref={ref}>
      <button
        type="button"
        className="datefilter-trigger"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="true"
        aria-expanded={open}
        title="Filter every screen by date"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="4.5" width="18" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
          <path d="M3 9h18M8 3v3M16 3v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <span className="datefilter-label">{df.label}</span>
        <span className="datefilter-caret" aria-hidden="true">▾</span>
      </button>

      {open && (
        <div className="datefilter-pop" role="menu">
          <div className="datefilter-presets">
            {PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                role="menuitemradio"
                aria-checked={df.preset === p.key}
                className={'datefilter-preset' + (df.preset === p.key ? ' active' : '')}
                onClick={() => {
                  df.setPreset(p.key)
                  setOpen(false)
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="datefilter-divider" />

          <div className="datefilter-custom">
            <label className="datefilter-cf">
              <span>From</span>
              <input
                type="date"
                className="input"
                value={df.from ?? ''}
                max={df.to ?? undefined}
                onChange={(e) => df.setCustomRange(e.target.value, df.to ?? e.target.value)}
              />
            </label>
            <label className="datefilter-cf">
              <span>To</span>
              <input
                type="date"
                className="input"
                value={df.to ?? ''}
                min={df.from ?? undefined}
                onChange={(e) => df.setCustomRange(df.from ?? e.target.value, e.target.value)}
              />
            </label>
          </div>

          <p className="datefilter-hint">
            Applies to every screen. Day-based screens (packing, dispatch, segregation) use the most
            recent day of the range.
          </p>
        </div>
      )}
    </div>
  )
}
