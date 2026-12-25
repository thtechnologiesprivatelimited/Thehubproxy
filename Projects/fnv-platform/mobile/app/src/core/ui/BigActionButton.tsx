import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { getBrandColor } from './branding';
import { colors, radius, touch, typography } from './tokens';

export interface BigActionButtonProps {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  testID?: string;
}

/** Full-width primary action button sized for gloved use. */
export function BigActionButton({ label, onPress, disabled, loading, testID }: BigActionButtonProps) {
  const blocked = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!blocked }}
      testID={testID}
      onPress={blocked ? undefined : onPress}
      style={({ pressed }) => [
        styles.button,
        // Inline so the tenant's colour wins over the StyleSheet default.
        !blocked && { backgroundColor: getBrandColor() },
        pressed && !blocked && styles.pressed,
        blocked && styles.disabled,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={colors.textOnBrand} />
      ) : (
        <Text style={styles.label}>{label}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: '100%',
    height: touch.bigButtonHeight,
    borderRadius: radius.md,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    backgroundColor: colors.brandDark,
  },
  disabled: {
    opacity: 0.5,
  },
  label: {
    color: colors.textOnBrand,
    fontSize: typography.bodyLarge,
    fontWeight: '700',
  },
});
