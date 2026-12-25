import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/file_tiles.dart';
import '../backup/backup_screen.dart';
import '../billing/pricing_screen.dart';
import '../billing/purchases_service.dart';
import '../byteai/byte_ai_screen.dart';
import '../files/file_actions.dart';
import '../files/files_providers.dart';
import '../files/files_screen.dart';
import '../files/scoped_files_screen.dart';
import '../notifications/notifications_screen.dart';
import '../market/market_providers.dart';
import '../market/refer_earn_screen.dart';
import '../referral/referral_screen.dart';
import '../search/search_screen.dart';
import '../trash/trash_screen.dart';
import '../update/update_provider.dart';
import '../upload/upload_manager.dart';
import '../upload/upload_manager_screen.dart';
import '../upload/upload_sheet.dart';
import 'activation_checklist.dart';
import 'first_channel_card.dart';
import 'notifications_off_card.dart';
import 'home_widgets.dart';

/// The configured Recent files screen. Shared by the "Recent" quick tile and
/// the Home recent-list long-press (which routes here to manage/select).
ScopedFilesScreen recentFilesScreen() => ScopedFilesScreen(
      title: 'Recent',
      provider: recentProvider,
      emptyIcon: Icons.history_rounded,
      emptyText: 'Nothing recent',
      emptySubtext: 'Files you open or upload show up here.',
    );

void _push(BuildContext context, Widget screen) {
  Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen));
}

/// Dense, fully filled home dashboard: tight top bar, profile, premium upsell,
/// twin promo cards, a storage card, an eight-cell quick-action grid, a promo
/// strip, and a recent-files list. Tuned for high information density on the
/// "Cloud Light" theme.
class HomeScreen extends ConsumerWidget {
  /// Switches the shell to the "Me" tab when the profile row is tapped.
  final VoidCallback? onOpenProfile;
  const HomeScreen({super.key, this.onOpenProfile});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(sessionProvider).user;
    final listing = ref.watch(rootListingProvider);
    final recent = ref.watch(recentProvider);
    final unread = ref.watch(unreadCountProvider).maybeWhen(data: (v) => v, orElse: () => 0);
    final activeUploads = ref.watch(uploadManagerProvider.select((s) => s.activeCount));
    final uploadProgress = ref.watch(uploadManagerProvider.select((s) => s.batchProgress));

    final premium = user?.isPremium ?? false;
    // Upsell surfaces only where a purchase can actually complete — on a
    // platform without a store key (iOS until its billing ships) they would
    // funnel into a paywall with a dead Buy button, the App Store 2.3.x trap.
    final storeOk = ref.read(purchasesServiceProvider).available;

    return RefreshIndicator(
      color: AppColors.primary,
      backgroundColor: AppColors.surface,
      onRefresh: () async {
        ref.invalidate(rootListingProvider);
        ref.invalidate(recentProvider);
        ref.invalidate(unreadCountProvider);
        await ref.read(sessionProvider.notifier).refreshUser();
      },
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          // 1 — Top bar.
          SliverToBoxAdapter(
            child: HomeTopBar(
              unread: unread,
              activeUploads: activeUploads,
              uploadProgress: uploadProgress,
              onSearch: () => _push(context, const SearchScreen()),
              onBell: () => _push(context, const NotificationsScreen()),
              onUploads: () => _push(context, const UploadManagerScreen()),
            ),
          ),

          // 1b — Soft-update nudge (dismissible; only when a newer build exists).
          if ((ref.watch(updateGateProvider).asData?.value.soft ?? false) &&
              !ref.watch(softUpdateDismissedProvider))
            SliverToBoxAdapter(
              child: _SoftUpdateBanner(
                status: ref.watch(updateGateProvider).asData!.value,
                onDismiss: () => ref.read(softUpdateDismissedProvider.notifier).dismiss(),
              ),
            ),

          // 2 — Profile row.
          if (user != null)
            SliverToBoxAdapter(
              child: ProfileRow(user: user, onTap: onOpenProfile),
            ),

          // 2a2 — "You're in <Channel>": names the auto-joined channel, which
          // nothing else in the product ever did. Above the checklist because
          // "you already have a channel" comes before "follow another".
          const SliverToBoxAdapter(child: FirstChannelCard()),

          // 2a3 — Notifications-off recovery: the persistent, polite surface
          // for the ~76% of actives with no push token. Dismiss hides it for a
          // week; the CTA is user-initiated so it bypasses the ask caps.
          const SliverToBoxAdapter(child: NotificationsOffCard()),

          // 2b — Activation checklist: the two steps that measurably predict a
          // second-day return (a second channel, a first upload). Removes itself
          // once both are done, and is dismissible.
          const SliverToBoxAdapter(child: ActivationChecklist()),

          // 3 — Premium banner (non-premium only, store required).
          if (user != null && !premium && storeOk)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                child: PremiumBanner(onTap: () => _push(context, const PricingScreen(source: 'home_banner')))
                    .animate().fadeIn(duration: AppDur.entrance),
              ),
            ),

          // 4 — Twin promo mini cards.
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
              child: Row(
                children: [
                  Expanded(
                    // With the earn feature live this card leads to the COIN
                    // referral screen (storage bonus still granted either way);
                    // while it's dark it keeps pointing at the storage screen.
                    child: Consumer(builder: (context, ref, _) {
                      final earnOn = ref.watch(marketFlagsProvider).asData?.value.earn ?? false;
                      return MiniPromoCard(
                        icon: Icons.card_giftcard_rounded,
                        tint: const Color(0xFF059669),
                        title: 'Invite & Earn',
                        subtitle: earnOn ? 'Coins + storage' : 'Free storage',
                        onTap: () => _push(context,
                            earnOn ? const ReferEarnScreen() : const ReferralScreen()),
                      );
                    }),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: MiniPromoCard(
                      icon: Icons.auto_awesome_rounded,
                      tint: AppColors.primary,
                      title: 'Byte AI',
                      subtitle: 'Cloud assistant',
                      // ByteAiScreen is a tab body (no Scaffold of its own); when
                      // opened as a route it must supply a Material ancestor for
                      // its TextField — wrap it in the themed scaffold + a back bar.
                      onTap: () => _push(
                        context,
                        AuroraScaffold(
                          appBar: AppBar(
                            backgroundColor: Colors.transparent,
                            elevation: 0,
                            foregroundColor: AppColors.primary,
                          ),
                          body: const ByteAiScreen(),
                        ),
                      ),
                    ),
                  ),
                ],
              ).animate().fadeIn(duration: AppDur.entrance, delay: 40.ms),
            ),
          ),

          // 5 — My Storage card.
          if (user != null)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                child: StorageCard(user: user, onGetSpace: () => _push(context, const ReferralScreen()))
                    .animate().fadeIn(duration: AppDur.entrance, delay: 60.ms),
              ),
            ),

          // 6 — Quick-action grid (2 × 4).
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
              child: _QuickGrid(unread: unread).animate().fadeIn(duration: AppDur.entrance, delay: 80.ms),
            ),
          ),

          // 7 — Promo strip (non-premium only, store required).
          if (!premium && storeOk)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                child: PromoStrip(onTap: () => _push(context, const PricingScreen(source: 'home_promo')))
                    .animate().fadeIn(duration: AppDur.entrance, delay: 100.ms),
              ),
            ),

          // 8 — Recent files.
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
              child: SectionHeader(
                title: 'Recent files',
                actionLabel: 'See all',
                onAction: () => _push(context, const FilesScreen()),
              ),
            ),
          ),
          _recentSliver(context, ref, recent, listing),

          const SliverToBoxAdapter(child: SizedBox(height: 100)),
        ],
      ),
    );
  }

  /// Recent files prefers [recentProvider]; falls back to the root listing when
  /// recents are unavailable so the section is never empty without reason.
  Widget _recentSliver(
    BuildContext context,
    WidgetRef ref,
    AsyncValue<List<FileItem>> recent,
    AsyncValue<Listing> listing,
  ) {
    return recent.when(
      loading: () => listing.maybeWhen(
        data: (data) => _fileList(context, ref, data.files.take(6).toList()),
        orElse: () => SliverToBoxAdapter(
          child: Padding(
            padding: EdgeInsets.only(top: 28),
            child: Center(child: CircularProgressIndicator(color: AppColors.primary)),
          ),
        ),
      ),
      error: (_, _) => listing.maybeWhen(
        data: (data) => _fileList(context, ref, data.files.take(6).toList()),
        orElse: () => SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.only(top: 28),
            child: Center(child: Text('Could not load your files', style: AppText.body(color: AppColors.textSecondary))),
          ),
        ),
      ),
      data: (files) => _fileList(context, ref, files.take(6).toList()),
    );
  }

  Widget _fileList(BuildContext context, WidgetRef ref, List<FileItem> files) {
    if (files.isEmpty) {
      return SliverToBoxAdapter(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 24, 16, 0),
          child: Column(children: [
            Icon(Icons.cloud_done_rounded, size: 40, color: AppColors.textTertiary),
            const SizedBox(height: 8),
            Text('No files yet', style: AppText.title()),
            const SizedBox(height: 2),
            Text('Back up or upload to fill your space.', style: AppText.caption(color: AppColors.textSecondary)),
          ]),
        ),
      );
    }
    return SliverPadding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
      sliver: SliverList.list(
        children: [
          for (var i = 0; i < files.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: FileRow(
                file: files[i],
                glass: i < 3,
                onTap: () => openFile(context, ref, files[i]),
                onMore: () => showFileActions(context, files[i]),
                // Home is a preview; long-press routes to the Recent screen where
                // full multi-select lives (never opens the sheet).
                onLongPress: () => _push(context, recentFilesScreen()),
              ),
            ),
        ].animate(interval: 24.ms).fadeIn(duration: AppDur.entrance).slideY(begin: 0.04, curve: Curves.easeOutCubic),
      ),
    );
  }
}

/// Eight dense feature shortcuts in two rows of four.
class _QuickGrid extends ConsumerWidget {
  final int unread;
  const _QuickGrid({required this.unread});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cells = <Widget>[
      QuickActionCell(
        icon: Icons.history_rounded,
        label: 'Recent',
        onTap: () => _push(context, recentFilesScreen()),
      ),
      QuickActionCell(
        icon: Icons.star_rounded,
        label: 'Starred',
        onTap: () => _push(
          context,
          ScopedFilesScreen(
            title: 'Starred',
            provider: starredProvider,
            emptyIcon: Icons.star_outline_rounded,
            emptyText: 'No starred files',
            emptySubtext: 'Star a file to find it quickly here.',
          ),
        ),
      ),
      QuickActionCell(icon: Icons.cloud_upload_rounded, label: 'Upload', onTap: () => showUploadSheet(context, ref)),
      QuickActionCell(icon: Icons.backup_rounded, label: 'Backup', onTap: () => _push(context, const BackupScreen())),
      QuickActionCell(icon: Icons.delete_outline_rounded, label: 'Recycle Bin', onTap: () => _push(context, const TrashScreen())),
      QuickActionCell(icon: Icons.notifications_none_rounded, label: 'Alerts', badge: unread, onTap: () => _push(context, const NotificationsScreen())),
      QuickActionCell(icon: Icons.card_giftcard_rounded, label: 'Invite', onTap: () => _push(context, const ReferralScreen())),
      // No store on this platform → the slot points somewhere useful instead
      // of a paywall that cannot sell (App Store 2.3.x).
      if (ref.read(purchasesServiceProvider).available)
        QuickActionCell(icon: Icons.workspace_premium_rounded, label: 'Premium', onTap: () => _push(context, const PricingScreen(source: 'quick_action')))
      else
        QuickActionCell(icon: Icons.swap_vert_rounded, label: 'Uploads', onTap: () => _push(context, const UploadManagerScreen())),
    ];
    return Column(
      children: [
        Row(children: [for (var i = 0; i < 4; i++) Expanded(child: cells[i])]),
        const SizedBox(height: 14),
        Row(children: [for (var i = 4; i < 8; i++) Expanded(child: cells[i])]),
      ],
    );
  }
}

/// Dismissible "update available" nudge shown on Home when a newer (but not
/// mandatory) build exists. Tapping it opens the store; the X dismisses it for
/// the session.
class _SoftUpdateBanner extends StatelessWidget {
  final UpdateStatus status;
  final VoidCallback onDismiss;
  const _SoftUpdateBanner({required this.status, required this.onDismiss});

  Future<void> _open(BuildContext context) async {
    if (status.storeUrl.isEmpty) return;
    try {
      final ok = await launchUrl(Uri.parse(status.storeUrl), mode: LaunchMode.externalApplication);
      if (!ok && context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open the store')));
      }
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open the store')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadii.card),
          onTap: () => _open(context),
          child: Container(
            padding: const EdgeInsets.fromLTRB(12, 10, 6, 10),
            decoration: BoxDecoration(
              color: AppColors.bannerTint,
              borderRadius: BorderRadius.circular(AppRadii.card),
              border: Border.all(color: AppColors.primary.withValues(alpha: 0.16)),
            ),
            child: Row(
              children: [
                Container(
                  width: 34,
                  height: 34,
                  decoration: BoxDecoration(
                    color: AppColors.primary.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Icon(Icons.system_update_rounded, color: AppColors.primary, size: 19),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Update available', style: AppText.title()),
                      const SizedBox(height: 1),
                      Text(
                        status.softMessage.isNotEmpty ? status.softMessage : 'Tap to get the latest ByteBox.',
                        style: AppText.caption(),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ],
                  ),
                ),
                IconButton(
                  onPressed: onDismiss,
                  visualDensity: VisualDensity.compact,
                  tooltip: 'Dismiss',
                  icon: Icon(Icons.close_rounded, color: AppColors.textSecondary, size: 20),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
