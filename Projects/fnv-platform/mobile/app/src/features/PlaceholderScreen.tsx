import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLanguage } from '../core/i18n/LanguageProvider';
import type { TranslationKey } from '../core/i18n/translations';
import { StatusChip } from '../core/ui/StatusChip';
import { colors, spacing, typography } from '../core/ui/tokens';

/** Shared placeholder body for feature screens until their milestones land. */
export function PlaceholderScreen({ titleKey }: { titleKey: TranslationKey }) {
  const { t } = useLanguage();
  return (
    <View style={styles.container}>
      <Text style={styles.title}>{t(titleKey)}</Text>
      <StatusChip label="Coming soon" tone="info" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.lg,
  },
  title: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
    textAlign: 'center',
  },
});
