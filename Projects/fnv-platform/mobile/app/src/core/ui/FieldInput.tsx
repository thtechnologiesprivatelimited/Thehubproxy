import React from 'react';
import { KeyboardTypeOptions, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, touch, typography } from './tokens';

export interface FieldInputProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  keyboardType?: KeyboardTypeOptions;
  placeholder?: string;
  autoFocus?: boolean;
  testID?: string;
}

/** Labelled text input sized for gloved mandi use. */
export function FieldInput({
  label,
  value,
  onChangeText,
  keyboardType,
  placeholder,
  autoFocus,
  testID,
}: FieldInputProps) {
  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        placeholder={placeholder}
        placeholderTextColor={colors.textSecondary}
        autoFocus={autoFocus}
        autoCapitalize="none"
        testID={testID}
      />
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
  input: {
    minHeight: touch.minTarget,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    fontSize: typography.bodyLarge,
    color: colors.textPrimary,
  },
});
