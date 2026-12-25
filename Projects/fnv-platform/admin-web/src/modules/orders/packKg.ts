/**
 * Kilograms per pack read out of the marketplace's own UOM text, mirroring the
 * server's parser. Returns null when the string carries only a count
 * ("2 units") — which after auto-onboarding is the ONLY reason a row still
 * reaches this page, so that is exactly the field the operator must supply.
 */
export function packKgFromUom(uom: string): number | null {
  const s = uom.replace(/[()[\]]/g, ' ')
  const range = s.match(
    /(\d+(?:\.\d+)?)\s*(?:g|gm|gms|kg|kgs)?\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*(g|gm|gms|kg|kgs)/i,
  )
  if (range) {
    const mid = (Number(range[1]) + Number(range[2])) / 2
    const kg = /^kg/i.test(range[3]) ? mid : mid / 1000
    return kg > 0 ? Math.round(kg * 1000) / 1000 : null
  }
  const one = s.match(/(\d+(?:\.\d+)?)\s*(g|gm|gms|kg|kgs)/i)
  if (!one) return null
  const kg = /^kg/i.test(one[2]) ? Number(one[1]) : Number(one[1]) / 1000
  return kg > 0 ? Math.round(kg * 1000) / 1000 : null
}