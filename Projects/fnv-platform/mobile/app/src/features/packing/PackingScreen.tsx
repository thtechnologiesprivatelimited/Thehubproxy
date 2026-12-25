import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useAuth } from '../../core/auth/AuthContext';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { Segmented } from '../../core/ui/Segmented';
import { colors, spacing } from '../../core/ui/tokens';
import AssignView from './AssignView';
import WorkOrdersView from './WorkOrdersView';

type Tab = 'orders' | 'assign';

/**
 * B4 packing. Packers (PCK write_own) get only "My work orders", scoped to
 * their own lines; Supervisors/Admins (PCK write/full) additionally get the
 * live board with the new-work-order flow.
 */
export function PackingScreen() {
  const { user } = useAuth();
  const { t } = useLanguage();
  const [tab, setTab] = useState<Tab>('orders');

  const level = user?.permissions.PCK ?? 'none';
  const canSupervise = level === 'write' || level === 'full';

  if (!canSupervise) {
    // The backend already scopes packers to their own orders; the client
    // filter keeps the mock (which has no auth context) honest too.
    return <WorkOrdersView scopeUserId={user?.id ?? null} />;
  }

  return (
    <View style={styles.container}>
      <View style={styles.tabs}>
        <Segmented<Tab>
          options={[
            { value: 'orders', label: t('workOrders') },
            { value: 'assign', label: t('assign') },
          ]}
          value={tab}
          onChange={setTab}
          testID="packing-tabs"
        />
      </View>
      {tab === 'orders' ? <WorkOrdersView scopeUserId={null} showAssignee /> : <AssignView />}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  tabs: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
});

export default PackingScreen;
