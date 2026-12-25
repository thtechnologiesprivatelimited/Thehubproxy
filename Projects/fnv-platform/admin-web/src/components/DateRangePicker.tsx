import { type DateRange, type RangePreset, PRESET_LABEL, resolvePreset } from './dateRange'

export function DateRangePicker({
  value,
  onChange,
  children,
}: {
  value: DateRange
  onChange: (next: DateRange) => void
  /** Extra toolbar controls (export buttons, sort selectors) sit to the right. */
  children?: React.ReactNode
}) {
  return (
    <div className="toolbar">
      <div className="segmented" role="group" aria-label="Date range">
        {(Object.keys(PRESET_LABEL) as RangePreset[]).map((p) => (
          <button
            key={p}
            type="button"
            className={'segmented-btn' + (value.preset === p ? ' active' : '')}
            aria-pressed={value.preset === p}
            onClick={() =>
              onChange(
                p === 'custom'
                  ? { ...value, preset: 'custom' }
                  : resolvePreset(p as Exclude<RangePreset, 'custom'>),
              )
            }
          >
            {PRESET_LABEL[p]}
          </button>
        ))}
      </div>

      {value.preset === 'custom' && (
        <>
          <label className="field">
            From
            <input
              className="input"
              type="date"
              value={value.from}
              max={value.to}
              onChange={(e) => onChange({ ...value, from: e.target.value, preset: 'custom' })}
              style={{ width: 150 }}
            />
          </label>
          <label className="field">
            To
            <input
              className="input"
              type="date"
              value={value.to}
              min={value.from}
              onChange={(e) => onChange({ ...value, to: e.target.value, preset: 'custom' })}
              style={{ width: 150 }}
            />
          </label>
        </>
      )}

      {value.preset !== 'custom' && (
        <span className="muted" style={{ fontSize: 12 }}>
          {value.from === value.to ? value.from : `${value.from} → ${value.to}`}
        </span>
      )}

      <span className="toolbar-spacer" />
      {children}
    </div>
  )
}
