import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { colors, radius, spacing, touch, typography } from './tokens';

export interface TileProps {
  label: string;
  /** Simple unicode glyph (geometric shape / arrow) — no icon library. */
  glyph: string;
  onPress: () => void;
  testID?: string;
}

/** Large home-grid tile: glyph on top, label below, generous hit area. */
export function Tile({ label, glyph, onPress, testID }: TileProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
    >
      <Text style={styles.glyph}>{glyph}</Text>
      <Text style={styles.label} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tile: {
    flex: 1,
    minHeight: touch.minTarget * 2.5,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.md,
    gap: spacing.sm,
  },
  pressed: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  glyph: {
    fontSize: typography.display,
    color: colors.brand,
  },
  label: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textPrimary,
    textAlign: 'center',
  },
});
