import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, typography } from './tokens';

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export interface StatusChipProps {
  label: string;
  tone?: StatusTone;
  testID?: string;
}

const TONE_COLORS: Record<StatusTone, { bg: string; fg: string }> = {
  neutral: { bg: '#E8EBEA', fg: colors.textSecondary },
  success: { bg: colors.brandLight, fg: colors.success },
  warning: { bg: '#F6EBD4', fg: colors.warning },
  danger: { bg: '#F7DFDD', fg: colors.danger },
  info: { bg: '#DFEAF5', fg: colors.info },
};

export function StatusChip({ label, tone = 'neutral', testID }: StatusChipProps) {
  const palette = TONE_COLORS[tone];
  return (
    <View style={[styles.chip, { backgroundColor: palette.bg }]} testID={testID}>
      <Text style={[styles.label, { color: palette.fg }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: 'flex-start',
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  label: {
    fontSize: typography.caption,
    fontWeight: '600',
  },
});
