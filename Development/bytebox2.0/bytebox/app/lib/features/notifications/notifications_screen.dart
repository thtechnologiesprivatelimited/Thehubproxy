import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/link_router.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../files/files_providers.dart';

class NotificationsScreen extends ConsumerWidget {
  const NotificationsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final inbox = ref.watch(notificationsProvider);
    return AuroraScaffold(
      appBar: AppBar(
        title: Text('Notifications', style: AppText.title()),
        actions: [
          inbox.maybeWhen(
            data: (d) => d.items.isEmpty
                ? const SizedBox.shrink()
                : PopupMenuButton<String>(
                    icon: Icon(Icons.more_vert_rounded, color: AppColors.textPrimary),
                    color: AppColors.surface,
                    onSelected: (v) async {
                      final api = ref.read(apiClientProvider);
                      if (v == 'read') {
                        await api.markAllNotificationsRead();
                      } else if (v == 'clear') {
                        final ok = await _confirmClear(context);
                        if (ok != true) return;
                        await api.clearNotifications();
                      }
                      ref.invalidate(notificationsProvider);
                      ref.invalidate(unreadCountProvider);
                    },
                    itemBuilder: (_) => [
                      if (d.unread > 0)
                        PopupMenuItem(value: 'read', child: Text('Mark all read', style: AppText.body())),
                      PopupMenuItem(
                        value: 'clear',
                        child: Text('Clear all', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w600)),
                      ),
                    ],
                  ),
            orElse: () => const SizedBox.shrink(),
          ),
        ],
      ),
      body: inbox.when(
        loading: () => Center(child: CircularProgressIndicator(color: AppColors.primary)),
        error: (e, _) => Center(child: Text('Could not load notifications', style: AppText.body(color: AppColors.textSecondary))),
        data: (d) => AnimatedSwitcher(
          duration: const Duration(milliseconds: 260),
          child: d.items.isEmpty ? _empty() : _list(context, ref, d),
        ),
      ),
    );
  }

  Widget _list(BuildContext context, WidgetRef ref, ({List<AppNotification> items, int unread}) d) {
    return RefreshIndicator(
            color: AppColors.primary,
            backgroundColor: AppColors.surface,
            onRefresh: () async {
              ref.invalidate(notificationsProvider);
              ref.invalidate(unreadCountProvider);
            },
            child: ListView.separated(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
              itemCount: d.items.length,
              separatorBuilder: (_, _) => const SizedBox(height: 10),
              itemBuilder: (_, i) {
                final n = d.items[i];
                return Dismissible(
                  key: ValueKey(n.id),
                  direction: DismissDirection.endToStart,
                  background: Container(
                    alignment: Alignment.centerRight,
                    padding: const EdgeInsets.only(right: 24),
                    decoration: BoxDecoration(color: AppColors.danger, borderRadius: BorderRadius.circular(AppRadii.card)),
                    child: const Icon(Icons.delete_outline_rounded, color: Colors.white),
                  ),
                  onDismissed: (_) async {
                    await ref.read(apiClientProvider).deleteNotification(n.id);
                    ref.invalidate(notificationsProvider);
                    ref.invalidate(unreadCountProvider);
                  },
                  child: _NotificationCard(n: n),
                );
              },
            ),
          );
  }

  Future<bool?> _confirmClear(BuildContext context) => showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          backgroundColor: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
          title: Text('Clear all notifications?', style: AppText.title()),
          content: Text('This removes every notification. This cannot be undone.', style: AppText.body(color: AppColors.textSecondary)),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
            TextButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text('Clear all', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
            ),
          ],
        ),
      );

  Widget _empty() => Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 84,
              height: 84,
              decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(26)),
              child: Icon(Icons.notifications_none_rounded, size: 38, color: AppColors.primary),
            ),
            const SizedBox(height: 18),
            Text("You're all caught up", style: AppText.h2()),
            const SizedBox(height: 6),
            Text('Updates about your files and shares appear here.', style: AppText.body(color: AppColors.textSecondary), textAlign: TextAlign.center),
          ],
        ),
      );
}

class _NotificationCard extends ConsumerWidget {
  final AppNotification n;
  const _NotificationCard({required this.n});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Every row is tappable, not just unread ones: the tap OPENS the thing the
    // notification is about, and that has to keep working after it's been read.
    // Marking read is a side effect of the first tap, no longer the whole job.
    return SolidCard(
      onTap: () async {
        if (!n.read) {
          await ref.read(apiClientProvider).markNotificationRead(n.id);
          ref.invalidate(notificationsProvider);
          ref.invalidate(unreadCountProvider);
        }
        // Unroutable links leave the user on the inbox rather than bouncing
        // them to a guessed screen.
        AppLinkRouter.open(n.link);
      },
      padding: const EdgeInsets.all(14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(color: _tint(n.kind), borderRadius: BorderRadius.circular(11)),
            child: Icon(_icon(n.kind), color: _color(n.kind), size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(child: Text(n.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title())),
                    if (!n.read)
                      Container(width: 8, height: 8, decoration: BoxDecoration(shape: BoxShape.circle, color: AppColors.primary)),
                  ],
                ),
                if (n.body.isNotEmpty) ...[
                  const SizedBox(height: 3),
                  Text(n.body, style: AppText.caption()),
                ],
                const SizedBox(height: 4),
                Text(_ago(n.createdAt), style: AppText.caption(color: AppColors.textTertiary)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

IconData _icon(String kind) {
  switch (kind) {
    case 'share':
      return Icons.ios_share_rounded;
    case 'storage':
      return Icons.cloud_off_rounded;
    case 'referral':
      return Icons.card_giftcard_rounded;
    case 'upload':
      return Icons.cloud_done_rounded;
    case 'system':
      return Icons.verified_rounded;
    default:
      return Icons.notifications_rounded;
  }
}

Color _color(String kind) {
  switch (kind) {
    case 'storage':
      return AppColors.warning;
    case 'referral':
      return AppColors.success;
    default:
      return AppColors.primary;
  }
}

Color _tint(String kind) => _color(kind).withValues(alpha: 0.12);

String _ago(String? iso) {
  if (iso == null) return '';
  final t = DateTime.tryParse(iso);
  if (t == null) return '';
  final d = DateTime.now().difference(t.toLocal());
  if (d.inMinutes < 1) return 'Just now';
  if (d.inMinutes < 60) return '${d.inMinutes}m ago';
  if (d.inHours < 24) return '${d.inHours}h ago';
  if (d.inDays < 7) return '${d.inDays}d ago';
  return '${(d.inDays / 7).floor()}w ago';
}
