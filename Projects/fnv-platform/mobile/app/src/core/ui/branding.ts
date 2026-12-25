/**
 * FR-TEN-02 white-label: the tenant's brand colour, applied to the app's
 * primary surfaces.
 *
 * The palette in tokens.ts is captured by StyleSheet.create at module load, so
 * it cannot be re-themed after the fact. Rather than refactor 21 files onto a
 * theme context, the brand colour is held here and applied as an INLINE style,
 * which React Native resolves after (and over) the StyleSheet value. Screens
 * that never show brand colour are unaffected.
 */
import { colors } from './tokens';

let brandColor: string = colors.brand;
let businessName: string | null = null;

/** Hex like "#0F6E56"; 3- or 6-digit, with the hash. */
function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v.trim());
}

/** Applies branding from /me. Unknown or malformed values are ignored, so a
 *  tenant with no branding keeps the default palette (TENANT-B stays plain). */
export function applyBranding(branding: unknown): void {
  const b = (branding ?? {}) as Record<string, unknown>;
  brandColor = isHexColor(b.primary_color) ? b.primary_color.trim() : colors.brand;
  businessName = typeof b.business_name === 'string' && b.business_name.trim()
    ? b.business_name.trim()
    : null;
}

export function getBrandColor(): string {
  return brandColor;
}

export function getBusinessName(): string | null {
  return businessName;
}
