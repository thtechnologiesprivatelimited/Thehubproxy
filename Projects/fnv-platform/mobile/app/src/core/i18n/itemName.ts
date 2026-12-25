/**
 * Item name for display, in both languages when both exist.
 *
 * The catalogue is imported from marketplace order files, which carry only an
 * English name — `nameHi` comes back as ''. Joining unconditionally with a
 * separator leaves a stranded "Apple Royal Gala · " on every row, so the join
 * only happens when there is genuinely a second name to show.
 */
export function bilingualName(
  row: { nameEn?: string; nameHi?: string | null },
  lang: 'en' | 'hi',
): string {
  const en = (row.nameEn ?? '').trim();
  const hi = (row.nameHi ?? '').trim();
  if (!hi || hi === en) return en;
  if (!en) return hi;
  return lang === 'hi' ? `${hi} · ${en}` : `${en} · ${hi}`;
}
