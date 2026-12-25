import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { AuthProvider } from '../src/core/auth/AuthContext';
import { FulfilmentDateProvider } from '../src/core/date/FulfilmentDateProvider';
import { LanguageProvider } from '../src/core/i18n/LanguageProvider';
import { colors } from '../src/core/ui/tokens';

const queryClient = new QueryClient();

export default function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <LanguageProvider>
        <AuthProvider>
          <FulfilmentDateProvider>
            <StatusBar style="dark" />
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: colors.background },
              }}
            />
          </FulfilmentDateProvider>
        </AuthProvider>
      </LanguageProvider>
    </QueryClientProvider>
  );
}
