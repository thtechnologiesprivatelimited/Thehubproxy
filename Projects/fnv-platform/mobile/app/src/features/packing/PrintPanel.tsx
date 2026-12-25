import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { LabelPayload } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { PrintFailedError, printLabel } from '../../core/printer/printFlow';
import { usePrinterSettings } from '../../core/printer/printerSettings';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { StatusChip } from '../../core/ui/StatusChip';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import PrinterSettingsForm from '../settings/PrinterSettingsForm';

interface LastPrint {
  jobId: string;
  payload: string;
  status: 'printed' | 'failed';
}

/** One row of the line's print/reprint trail (GET .../print-jobs). */
interface PrintJob {
  id: string;
  count: number;
  status: string;
  templateVersion: number;
  reprint: boolean;
  by: string | null;
  at: string;
}

/**
 * Label printing for a packed line. Count defaults to the label's
 * defaultCount; in preview mode (or when the native TCP module is missing —
 * Expo Go) the rendered TSPL shows in a scrollable monospace panel. A failed
 * job stays referenced so Reprint sends reprintOfId.
 */
export function PrintPanel({ lineId }: { lineId: string }) {
  const { t } = useLanguage();
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { settings, save } = usePrinterSettings();

  const labelQuery = useQuery({
    queryKey: ['label', lineId],
    queryFn: () => api.request<LabelPayload>(`/api/v1/work-order-lines/${lineId}/label`),
  });

  // FR-BAR-07: the print/reprint trail for this line, newest first. Without it
  // the panel only knew about prints made in the CURRENT session, so a line
  // labelled earlier offered no Reprint button and a fresh print was recorded
  // with reprintOfId = null — logged as an original rather than a reprint.
  const jobsQuery = useQuery({
    queryKey: ['print-jobs', lineId],
    queryFn: () => api.request<{ jobs: PrintJob[] }>(`/api/v1/work-order-lines/${lineId}/print-jobs`),
  });
  const jobs = jobsQuery.data?.jobs ?? [];

  const [countOverride, setCountOverride] = useState<number | null>(null);
  const [printing, setPrinting] = useState(false);
  const [last, setLast] = useState<LastPrint | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const defaultCount = labelQuery.data?.defaultCount ?? 1;
  const count = countOverride ?? defaultCount;

  // Reprint against this session's job when there is one, else the newest job
  // already on record — that is what makes a reprint after a restart still
  // land as a reprint instead of a fresh original.
  const reprintTargetId = last?.jobId ?? jobs[0]?.id ?? null;

  const onPrint = async (reprintOfId?: string) => {
    setMessage(null);
    setPrinting(true);
    try {
      const result = await printLabel(api, lineId, {
        count,
        ...(reprintOfId ? { reprintOfId } : {}),
      });
      setLast({ jobId: result.jobId, payload: result.payload, status: 'printed' });
      void queryClient.invalidateQueries({ queryKey: ['print-jobs', lineId] });
    } catch (e) {
      if (e instanceof PrintFailedError) {
        // The job stays visible server-side in 'failed'; keep it for reprint
        // and keep the rendered TSPL so the operator still sees the label.
        setLast({ jobId: e.jobId, payload: e.payload, status: 'failed' });
        void queryClient.invalidateQueries({ queryKey: ['print-jobs', lineId] });
        setMessage(e.printerUnavailable ? t('printerPreviewNote') : e.message);
      } else {
        setMessage(e instanceof Error ? e.message : t('somethingWentWrong'));
      }
    } finally {
      setPrinting(false);
    }
  };


  return (
    <View style={styles.panel} testID="print-panel">
      <Text style={styles.panelTitle}>{t('printLabels')}</Text>
      <Stepper label={t('labelCount')} value={count} onChange={setCountOverride} min={1} testID="print-count" />

      {last ? (
        <View style={styles.statusRow}>
          <StatusChip
            label={last.status === 'printed' ? t('printed') : t('printFailed')}
            tone={last.status === 'printed' ? 'success' : 'danger'}
            testID="print-status"
          />
        </View>
      ) : null}
      {message ? <Text style={styles.noteText}>{message}</Text> : null}

      <BigActionButton
        label={t('printLabels')}
        onPress={() => void onPrint()}
        loading={printing}
        disabled={labelQuery.isPending}
        testID="print-labels"
      />
      {reprintTargetId ? (
        <Pressable
          accessibilityRole="button"
          onPress={printing ? undefined : () => void onPrint(reprintTargetId)}
          style={({ pressed }) => [styles.secondaryButton, pressed && styles.secondaryPressed]}
          testID="print-reprint"
        >
          <Text style={styles.secondaryText}>{t('reprint')}</Text>
        </Pressable>
      ) : null}

      {last?.payload ? (
        <View style={styles.previewBox}>
          <Text style={styles.previewTitle}>{t('tsplPreview')}</Text>
          <ScrollView style={styles.previewScroll} nestedScrollEnabled testID="tspl-preview">
            <Text style={styles.previewText}>{last.payload}</Text>
          </ScrollView>
        </View>
      ) : null}

      {jobs.length > 0 ? (
        <View style={styles.trailBox} testID="print-trail">
          <Text style={styles.previewTitle}>{t('printHistory')}</Text>
          {jobs.map((j) => (
            <View key={j.id} style={styles.trailRow}>
              <Text style={styles.trailText}>
                {j.reprint ? t('reprint') : t('printed')} × {j.count}
                {j.status === 'failed' ? ` · ${t('printFailed')}` : ''}
              </Text>
              <Text style={styles.trailMeta}>
                {j.by ?? '—'} · {new Date(j.at).toLocaleString()} · v{j.templateVersion}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        onPress={() => setShowSettings((current) => !current)}
        style={styles.settingsToggle}
        testID="printer-settings-toggle"
      >
        <Text style={styles.settingsToggleText}>
          {showSettings ? '▾' : '▸'} {t('printerSettings')}
        </Text>
      </Pressable>
      {showSettings ? <PrinterSettingsForm /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.md,
  },
  panelTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  statusRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  noteText: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.warning,
  },
  secondaryButton: {
    minHeight: touch.minTarget,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryPressed: {
    backgroundColor: colors.brandLight,
  },
  secondaryText: {
    color: colors.brand,
    fontSize: typography.bodyLarge,
    fontWeight: '700',
  },
  previewBox: {
    gap: spacing.xs,
  },
  previewTitle: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  previewScroll: {
    maxHeight: 200,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: '#1A1D1C',
    padding: spacing.sm,
  },
  previewText: {
    color: '#B9E8B0',
    fontSize: typography.caption,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
  trailBox: {
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
  },
  trailRow: {
    gap: 2,
  },
  trailText: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  trailMeta: {
    fontSize: typography.caption,
    color: colors.textSecondary,
  },
  settingsToggle: {
    minHeight: touch.minTarget,
    justifyContent: 'center',
  },
  settingsToggleText: {
    color: colors.textSecondary,
    fontSize: typography.body,
    fontWeight: '700',
  },
});

export default PrintPanel;
