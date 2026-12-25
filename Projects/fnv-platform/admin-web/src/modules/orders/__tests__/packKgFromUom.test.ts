import { describe, expect, it } from 'vitest'
import { packKgFromUom } from '../packKg'

// Must agree with the server's parser, or the form would prefill a weight the
// backend then recomputes differently.
describe('packKgFromUom', () => {
  it('reads a plain weight', () => {
    expect(packKgFromUom('100gm')).toBe(0.1)
    expect(packKgFromUom('500 g')).toBe(0.5)
    expect(packKgFromUom('5 kg')).toBe(5)
  })

  it('takes the midpoint of a range', () => {
    expect(packKgFromUom('300-350 G')).toBe(0.325)
    expect(packKgFromUom('450 g - 550 g')).toBe(0.5)
  })

  it('finds a weight hidden in brackets', () => {
    expect(packKgFromUom('(500-600) g')).toBe(0.55)
    expect(packKgFromUom('3Units(350-380g)')).toBe(0.365)
  })

  // The whole reason the field turns red: a count says nothing about weight,
  // so the operator has to weigh a pack rather than have one invented.
  it('returns null for a count with no weight', () => {
    expect(packKgFromUom('2 units')).toBeNull()
    expect(packKgFromUom('3 Units')).toBeNull()
    expect(packKgFromUom('1unit')).toBeNull()
    expect(packKgFromUom('')).toBeNull()
  })
})
