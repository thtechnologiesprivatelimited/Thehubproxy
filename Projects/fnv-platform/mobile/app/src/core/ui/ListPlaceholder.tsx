import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { useLanguage } from '../i18n/LanguageProvider';
import { placeholderKind } from './listState';
import { colors, typography } from './tokens';

/**
 * What a list says when it has no rows to show.
 *
 * A query has THREE outcomes and the screens were rendering two of them:
 *
 *     query.isPending ? 'Loading…' : 'Nothing to receive'
 *
 * A failed request is neither pending nor holding data, so it fell through to
 * the empty message. A gatekeeper whose request had failed saw the same words
 * as a gatekeeper with genuinely nothing to do — one means go home, the other
 * means the system is down and lorries are arriving. The same shape was in
 * eight screens, so it is fixed here rather than eight times.
 *
 * The failure says what to DO about it. "Something went wrong" tells a person
 * at the gate at 5am nothing they can act on; "check the signal and pull to
 * refresh" is the actual next step.
 */
export function ListPlaceholder({
  query,
  empty,
  testID,
}: {
  query: { isPending: boolean; isError: boolean };
  /** Shown only when the list is genuinely, verifiably empty. */
  empty: string;
  testID?: string;
}) {
  const { t } = useLanguage();
  const kind = placeholderKind(query);
  if (kind === 'loading') {
    return (
      <Text style={styles.muted} testID={testID}>
        {t('loading')}
      </Text>
    );
  }
  if (kind === 'failed') {
    return (
      <Text style={styles.failed} testID={testID}>
        ⚠ {t('couldNotLoad')}
      </Text>
    );
  }
  return (
    <Text style={styles.muted} testID={testID}>
      {empty}
    </Text>
  );
}

const styles = StyleSheet.create({
  muted: {
    fontSize: typography.bodyLarge,
    color: colors.textSecondary,
    textAlign: 'center',
  },
  // Amber, not red: nothing is broken on the user's part and nothing is lost —
  // the screen simply could not find out, and they should try again.
  failed: {
    fontSize: typography.bodyLarge,
    color: colors.warning,
    fontWeight: '600',
    textAlign: 'center',
  },
});
