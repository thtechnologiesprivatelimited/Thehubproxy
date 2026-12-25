import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../src/core/auth/AuthContext';
import { useLanguage } from '../../src/core/i18n/LanguageProvider';
import { colors, spacing, touch, typography } from '../../src/core/ui/tokens';
import { titleKeyFor } from '../../src/features/registry';
import { FEATURE_SCREENS } from '../../src/features/screens';

export default function FeatureRoute() {
  const { status, user } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();
  const params = useLocalSearchParams<{ key: string }>();
  const key = typeof params.key === 'string' ? params.key : '';

  if (status === 'loading') {
    return <View style={styles.splash} />;
  }
  if (status === 'unauthenticated' || !user) {
    return <Redirect href="/login" />;
  }

  const Screen = FEATURE_SCREENS[key];
  const titleKey = titleKeyFor(user, key);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.back} onPress={() => router.back()} accessibilityRole="button">
          ‹
        </Text>
        <Text style={styles.title}>{titleKey ? t(titleKey) : key}</Text>
      </View>
      {Screen ? (
        <Screen />
      ) : (
        <View style={styles.missing}>
          <Text style={styles.missingText}>Unknown feature: {key}</Text>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    backgroundColor: colors.background,
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  back: {
    color: colors.brand,
    fontSize: typography.display,
    fontWeight: '700',
    minWidth: touch.minTarget,
    minHeight: touch.minTarget,
    textAlign: 'center',
    textAlignVertical: 'center',
  },
  title: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  missing: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  missingText: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
});
