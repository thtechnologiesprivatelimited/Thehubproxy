import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../services/push_service.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../notifications/push_ask.dart';

const _kDismissedAt = 'home.notif_off.dismissed_at';
const _resurfaceAfter = Duration(days: 7);

/// The recovery surface for users whose notifications are OFF — the largest
/// untapped pool in the reach number (~76% of active users hold no token, most
/// of them existing installs the priming sheet's caps have already spent
/// themselves on).
///
/// A sheet interrupts; this card just sits on Home, so it can afford to exist
/// indefinitely. Dismissing hides it for a week rather than forever — the
/// state it reports keeps being true, and unlike a modal, a card that comes
/// back after seven days is furniture, not nagging.
///
/// The CTA goes through [PushAsk.askNow]: user-initiated, so no caps and no
/// second sheet — straight to the OS dialog when one can still appear, or the
/// app's system settings page when it can't.
class NotificationsOffCard extends ConsumerStatefulWidget {
  const NotificationsOffCard({super.key});

  @override
  ConsumerState<NotificationsOffCard> createState() => _NotificationsOffCardState();
}

class _NotificationsOffCardState extends ConsumerState<NotificationsOffCard>
    with WidgetsBindingObserver {
  bool _show = false;
  bool _showBonus = false; // unclaimed accounts see the +5 GB line

  @override
  void initState() {
    super.initState();
    // Resume matters: the user may flip the toggle in system settings and come
    // back — same pattern as the settings screen's warning card.
    WidgetsBinding.instance.addObserver(this);
    _refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refresh();
  }

  Future<void> _refresh() async {
    if (!Platform.isAndroid) return; // hasPushPermission is a constant false on iOS
    var show = false;
    try {
      if (!await hasPushPermission()) {
        final store = ref.read(secureStorageProvider);
        final raw = await store.read(key: _kDismissedAt);
        final dismissedAt = DateTime.tryParse(raw ?? '');
        show = dismissedAt == null || DateTime.now().difference(dismissedAt) > _resurfaceAfter;
        _showBonus = await store.read(key: 'push.bonus.claimed') != 'true';
      }
    } catch (_) {/* storage down: keep hidden rather than flicker */}
    if (mounted && show != _show) setState(() => _show = show);
  }

  Future<void> _dismiss() async {
    try {
      await ref
          .read(secureStorageProvider)
          .write(key: _kDismissedAt, value: DateTime.now().toIso8601String());
    } catch (_) {/* best effort */}
    if (mounted) setState(() => _show = false);
  }

  Future<void> _enable() async {
    final granted = await PushAsk.askNow(context, ref);
    if (granted && mounted) {
      setState(() => _show = false);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text("Notifications are on. You'll know when new videos land")),
      );
    }
    // Not granted: askNow either opened system settings (resume re-checks) or
    // the dialog was declined — the card stays, still telling the truth.
  }

  @override
  Widget build(BuildContext context) {
    if (!_show) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
      child: Container(
        padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadii.card),
          border: Border.all(color: AppColors.borderGlass),
        ),
        child: Row(children: [
          Container(
            width: 42,
            height: 42,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: AppColors.surfacePressed,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Icon(Icons.notifications_off_rounded, color: AppColors.textSecondary, size: 22),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text("You're missing new videos", style: AppText.title()),
                const SizedBox(height: 2),
                Text(
                    _showBonus
                        ? 'Turn them on and get +5 GB of free storage.'
                        : 'Notifications are off, so new posts arrive silently.',
                    style: AppText.caption(color: AppColors.textSecondary)),
                const SizedBox(height: 6),
                Align(
                  alignment: Alignment.centerLeft,
                  child: FilledButton(
                    onPressed: _enable,
                    style: FilledButton.styleFrom(
                      backgroundColor: AppColors.primary,
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                    ),
                    child: Text('Turn on', style: AppText.caption(color: Colors.white)),
                  ),
                ),
              ],
            ),
          ),
          IconButton(
            onPressed: _dismiss,
            icon: const Icon(Icons.close_rounded, size: 18),
            color: AppColors.textTertiary,
            tooltip: 'Dismiss',
            visualDensity: VisualDensity.compact,
          ),
        ]),
      ),
    );
  }
}
