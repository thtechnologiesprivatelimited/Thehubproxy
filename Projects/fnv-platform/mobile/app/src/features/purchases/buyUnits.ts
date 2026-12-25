/**
 * Anything carrying a base unit and a conversion map: an Item on the buying
 * screen, a StockCurrentRow on the stock screen. Typed structurally so the two
 * screens share one definition of what a unit is worth — the alternative is a
 * second copy that drifts, which this codebase has been bitten by before.
 */
export interface HasUnits {
  baseUom?: string;
  uomConversions?: Record<string, number> | null;
}

/**
 * The units this item can be bought in, in the order they should be offered.
 *
 * The buying list is written in the customer's units — 40 kg of onion, 20
 * pieces of banana — and the vendor sells in theirs. A buyer who can only enter
 * kilos has to convert four sacks in their head while a mandi trader waits,
 * which is where a wrong number comes from.
 *
 * `preferred` is the unit the buyer tapped on the buying list. It leads, so the
 * default answer is the one the list asked for and changing it is a deliberate
 * act.
 */
export function availableUnits(item: HasUnits, preferred?: string | null): string[] {
  const out: string[] = [];
  const add = (u?: string | null) => {
    const v = (u ?? '').trim();
    if (!v) return;
    if (out.some((e) => e.toLowerCase() === v.toLowerCase())) return;
    out.push(v);
  };
  add(preferred);
  add(item.baseUom);
  for (const [unit, factor] of Object.entries(item.uomConversions ?? {})) {
    // A zero or negative factor is not a unit anybody can buy in; offering it
    // would produce a quantity of nothing.
    if (Number(factor) > 0) add(unit);
  }
  return out;
}

/**
 * How much of the item's base unit one `uom` is, or null when nothing says.
 *
 * Null is a real answer, not a failure: a count-ordered buy line is denominated
 * in pieces the item's map cannot weigh, and the purchase is recorded in that
 * unit rather than converted to a weight nobody measured.
 */
export function factorFor(item: HasUnits, uom: string): number | null {
  if (!uom || uom.toLowerCase() === (item.baseUom ?? '').toLowerCase()) return 1;
  for (const [unit, factor] of Object.entries(item.uomConversions ?? {})) {
    if (unit.toLowerCase() === uom.toLowerCase() && Number(factor) > 0) return Number(factor);
  }
  return null;
}
