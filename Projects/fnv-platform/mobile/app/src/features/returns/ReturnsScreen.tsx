import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import { ActivityIndicator, FlatList, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { AwaitingReturn, AwaitingReturnsResponse } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { uploadFile } from '../../core/api/uploadFile';
import { useAuth } from '../../core/auth/AuthContext';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { bilingualName } from '../../core/i18n/itemName';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { FieldInput } from '../../core/ui/FieldInput';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';

/**
 * Checking returned goods back in, at the gate.
 *
 * When a van comes back with stock a store rejected, somebody has to look at
 * the crates and say how much is still saleable and how much is waste. The
 * endpoint for that has existed since B13 with no caller — no screen, and no
 * role outside the office holding the permission — so the returned quantity was
 * recorded and then simply believed. Whether those crates were fruit or compost,
 * which is the entire value of the goods, was never established by anybody.
 *
 * The gate is where it belongs, because that is where the van stops. So the list
 * is the DAY's returns rather than one trip's: the person standing here knows it
 * is this evening and there are crates on the floor, not a dispatch id.
 */
export default function ReturnsScreen() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { accessToken } = useAuth();
  const { date } = useFulfilmentDate();
  const { t, lang } = useLanguage();

  const [openLine, setOpenLine] = useState<string | null>(null);
  const [good, setGood] = useState('');
  const [waste, setWaste] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const query = useQuery({
    queryKey: ['returns-awaiting', date],
    queryFn: () => api.request<AwaitingReturnsResponse>(`/api/v1/rtv-lines/awaiting?date=${date}`),
  });
  const lines = query.data?.lines ?? [];

  const reset = () => {
    setOpenLine(null);
    setGood('');
    setWaste('');
    setError(null);
  };

  const save = async (line: AwaitingReturn) => {
    setBusy(true);
    setError(null);
    try {
      const wasteQty = Number(waste || '0');
      let videoMediaId: string | undefined;
      // Waste needs video evidence — the same FR-RTV-07 rule the office has
      // always been held to. Asked for now, while the crates are in front of
      // them; after they are tipped away there is nothing left to film.
      if (wasteQty > 0) {
        const picked = await ImagePicker.launchCameraAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Videos,
          videoMaxDuration: 60,
        });
        if (picked.canceled || !picked.assets?.[0]) {
          setError(t('wasteNeedsVideo'));
          return;
        }
        const asset = picked.assets[0];
        const media = await uploadFile<{ id: string }>({
          baseUrl: process.env.EXPO_PUBLIC_API_BASE ?? '',
          path: '/api/v1/media',
          file: {
            uri: asset.uri,
            name: asset.fileName ?? 'waste.mp4',
            type: asset.mimeType ?? 'video/mp4',
          },
          fields: { kind: 'wastage_video' },
          headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
        });
        videoMediaId = media.id;
      }
      await api.request(`/api/v1/rtv-lines/${line.id}/reinspect`, {
        method: 'POST',
        body: {
          goodQty: good || '0',
          wasteQty: waste || '0',
          ...(videoMediaId ? { videoMediaId } : {}),
        },
      });
      reset();
      await queryClient.invalidateQueries({ queryKey: ['returns-awaiting', date] });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setBusy(false);
    }
  };

  const renderLine = ({ item }: { item: AwaitingReturn }) => {
    const open = openLine === item.id;
    // Good and waste must account for the WHOLE returned quantity. Anything
    // left over is stock that exists in the records and nowhere in the world.
    const entered = Number(good || '0') + Number(waste || '0');
    const expected = Number(item.qty);
    const balanced = Math.abs(entered - expected) < 0.001;

    return (
      <View style={[styles.card, item.reinspected ? styles.cardDone : styles.cardPending]}>
        <Text style={styles.name}>{bilingualName(item, lang)}</Text>
        <Text style={styles.detail}>
          {item.qty} {item.uom} · {item.grade} · {item.storeCode}
        </Text>
        <Text style={styles.meta}>
          {item.reasonCode}
          {item.driverName ? ` · ${item.driverName}` : ''}
          {item.vehicle ? ` · ${item.vehicle}` : ''}
        </Text>

        {item.reinspected ? (
          <Text style={styles.done}>
            {t('checkedIn')} · {item.goodQty} {t('good')} · {item.wasteQty} {t('waste')}
          </Text>
        ) : open ? (
          <View style={{ marginTop: spacing.sm }}>
            <Text style={styles.prompt}>{t('howMuchIsStillGood')}</Text>
            <FieldInput
              label={t('good')}
              value={good}
              onChangeText={setGood}
              keyboardType="decimal-pad"
              autoFocus
            />
            <FieldInput
              label={t('waste')}
              value={waste}
              onChangeText={setWaste}
              keyboardType="decimal-pad"
            />
            {/* Said out loud rather than left as a dead button: a control that
                will not press and does not explain itself is the worst kind. */}
            {!balanced && (good !== '' || waste !== '') && (
              <Text style={styles.warn}>
                {t('mustAddUpTo')} {item.qty} {item.uom}
              </Text>
            )}
            {error && <Text style={styles.error}>{error}</Text>}
            <BigActionButton
              label={busy ? t('saving') : t('saveCheck')}
              onPress={() => void save(item)}
              disabled={!balanced || busy}
              loading={busy}
            />
          </View>
        ) : (
          <BigActionButton
            label={t('checkThisIn')}
            onPress={() => {
              reset();
              setOpenLine(item.id);
            }}
          />
        )}
      </View>
    );
  };

  return (
    <View style={styles.screen}>
      <FulfilmentDateBar />
      {query.isPending ? (
        <ActivityIndicator style={{ marginTop: spacing.lg }} />
      ) : lines.length === 0 ? (
        <ScrollView
          contentContainerStyle={styles.emptyWrap}
          refreshControl={<RefreshControl refreshing={query.isFetching} onRefresh={() => void query.refetch()} />}
        >
          <Text style={styles.empty}>{t('nothingCameBack')}</Text>
        </ScrollView>
      ) : (
        <FlatList
          data={lines}
          keyExtractor={(l) => l.id}
          renderItem={renderLine}
          contentContainerStyle={{ padding: spacing.md }}
          refreshControl={<RefreshControl refreshing={query.isFetching} onRefresh={() => void query.refetch()} />}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  card: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    backgroundColor: colors.surface,
  },
  cardPending: { borderColor: colors.warning },
  cardDone: { borderColor: colors.border },
  name: { fontSize: typography.title, fontWeight: '600', color: colors.textPrimary },
  detail: { fontSize: typography.body, color: colors.textSecondary, marginTop: 2 },
  meta: { fontSize: typography.caption, color: colors.textSecondary, marginTop: 2 },
  prompt: { fontSize: typography.body, color: colors.textPrimary, marginBottom: spacing.xs },
  done: { fontSize: typography.body, color: colors.success, marginTop: spacing.sm },
  warn: { fontSize: typography.caption, color: colors.warning, marginTop: spacing.xs },
  error: { fontSize: typography.caption, color: colors.danger, marginTop: spacing.xs },
  emptyWrap: { padding: spacing.lg, minHeight: touch.minTarget * 4, justifyContent: 'center' },
  empty: { fontSize: typography.body, color: colors.textSecondary, textAlign: 'center' },
});
