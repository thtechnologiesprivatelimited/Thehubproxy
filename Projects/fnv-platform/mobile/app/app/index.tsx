import { Redirect, useRouter } from 'expo-router';
import Constants from 'expo-constants';
import React from 'react';
import { ActivityIndicator, FlatList, Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../src/core/auth/AuthContext';
import { useLanguage } from '../src/core/i18n/LanguageProvider';
import type { TranslationKey } from '../src/core/i18n/translations';
import { Tile } from '../src/core/ui/Tile';
import { colors, spacing, touch, typography } from '../src/core/ui/tokens';
import { featuresFor } from '../src/features/registry';
import DaySummary from '../src/features/home/DaySummary';
import PrinterSettingsForm from '../src/features/settings/PrinterSettingsForm';

const ROLE_TITLE_KEYS: Record<string, TranslationKey> = {
  supervisor: 'roleSupervisor',
  packer: 'rolePacker',
  driver: 'roleDriver',
  admin: 'roleAdmin',
};

/** Emoji-free unicode glyphs per feature key. */
const FEATURE_GLYPHS: Record<string, string> = {
  purchases: '⬢',
  stockIn: '▼',
  grading: '◈',
  packing: '▣',
  seg: '⬓',
  dispatch: '▶',
  crateReturns: '↺',
};

export default function HomeScreen() {
  const { status, user, logout } = useAuth();
  const { t, lang, toggle } = useLanguage();
  const router = useRouter();
  const [showPrinter, setShowPrinter] = React.useState(false);

  if (status === 'loading') {
    return (
      <View style={styles.splash}>
        <ActivityIndicator size="large" color={colors.brand} />
      </View>
    );
  }
  if (status === 'unauthenticated' || !user) {
    return <Redirect href="/login" />;
  }

  // versionCode on Android, buildNumber on iOS — the number that actually
  // distinguishes two APKs with the same marketing version.
  const buildNumber =
    Constants.expoConfig?.android?.versionCode ?? Constants.expoConfig?.ios?.buildNumber ?? '?';

  const features = featuresFor(user);
  const canPrint = (user.permissions.BAR ?? 'none') !== 'none';
  const roleKey = ROLE_TITLE_KEYS[user.role];

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.appTitle}>{t('appTitle')}</Text>
          <Text style={styles.role}>
            {user.name} · {roleKey ? t(roleKey) : user.role}
          </Text>
          {/*
            Which build am I running? Without this the only way to tell an old
            APK from a new one is to hunt for a feature that should be there —
            and a stale CDN copy looks exactly like a failed deploy.
          */}
          <Text style={styles.build} testID="build-stamp">
            v{Constants.expoConfig?.version ?? '?'} ({buildNumber}) ·{' '}
            {(process.env.EXPO_PUBLIC_API_BASE ?? 'same-origin').replace(/^https?:\/\//, '')}
          </Text>
        </View>
        <View style={styles.headerActions}>
          {/* One tap to the printer address. It is a per-device setting, and
              living only inside a packed line's print panel meant a phone that
              had never printed had no discoverable way to be pointed at one. */}
          {canPrint ? (
            <Text
              style={styles.headerAction}
              onPress={() => setShowPrinter(true)}
              accessibilityRole="button"
              accessibilityLabel={t('printerSettings')}
              testID="home-printer"
            >
              {/* A glyph, not the words: spelling it out squeezed the header
                  until the app title and build stamp both wrapped. */}
              ⚙
            </Text>
          ) : null}
          <Text style={styles.headerAction} onPress={toggle} accessibilityRole="button">
            {lang === 'en' ? 'हिंदी' : 'English'}
          </Text>
          <Text
            style={styles.headerAction}
            onPress={() => {
              void logout();
            }}
            accessibilityRole="button"
          >
            {t('logout')}
          </Text>
        </View>
      </View>
      <Modal
        visible={showPrinter}
        animationType="slide"
        onRequestClose={() => setShowPrinter(false)}
      >
        <SafeAreaView style={styles.container}>
          <View style={styles.printerSheet}>
            <Text style={styles.appTitle}>{t('printerSettings')}</Text>
            <PrinterSettingsForm />
            <Text
              style={styles.headerAction}
              onPress={() => setShowPrinter(false)}
              accessibilityRole="button"
              testID="home-printer-close"
            >
              {t('done')}
            </Text>
          </View>
        </SafeAreaView>
      </Modal>
      <DaySummary />
      <FlatList
        data={features}
        keyExtractor={(f) => f.key}
        numColumns={2}
        columnWrapperStyle={styles.row}
        contentContainerStyle={styles.grid}
        renderItem={({ item }) => (
          <Tile
            label={t(item.titleKey)}
            glyph={FEATURE_GLYPHS[item.key] ?? '◻'}
            onPress={() => router.push(item.route as never)}
            testID={`tile-${item.key}`}
          />
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  printerSheet: {
    padding: spacing.md,
    gap: spacing.md,
  },
  splash: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerText: {
    flexShrink: 1,
  },
  appTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.brand,
  },
  build: {
    fontSize: typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  role: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  headerAction: {
    color: colors.brand,
    fontSize: typography.body,
    fontWeight: '600',
    padding: spacing.sm,
    minHeight: touch.minTarget,
    textAlignVertical: 'center',
  },
  grid: {
    padding: spacing.md,
    gap: spacing.md,
  },
  row: {
    gap: spacing.md,
  },
});
