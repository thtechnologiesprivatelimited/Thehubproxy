import React, { useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, touch, typography } from './tokens';

/**
 * A one-of-many chooser that stays one line however many options there are.
 *
 * Chips were the obvious thing and do not survive contact with a real
 * catalogue: categories come from the data, so the row grows every time
 * somebody adds one, and on a phone that means a horizontal scroll nobody
 * discovers. A closed control that opens a list holds its size at any length.
 *
 * With `allLabel` set, `null` is offered as the "everything" choice and is what
 * the screen starts on. Omit it and the list is exactly the options given: a
 * unit picker has no "all units", and offering one would let a count be entered
 * against no unit at all.
 */
export function DropdownFilter({
  label,
  allLabel,
  value,
  options,
  onChange,
  optionLabel,
  testID,
}: {
  label: string;
  /** Omit for a plain chooser with no "everything" option. */
  allLabel?: string;
  value: string | null;
  options: string[];
  onChange: (next: string | null) => void;
  /** Maps an option value to its display text — for when the value is an id. */
  optionLabel?: (value: string) => string;
  testID?: string;
}) {
  const [open, setOpen] = useState(false);
  const labelOf = (v: string) => (optionLabel ? optionLabel(v) : v);
  const shown = value != null ? labelOf(value) : (allLabel ?? '');

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${shown}`}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.control, pressed && styles.pressed]}
        testID={testID}
      >
        <View style={styles.controlMain}>
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.value} numberOfLines={1}>
            {shown}
          </Text>
        </View>
        <Text style={styles.caret}>▾</Text>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        {/* Tapping outside closes it — on a phone that is the gesture people
            try first, and a filter that traps you is worse than no filter. */}
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            <Text style={styles.sheetTitle}>{label}</Text>
            <FlatList
              data={allLabel ? [null, ...options] : options}
              keyExtractor={(o) => o ?? '__all__'}
              renderItem={({ item }) => {
                const on = value === item;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    onPress={() => {
                      onChange(item);
                      setOpen(false);
                    }}
                    style={({ pressed }) => [styles.option, pressed && styles.pressed]}
                    testID={testID ? `${testID}-${item ?? 'all'}` : undefined}
                  >
                    <Text style={[styles.optionText, on && styles.optionTextOn]}>
                      {item != null ? labelOf(item) : (allLabel ?? '')}
                    </Text>
                    {on ? <Text style={styles.tick}>✓</Text> : null}
                  </Pressable>
                );
              }}
            />
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  control: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: touch.minTarget,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
  },
  controlMain: { flex: 1 },
  pressed: { backgroundColor: colors.brandLight },
  label: { fontSize: typography.caption, color: colors.textSecondary, fontWeight: '600' },
  value: { fontSize: typography.bodyLarge, color: colors.textPrimary, fontWeight: '700' },
  caret: { fontSize: typography.bodyLarge, color: colors.brand },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.background,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    maxHeight: '70%',
  },
  sheetTitle: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.textSecondary,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: touch.minTarget,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  optionText: { fontSize: typography.bodyLarge, color: colors.textPrimary },
  optionTextOn: { fontWeight: '700', color: colors.brand },
  tick: { fontSize: typography.bodyLarge, color: colors.brand, fontWeight: '700' },
});

export default DropdownFilter;
