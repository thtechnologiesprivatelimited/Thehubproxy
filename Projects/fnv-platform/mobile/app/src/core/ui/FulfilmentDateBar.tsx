import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { fulfilmentDateLabel, useFulfilmentDate } from '../date/FulfilmentDateProvider';
import { colors, radius, spacing, touch, typography } from './tokens';

/**
 * Day switcher for the operational screens.
 *
 * Deliberately a stepper rather than a calendar: warehouse staff move between
 * adjacent days all shift and almost never jump to an arbitrary date, and the
 * arrows stay usable with gloves on. The label says "Tomorrow" rather than a
 * bare date because that is what the day is called on the floor — the whole
 * reason the screen is not showing today.
 */
export function FulfilmentDateBar() {
  const { date, step, isDefault } = useFulfilmentDate();

  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Previous day"
        onPress={() => step(-1)}
        style={({ pressed }) => [styles.arrow, pressed && styles.pressed]}
        testID="fulfilment-date-prev"
      >
        <Text style={styles.arrowText}>‹</Text>
      </Pressable>

      <View style={styles.middle}>
        <Text style={styles.label} testID="fulfilment-date-label">
          {fulfilmentDateLabel(date)}
        </Text>
        <Text style={styles.sub}>
          {date}
          {isDefault ? '' : ' · tap ›‹ to return'}
        </Text>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Next day"
        onPress={() => step(1)}
        style={({ pressed }) => [styles.arrow, pressed && styles.pressed]}
        testID="fulfilment-date-next"
      >
        <Text style={styles.arrowText}>›</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
  },
  arrow: {
    minWidth: touch.minTarget,
    minHeight: touch.minTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
  arrowText: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.brand,
  },
  middle: { alignItems: 'center', flexShrink: 1 },
  label: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  sub: {
    fontSize: typography.caption,
    color: colors.textSecondary,
  },
});
