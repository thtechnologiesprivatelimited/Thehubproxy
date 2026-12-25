/**
 * Turning what a buyer knows into the one factor the item can store.
 *
 * Every conversion is stored against the ITEM'S BASE UNIT — the column is
 * `{unit: factor}`, a star with the base at the centre. That shape is what
 * makes contradictions impossible: with free-form pairs you could save "1 crate
 * = 35 bunch", "1 crate = 17.5 kg" and "1 kg = 3 bunch" and no two of them
 * would agree.
 *
 * But a buyer knows their own pairings — a crate is 35 bunches AND 17.5 kg —
 * so a row records the unit its factor was typed against, and this module
 * converts it back to the base before saving.
 */

export type ConvRow = { unit: string; factor: string; toUnit: string }

/**
 * The one unit vocabulary the item screens offer — for unit conversions AND for
 * the "Bought in" purchase unit on a channel mapping, so the two can never
 * disagree about what a unit is. Every name here must be in the backend's
 * counted whitelist (platform/uom); weights (gram/kg) stay divisible, the rest
 * denominate whole things and must not be split. Weights first (they divide),
 * then counts, then containers.
 */
export const CONVERSION_UNITS = [
  { group: 'Weight', units: ['gram', 'kg'] },
  { group: 'Count', units: ['piece', 'dozen', 'bunch'] },
  { group: 'Container', units: ['punnet', 'tray', 'box', 'crate', 'pack'] },
] as const

export const KNOWN_UNITS: readonly string[] = CONVERSION_UNITS.flatMap((g) => g.units)

export const WEIGHT_UNITS: readonly string[] = ['gram', 'kg']

/**
 * Grams in one of each weight unit.
 *
 * These are physical constants, not item facts: a gram is a thousandth of a
 * kilo for every product there has ever been. Treating them as opaque units —
 * which is what the first version did — meant "1 punnet = 125 gram" was refused
 * on a kg item for want of a "gram" row, even though nothing about that item
 * could have changed the answer.
 */
const GRAMS_PER: Record<string, number> = { gram: 1, kg: 1000 }

export function isWeight(unit: string): boolean {
  return WEIGHT_UNITS.includes(unit.trim().toLowerCase())
}

const eq = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * How many base units one `row.unit` is, or null when nothing can say.
 *
 * Null is a real answer and the important one: it means the figures on screen
 * genuinely do not determine the number. Inventing one would invent stock.
 */
export function toBaseFactor(rows: ReadonlyArray<ConvRow>, row: ConvRow, baseUom: string): number | null {
  const typed = Number(row.factor)
  if (row.factor.trim() === '' || !Number.isFinite(typed) || typed <= 0) return null
  const to = row.toUnit.trim()
  const base = baseUom.trim()
  if (to === '' || eq(to, base)) return typed

  // Weight to weight: fixed, and true of every item.
  if (isWeight(to) && isWeight(base)) {
    return typed * (GRAMS_PER[to.toLowerCase()] / GRAMS_PER[base.toLowerCase()])
  }

  // A row that states `to` directly against the base can bridge. Only a direct
  // row: chaining through another bridged row would let one mistyped factor
  // silently scale everything downstream of it.
  const direct = rows.find(
    (r) => eq(r.unit, to) && (r.toUnit.trim() === '' || eq(r.toUnit, base)),
  )
  const directFactor = direct ? Number(direct.factor) : Number.NaN
  if (Number.isFinite(directFactor) && directFactor > 0) return typed * directFactor

  // `to` is a weight and the base is not. Any weight row on this item anchors
  // ALL weights, because the weights are related to each other by constants:
  // if 1 kg = 8 piece then a gram is 0.008 piece, and no separate "gram" row
  // can add anything. Chaining here is safe for the same reason — the step
  // being chained through is arithmetic, not somebody's typing.
  if (isWeight(to)) {
    const anchor = rows.find(
      (r) => isWeight(r.unit) && (r.toUnit.trim() === '' || eq(r.toUnit, base)),
    )
    const anchorFactor = anchor ? Number(anchor.factor) : Number.NaN
    if (anchor && Number.isFinite(anchorFactor) && anchorFactor > 0) {
      // 1 anchor.unit = anchorFactor base, so one base weighs
      // GRAMS_PER[anchor.unit] / anchorFactor grams.
      const gramsPerBase = GRAMS_PER[anchor.unit.trim().toLowerCase()] / anchorFactor
      return (typed * GRAMS_PER[to.toLowerCase()]) / gramsPerBase
    }
  }

  return null
}

/**
 * Why a row cannot be saved, phrased as the thing to do next.
 *
 * The generic "add a <to> row first" is right but sends people down a path that
 * cannot work when the base is counted and the row is a weight: no "gram" row
 * helps if nothing has said what one piece weighs. Naming the row that DOES
 * resolve it is the difference between a fixable message and a dead end.
 */
export function bridgeProblem(rows: ReadonlyArray<ConvRow>, row: ConvRow, baseUom: string): string {
  const to = row.toUnit.trim()
  const base = baseUom.trim()
  if (isWeight(to) && !isWeight(base)) {
    const hasAnchor = rows.some(
      (r) => isWeight(r.unit) && (r.toUnit.trim() === '' || eq(r.toUnit, base)) && Number(r.factor) > 0,
    )
    if (!hasAnchor) {
      return (
        `nothing yet says what one ${base} weighs, so ${to} cannot be placed. ` +
        `Add a weight row against ${base} first — for example “1 kg = 8 ${base}”, ` +
        `which means one ${base} weighs 125 g.`
      )
    }
  }
  return `nothing says how many ${base} one ${to} is. Add a “${to}” row first.`
}

/**
 * What a conversion row MEANS, in words, including the inverse.
 *
 * The stored direction is "1 <unit> = N <base>", which reads naturally for a
 * container on a weighed item (1 crate = 20 kg) and backwards for a weight on a
 * counted one. Someone who knows an avocado weighs 200 g has to work out that
 * this is "1 kg = 5 piece", and gets it wrong or gives up — which is how an
 * item ends up with no conversion at all.
 */
export function conversionMeaning(unit: string, factorText: string, baseUom: string): string {
  const factor = Number(factorText)
  if (!unit || !baseUom || !Number.isFinite(factor) || factor <= 0) return ''
  const forward = `1 ${unit} = ${factor} ${baseUom}`
  // Only invert weight-per-countable-thing; "1 piece = 0.05 crate" helps nobody.
  if (!WEIGHT_UNITS.includes(unit) || WEIGHT_UNITS.includes(baseUom)) return forward
  const perBase = 1 / factor
  const grams = unit === 'kg' ? perBase * 1000 : perBase
  const pretty =
    unit === 'kg' && grams < 1000
      ? `${Number(grams.toFixed(1))} g`
      : `${Number(perBase.toFixed(4))} ${unit}`
  return `${forward} — so one ${baseUom} weighs about ${pretty}`
}
