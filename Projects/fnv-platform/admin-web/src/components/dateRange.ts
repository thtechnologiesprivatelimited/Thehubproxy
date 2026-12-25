import { isoDateLocal } from '../lib/format'

/**
 * Shared range control for the report screens: Today · 7 days · 15 days ·
 * Custom.
 *
 * Presets are inclusive of today and count backwards, so "7 days" is the last
 * seven days INCLUDING today, not today plus seven. That is what an operator
 * means by "the last week", and getting it wrong quietly shifts every figure
 * on the page by one day.
 *
 * Custom only reveals the two date inputs when it is selected. Showing them
 * permanently invites editing a date while a preset is active, which then
 * disagrees with the highlighted button.
 */

export type RangePreset = 'today' | '7d' | '15d' | 'custom'

export interface DateRange {
  from: string
  to: string
  preset: RangePreset
}

const PRESET_DAYS: Record<Exclude<RangePreset, 'custom'>, number> = {
  today: 1,
  '7d': 7,
  '15d': 15,
}

export const PRESET_LABEL: Record<RangePreset, string> = {
  today: 'Today',
  '7d': '7 days',
  '15d': '15 days',
  custom: 'Custom',
}

/** The range a preset resolves to, ending today. */
export function resolvePreset(preset: Exclude<RangePreset, 'custom'>): DateRange {
  return { from: isoDateLocal(-(PRESET_DAYS[preset] - 1)), to: isoDateLocal(), preset }
}

/** Default for a fresh screen: the last seven days. */
export function defaultRange(): DateRange {
  return resolvePreset('7d')
}
