/**
 * Warehouse design tokens: gloved hands and glare-prone screens, so large
 * touch targets, big type, and high contrast throughout.
 */
export const colors = {
  brand: '#0F6E56',
  brandDark: '#0A4F3E',
  brandLight: '#E3F2ED',
  background: '#F7F8F7',
  surface: '#FFFFFF',
  textPrimary: '#1A1D1C',
  textSecondary: '#5A625F',
  textOnBrand: '#FFFFFF',
  border: '#D5DBD9',
  danger: '#B3261E',
  warning: '#8A5A00',
  success: '#0F6E56',
  info: '#1B5E9E',
} as const;

export const touch = {
  /** Minimum touch target for any interactive element. */
  minTarget: 48,
  /** Height of primary action buttons. */
  bigButtonHeight: 56,
} as const;

export const typography = {
  body: 16,
  bodyLarge: 18,
  title: 22,
  display: 28,
  caption: 14,
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;
