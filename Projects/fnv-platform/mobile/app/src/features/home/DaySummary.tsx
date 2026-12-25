import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ProgressResponse, WorkOrdersResponse } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useAuth } from '../../core/auth/AuthContext';
import { fulfilmentDateLabel, useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { colors, radius, spacing, typography } from '../../core/ui/tokens';
import { qtyOf } from '../../core/util/number';
import { isOpenForPacking } from '../packing/lineStatus';

/**
 * One line telling the user where the day stands, on the screen they open
 * first. Until now the app opened onto a bare grid of tiles: no count of what
 * was left to buy, no idea whether packing had started. That answer lived only
 * in the admin panel, which is exactly the trip to a laptop this app exists to
 * avoid.
 *
 * Each figure is gated on the permission that already governs its screen, so a
 * packer is not shown a buying total they cannot open, and no request is fired
 * that would only come back 403.
 */
export function DaySummary() {
  const { t } = useLanguage();
  const api = useApiClient();
  const { user } = useAuth();
  const { date } = useFulfilmentDate();

  const canBuy = (user?.permissions.PUR ?? 'none') !== 'none';
  const canPack = (user?.permissions.PCK ?? 'none') !== 'none';

  const buying = useQuery({
    queryKey: ['purchase-progress', date],
    queryFn: () => api.request<ProgressResponse>(`/api/v1/purchases/progress?date=${date}`),
    enabled: canBuy,
  });
  const packing = useQuery({
    queryKey: ['work-orders', date],
    queryFn: () => api.request<WorkOrdersResponse>(`/api/v1/work-orders?date=${date}`),
    enabled: canPack,
  });

  const parts: string[] = [];
  if (canBuy && buying.data) {
    const left = buying.data.progress.filter((r) => qtyOf(r.remaining) > 0).length;
    parts.push(left === 0 ? t('buyingDone') : `${left} ${t('leftToBuy')}`);
  }
  if (canPack && packing.data) {
    const lines = packing.data.workOrders.flatMap((o) => o.lines);
    // Not `!== 'packed'`: that counted every finished (segregated) and every
    // cancelled line as outstanding, so the bar read "N left to pack" all day
    // and the "packing done" message was unreachable.
    const open = lines.filter((l) => isOpenForPacking(l.status)).length;
    if (lines.length > 0) {
      parts.push(open === 0 ? t('packingDone') : `${open} ${t('leftToPack')}`);
    }
  }

  // Nothing loaded yet, or nothing this user can see — say nothing rather than
  // render an empty bar that looks broken.
  if (parts.length === 0) return null;

  return (
    <View style={styles.wrap} testID="day-summary">
      <Text style={styles.date}>{fulfilmentDateLabel(date)}</Text>
      <Text style={styles.parts}>{parts.join(' · ')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.brandLight,
    borderWidth: 1,
    borderColor: colors.brand,
    gap: spacing.xs,
  },
  date: {
    fontSize: typography.caption,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  parts: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
});

export default DaySummary;
