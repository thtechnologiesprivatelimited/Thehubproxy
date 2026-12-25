import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, touch, typography } from './tokens';

export interface StepperProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  testID?: string;
}

/**
 * The number a stepper should display and count from.
 *
 * A stepper must always show a number. React renders null and undefined as
 * nothing, so a missing value drew a blank gap between the buttons that read as
 * "no count yet" rather than as a fault — and the arithmetic silently recovered
 * on the first tap (`null + 1 === 1`), which erased the evidence. Anything that
 * is not a real number counts as the floor, so what is on screen is always what
 * is held.
 *
 * Exported so it can be tested without a renderer, following listState.ts.
 */
export function stepperValue(value: number, min: number): number {
  return Number.isFinite(value) ? value : min;
}

/** Integer stepper with big +/- targets (crate counts etc.). */
export function Stepper({ label, value, onChange, min = 0, testID }: StepperProps) {
  const safe = stepperValue(value, min);
  const decrement = () => onChange(Math.max(min, safe - 1));
  const increment = () => onChange(safe + 1);
  return (
    <View style={styles.wrap} testID={testID}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label} -`}
          onPress={decrement}
          style={({ pressed }) => [styles.button, pressed && styles.pressed]}
          testID={testID ? `${testID}-minus` : undefined}
        >
          <Text style={styles.buttonText}>−</Text>
        </Pressable>
        <Text style={styles.value} testID={testID ? `${testID}-value` : undefined}>
          {safe}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label} +`}
          onPress={increment}
          style={({ pressed }) => [styles.button, pressed && styles.pressed]}
          testID={testID ? `${testID}-plus` : undefined}
        >
          <Text style={styles.buttonText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: spacing.xs,
  },
  label: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  button: {
    width: touch.minTarget,
    height: touch.minTarget,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  buttonText: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.brand,
  },
  value: {
    minWidth: touch.minTarget,
    textAlign: 'center',
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
});
