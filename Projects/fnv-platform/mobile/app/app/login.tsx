import { Redirect } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../src/core/auth/AuthContext';
import { useLanguage } from '../src/core/i18n/LanguageProvider';
import { BigActionButton } from '../src/core/ui/BigActionButton';
import { colors, radius, spacing, touch, typography } from '../src/core/ui/tokens';

export default function LoginScreen() {
  const { status, login } = useAuth();
  const { t, lang, toggle } = useLanguage();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === 'loading') {
    return (
      <View style={styles.splash}>
        <ActivityIndicator size="large" color={colors.brand} />
      </View>
    );
  }
  if (status === 'authenticated') {
    return <Redirect href="/" />;
  }

  const onLogin = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await login(phone.trim(), password);
    } catch (e) {
      // Signing in needs the server: it verifies the password and issues the
      // token. Offline that surfaces as a bare "Network request failed", which
      // tells a supervisor in a mandi nothing. Say what is actually wrong, and
      // that the app does work offline once signed in.
      const raw = e instanceof Error ? e.message : '';
      const offline = /network|fetch|timeout|Failed to fetch/i.test(raw);
      // A build pointed at the wrong API host fails EXACTLY like no signal, and
      // "No internet" sends everyone to check the wifi. Name the host it tried,
      // so a bad base URL is one glance away instead of a bundle teardown.
      const host = (process.env.EXPO_PUBLIC_API_BASE ?? 'same-origin').replace(/^https?:\/\//, '');
      setError(offline ? `${t('loginNeedsNetwork')} (${host})` : raw || 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.langToggle} onPress={toggle} accessibilityRole="button">
          {lang === 'en' ? 'हिंदी' : 'English'}
        </Text>
      </View>
      <View style={styles.form}>
        <Text style={styles.title}>{t('appTitle')}</Text>
        <Text style={styles.label}>{t('phone')}</Text>
        <TextInput
          style={styles.input}
          value={phone}
          onChangeText={setPhone}
          keyboardType="phone-pad"
          autoCapitalize="none"
          autoComplete="tel"
          testID="login-phone"
        />
        <Text style={styles.label}>{t('password')}</Text>
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          testID="login-password"
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.buttonWrap}>
          <BigActionButton
            label={t('login')}
            onPress={onLogin}
            loading={submitting}
            disabled={!phone.trim() || !password}
            testID="login-submit"
          />
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
    padding: spacing.lg,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  langToggle: {
    color: colors.brand,
    fontSize: typography.body,
    fontWeight: '600',
    padding: spacing.sm,
    minHeight: touch.minTarget,
    textAlignVertical: 'center',
  },
  form: {
    flex: 1,
    justifyContent: 'center',
    gap: spacing.sm,
  },
  title: {
    fontSize: typography.display,
    fontWeight: '700',
    color: colors.brand,
    textAlign: 'center',
    marginBottom: spacing.xl,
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
    marginBottom: spacing.sm,
  },
  error: {
    color: colors.danger,
    fontSize: typography.body,
  },
  buttonWrap: {
    marginTop: spacing.md,
  },
});
