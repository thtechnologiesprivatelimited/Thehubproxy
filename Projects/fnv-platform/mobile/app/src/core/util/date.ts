/** Local calendar date as YYYY-MM-DD (fulfilment dates follow the local mandi day). */
export function todayISO(): string {
  return isoOf(new Date());
}

/**
 * YYYY-MM-DD `days` away from today, negative for the past. Built by stepping
 * a local Date rather than by arithmetic on the string, so month ends, leap
 * days and DST all fall out correctly.
 */
export function shiftedISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return isoOf(d);
}

function isoOf(d: Date): string {
  const month = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}
