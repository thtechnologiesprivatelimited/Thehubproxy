import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../ads/ads_manager.dart';
import '../core/session.dart';
import 'nav_state.dart';
import '../features/account/account_screen.dart';
import '../features/backup/backup_controller.dart';
import '../core/api_client.dart';
import '../features/billing/premium_promo.dart';
import '../features/notifications/push_ask.dart';
import '../features/byteai/byte_ai_screen.dart';
import '../features/chat/chat_upload_manager.dart';
import '../features/chat/chats_screen.dart';
import '../features/chat/realtime.dart';
import '../features/files/files_screen.dart';
import '../features/home/home_screen.dart';
import '../features/market/market_providers.dart';
import '../features/market/market_screen.dart';
import '../features/upload/upload_manager.dart';
import '../features/upload/upload_manager_screen.dart';
import '../features/upload/upload_sheet.dart';
import '../services/push_service.dart';
import '../theme/tokens.dart';
import '../theme/typography.dart';
import '../widgets/aurora_background.dart';
import '../widgets/banner_ad.dart';

const _kShellOpens = 'shell.opens';

class HomeShell extends ConsumerStatefulWidget {
  const HomeShell({super.key});

  @override
  ConsumerState<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends ConsumerState<HomeShell> {
  StreamSubscription? _rtSub;

  /// The selected tab lives in [homeTabProvider], not in this State, so a
  /// notification tap can select it from outside the widget tree. Reading it
  /// through a getter keeps every existing `_index` use site unchanged.
  int get _index => ref.watch(homeTabProvider);
  void _setIndex(int i) => ref.read(homeTabProvider.notifier).select(i);

  // HomeScreen gets a callback to jump to the "Me" tab (index 4) from its
  // profile row; the rest stay const.
  //
  // The centre slot is server-gated: Marketplace when `market_enabled` is on,
  // Byte AI otherwise — so the release ships dark and the tab appears with a
  // config flip, no store update. Byte AI keeps its Home shortcut card either
  // way.
  List<Widget> _tabs(bool marketOn) => [
        HomeScreen(onOpenProfile: () => _setIndex(4)),
        const FilesScreen(),
        marketOn ? const MarketScreen() : const ByteAiScreen(),
        const ChatsScreen(),
        const AccountScreen(),
      ];

  @override
  void initState() {
    super.initState();
    // The user is signed in by the time HomeShell mounts — register for push.
    WidgetsBinding.instance.addPostFrameCallback((_) => unawaited(_onFirstFrame()));
    // App-wide realtime listener: refresh the conversation list on every incoming
    // message so the Chats-tab unread badge stays live even off the Chats screen.
    _rtSub = ref.read(realtimeProvider).events.listen((e) {
      if (e['type'] == 'message') ref.invalidate(conversationsProvider);
    });
  }

  /// What happens in the first seconds of a session.
  ///
  /// It used to be, in this order: the raw Android notification-permission
  /// dialog, then a paywall bottom sheet (unconditionally on first install),
  /// then a full-screen app-open ad about a second later. That was the entire
  /// first-run experience — three interruptions before the user had seen one
  /// thing the app does — and it showed: 81.7% of users were active on exactly
  /// one day, and only ~21.6% ever ended up with a push token.
  ///
  /// Now the FIRST session carries no paywall and no app-open ad — but it does
  /// carry the notification ask, a few seconds in, behind a sheet that explains
  /// what is being agreed to. That is deliberate: Android grants exactly one
  /// permission dialog per install, first run is the highest-intent moment the
  /// app ever sees, and reach is the ceiling on every re-engagement rail
  /// (allowers return on day 2 at 44.7% vs 10.0%). Monetisation still resumes
  /// from the second session. See [PushAsk] for the cadence on later opens.
  /// The open sequence (promo sheet, permission ask, app-open ad) belongs to
  /// the PROCESS, not to this widget. HomeShell is keyed on brightness, so
  /// toggling dark mode remounts it — which replayed the whole sequence, promo
  /// sheet and full-screen ad included, on a theme switch.
  static bool _openSequenceRan = false;

  Future<void> _onFirstFrame() async {
    if (!mounted) return;
    // Always register the token: an existing grant must survive reinstall and
    // re-login. This no longer prompts — see push_priming.dart.
    unawaited(registerPushToken(ref));

    if (_openSequenceRan) return;
    _openSequenceRan = true;

    final opens = await _bumpOpenCount();
    if (!mounted) return;

    if (opens <= 1) {
      // First ever open. Ask early — this is the highest-intent moment the app
      // ever gets, and the Android dialog is a one-shot resource that is worth
      // more here than saved for later. 4s is enough for the shell to paint and
      // for the user to see real content behind the sheet; nothing else
      // interrupts the first session.
      await Future.delayed(const Duration(seconds: 4));
      if (!mounted) return;
      await PushAsk.maybeAsk(context, ref, trigger: PushAskTrigger.appStart);
      return;
    }

    // Returning session: upgrade prompt first (it is the offer that removes
    // ads, so it shouldn't sit behind one), then the app-open ad.
    final promo = mounted
        ? await maybeShowPremiumPromo(context, ref)
        : PromoOutcome.notShown;
    if (!mounted) return;
    // The user tapped "See plans" — they are ON the paywall right now. The
    // delayed app-open ad used to land on top of it (live repro 2026-08-14:
    // test ad covered the pricing screen mid-purchase-decision). No ad this
    // launch; the paywall is worth more than one impression.
    if (promo == PromoOutcome.accepted) return;
    // Every subsequent open is another chance. PushAsk owns the cooldown and
    // the cap, so calling it on every launch is cheap and self-limiting — when
    // it declines to ask it returns in milliseconds and the ad still lands
    // promptly.
    //
    // Awaited, not fire-and-forget: the app-open ad below is scheduled 1-3s
    // later, which is exactly long enough to slam a full-screen ad on top of
    // the permission sheet. Losing the ask that way costs far more than one
    // skipped impression — reach caps every re-engagement rail — so when a
    // sheet actually went up, the ad yields for this launch.
    final ask = await PushAsk.maybeAsk(context, ref, trigger: PushAskTrigger.periodic);
    // shown OR converted: either way a sheet (and possibly the OS dialog) was
    // just on screen — an ad on top of a fresh grant is a terrible thank-you.
    if (!mounted || ask == PushAskOutcome.shown || ask == PushAskOutcome.converted) return;
    Future.delayed(Duration(seconds: promo == PromoOutcome.dismissed ? 1 : 3), () {
      if (mounted) AdsManager.instance.showAppOpenIfAvailable();
    });
  }

  /// Counts shell opens so the first session can be treated differently.
  /// Returns the 1-based count for THIS open.
  Future<int> _bumpOpenCount() async {
    final store = ref.read(secureStorageProvider);
    try {
      final n = int.tryParse(await store.read(key: _kShellOpens) ?? '') ?? 0;
      await store.write(key: _kShellOpens, value: '${n + 1}');
      return n + 1;
    } catch (_) {
      // Storage unavailable: treat as a returning session rather than
      // suppressing monetisation forever.
      return 2;
    }
  }

  // Bottom-nav tap: just switch tabs. Deliberately NO ad here — a full-screen ad
  // on ordinary navigation was the biggest source of "too many ads", and Google
  // flags interstitials that interrupt normal navigation. Ads still run on the
  // higher-intent slots (opening a video, file actions, upload complete).
  void _onTab(int i) => _setIndex(i);

  @override
  void dispose() {
    _rtSub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final syncing = ref.watch(backupProvider.select((s) => s.syncing));
    final activeUploads = ref.watch(uploadManagerProvider.select((s) => s.activeCount));
    // A drained upload batch is a moment of received value ("my files are safe")
    // and the measured best kind of time to ask for notifications — action
    // triggers convert where cold ones sit at 0%. The drain must have ENDED IN
    // A COMPLETION (completed count grew in the same emission): activeCount
    // also hits zero on pause, cancel, remove, failure and the cellular
    // network-gate, and "Backed up ✓" over a failed upload is both false and a
    // wasted sheet slot. Post-frame so a modal never opens mid-build.
    ref.listen<({int active, int done})>(
        uploadManagerProvider.select((s) => (active: s.activeCount, done: s.completed.length)),
        (prev, next) {
      if (prev != null && prev.active > 0 && next.active == 0 && next.done > prev.done) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) {
            unawaited(PushAsk.maybeAsk(context, ref, trigger: PushAskTrigger.uploadDone));
          }
        });
      }
    });
    // Keep the chat/channel upload manager alive from app launch so it restores
    // and resumes any uploads that were in-flight when the app was last killed.
    ref.watch(chatUploadManagerProvider);
    final chatUnread = ref.watch(chatUnreadProvider);
    // Keep the ad engine's premium flag in sync — premium users see no ads.
    AdsManager.instance.premium = ref.watch(sessionProvider.select((s) => s.user?.isPremium ?? false));
    final marketOn = ref.watch(marketFlagsProvider).asData?.value.market ?? false;
    final showUpload = _index == 0 || _index == 1;
    return PopScope(
      // Back from the shell never pops silently: off the Home tab it returns to
      // Home first; on the Home tab it asks before leaving the app.
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (_index != 0) {
          _setIndex(0);
          return;
        }
        final leave = await _confirmExit(context);
        if (leave) SystemNavigator.pop();
      },
      child: AuroraScaffold(
        body: SafeArea(bottom: false, child: IndexedStack(index: _index, children: _tabs(marketOn))),
        floatingActionButton: showUpload
            ? Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: _UploadFab(
                  activeUploads: activeUploads,
                  onAdd: () => showUploadSheet(context, ref),
                  onOpenManager: () => Navigator.of(context).push(
                    MaterialPageRoute(builder: (_) => const UploadManagerScreen()),
                  ),
                ),
              )
            : _index == 3
                // Telegram-style compose FAB on the Chats tab.
                ? FloatingActionButton(
                    onPressed: () => showChatComposeSheet(context, ref),
                    backgroundColor: AppColors.primary,
                    tooltip: 'New chat',
                    child: const Icon(Icons.add_rounded, color: Colors.white),
                  )
                : null,
        bottomNavigationBar: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // Banner on every browse tab. Chats (index 3) and the Me tab
            // (index 4) are high-dwell surfaces that carried NO ad at all
            // (audit, 2026-08-14) — a banner there is passive inventory, not
            // an interruption. The Market/Byte AI tab (2) stays clean: it has
            // its own commerce surface.
            if (_index != 2)
              BannerAdBar(
                placement: switch (_index) {
                  0 => 'home',
                  1 => 'files',
                  3 => 'chats',
                  _ => 'account',
                },
              ),
            _CloudNav(
              index: _index,
              syncing: syncing,
              chatUnread: chatUnread,
              marketOn: marketOn,
              avatarUrl: ref.watch(sessionProvider).user?.avatarUrl,
              onTab: _onTab,
            ),
          ],
        ),
      ),
    );
  }

  Future<bool> _confirmExit(BuildContext context) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Exit ByteBox?', style: AppText.title()),
        content: Text('Are you sure you want to leave the app?', style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text('Stay', style: AppText.body(color: AppColors.textSecondary)),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text('Exit', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
    return res ?? false;
  }
}

/// The add/upload FAB. Shows a live badge with the number of in-flight uploads;
/// long-press opens the Upload Manager. Tap opens the add-files sheet.
class _UploadFab extends StatelessWidget {
  final int activeUploads;
  final VoidCallback onAdd;
  final VoidCallback onOpenManager;
  const _UploadFab({required this.activeUploads, required this.onAdd, required this.onOpenManager});

  @override
  Widget build(BuildContext context) {
    final fab = GestureDetector(
      onLongPress: activeUploads > 0 ? onOpenManager : null,
      child: FloatingActionButton(
        heroTag: 'upload',
        backgroundColor: AppColors.primary,
        elevation: 3,
        onPressed: onAdd,
        child: const Icon(Icons.add_rounded, color: Colors.white, size: 28),
      ),
    );
    if (activeUploads == 0) return fab;
    return Stack(
      clipBehavior: Clip.none,
      children: [
        fab,
        Positioned(
          top: -2,
          right: -2,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
            constraints: const BoxConstraints(minWidth: 20),
            decoration: BoxDecoration(
              color: AppColors.danger,
              borderRadius: BorderRadius.circular(11),
              border: Border.all(color: AppColors.surface, width: 2),
            ),
            child: Text(
              activeUploads > 99 ? '99+' : '$activeUploads',
              textAlign: TextAlign.center,
              style: AppText.caption(color: Colors.white).copyWith(fontSize: 11, fontWeight: FontWeight.w800),
            ),
          ),
        ),
      ],
    );
  }
}

/// TeraBox-familiar bottom bar: solid white, top hairline + soft shadow, four
/// labelled tabs, and a raised blue Byte AI button in the centre.
class _CloudNav extends StatelessWidget {
  final int index;
  final bool syncing;
  final int chatUnread;
  final bool marketOn;
  final String? avatarUrl;
  final ValueChanged<int> onTab;
  const _CloudNav({required this.index, required this.syncing, required this.chatUnread, required this.marketOn, this.avatarUrl, required this.onTab});

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.of(context).viewPadding.bottom;
    // A floating pill rather than a full-width slab welded to the bottom edge:
    // the content keeps running underneath it, which is what makes a list feel
    // like it continues past the fold instead of ending at a grey line.
    return Container(
      margin: EdgeInsets.fromLTRB(10, 0, 10, bottom + 8),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(26),
        // A hairline as well as the shadow. The bar is one fixed colour while
        // the screens behind it are not: Home sits on the aurora canvas, where
        // a white pill reads as raised, but Chats and Me are white themselves,
        // and there the pill dissolved into the page — its only edge was a
        // shadow too soft to see against white. The border gives it an outline
        // on any background instead of depending on contrast that is not always
        // there.
        border: Border.all(color: AppColors.borderSubtle, width: 1),
        boxShadow: const [BoxShadow(color: Color(0x1A0B1A3A), blurRadius: 18, offset: Offset(0, 4))],
      ),
      // No fixed height: the bar is as tall as its tallest child needs to be.
      // A hard 62 was one pixel short of the raised centre button — release
      // clipped it silently, debug painted the overflow stripe — and it would
      // have failed far worse for anyone using a larger system font, where the
      // labels grow and a fixed box cannot.
      padding: const EdgeInsets.fromLTRB(0, 6, 0, 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: _NavItem(icon: Icons.home_outlined, activeIcon: Icons.home_rounded, label: 'Home', active: index == 0, onTap: () => onTab(0))),
          Expanded(child: _NavItem(icon: Icons.folder_outlined, activeIcon: Icons.folder_rounded, label: 'Files', active: index == 1, onTap: () => onTab(1))),
          SizedBox(
            width: 70,
            child: _CenterButton(
              active: index == 2,
              icon: marketOn ? Icons.storefront_rounded : Icons.auto_awesome_rounded,
              label: marketOn ? 'Market' : 'Byte AI',
              onTap: () => onTab(2),
            ),
          ),
          Expanded(child: _NavItem(icon: Icons.chat_bubble_outline_rounded, activeIcon: Icons.chat_bubble_rounded, label: 'Chats', active: index == 3, badge: chatUnread, onTap: () => onTab(3))),
          // Your own face as the tab icon, as in the reference — it says "this
          // one is you" without the label having to.
          Expanded(child: _NavItem(icon: Icons.person_outline_rounded, activeIcon: Icons.person_rounded, label: 'Me', active: index == 4, avatarUrl: avatarUrl, onTap: () => onTab(4))),
        ],
      ),
    );
  }
}

/// Every tab reserves the same height for its icon, so the labels sit on one
/// baseline. The raised centre button used to be 44px tall against everyone
/// else's 28, which pushed its label a line lower than the rest of the row.
const double _navIconSlot = 30;

/// The raised centre button: Marketplace when the server flag is on, Byte AI
/// otherwise. Same slot, same treatment either way.
class _CenterButton extends StatelessWidget {
  final bool active;
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const _CenterButton({required this.active, required this.icon, required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          // Occupies one slot in layout while drawing outside it — that is what
          // makes the button read as raised without dragging its label down.
          SizedBox(
            height: _navIconSlot,
            child: Center(
              child: Transform.translate(
                offset: const Offset(0, -12),
                child: Container(
                  width: 46,
                  height: 46,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    gradient: AppGradients.fab,
                    // A tight shadow, not the soft halo this had before: at
                    // blur 12 with 36% alpha it read as a rendering artifact
                    // around the circle rather than as depth under it.
                    boxShadow: [
                      BoxShadow(color: AppColors.primary.withValues(alpha: 0.30), blurRadius: 8, offset: const Offset(0, 3)),
                    ],
                    border: Border.all(color: AppColors.surface, width: 2.5),
                  ),
                  child: Icon(icon, color: Colors.white, size: 24),
                ),
              ),
            ),
          ),
          const SizedBox(height: 3),
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppText.caption(color: active ? AppColors.primary : AppColors.textSecondary)
                .copyWith(fontSize: 11.5, fontWeight: active ? FontWeight.w700 : FontWeight.w600, letterSpacing: 0.1),
          ),
        ],
      ),
    );
  }
}

class _NavItem extends StatelessWidget {
  final IconData icon;

  /// Drawn instead of [icon] when this tab is the current one. Filled against
  /// outlined is state you can read without relying on colour alone.
  final IconData? activeIcon;
  final String label;
  final bool active;
  final int badge;

  /// When set, the tab wears this picture instead of an icon.
  final String? avatarUrl;
  final VoidCallback onTap;
  const _NavItem({
    required this.icon,
    this.activeIcon,
    required this.label,
    required this.active,
    this.badge = 0,
    this.avatarUrl,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final color = active ? AppColors.primary : AppColors.textSecondary;
    final hasAvatar = avatarUrl != null && avatarUrl!.isNotEmpty;
    final glyph = hasAvatar
        ? Container(
            padding: const EdgeInsets.all(1.5),
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              border: Border.all(color: active ? AppColors.primary : Colors.transparent, width: 1.6),
            ),
            child: ClipOval(
              child: CachedNetworkImage(
                imageUrl: avatarUrl!,
                width: 24,
                height: 24,
                fit: BoxFit.cover,
                placeholder: (_, _) => Icon(icon, color: color, size: 24),
                errorWidget: (_, _, _) => Icon(icon, color: color, size: 24),
              ),
            ),
          )
        : Icon(active ? (activeIcon ?? icon) : icon, color: color, size: 26);

    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(18),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          // The indicator sits behind the ICON only. Wrapped around the label
          // too it became a chunky box with the word inside it, which fought
          // the pill the whole bar already is.
          SizedBox(
            height: _navIconSlot,
            child: Center(
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 180),
                curve: Curves.easeOut,
                width: 46,
                height: _navIconSlot,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: active ? AppColors.primary.withValues(alpha: 0.11) : Colors.transparent,
                  borderRadius: BorderRadius.circular(15),
                ),
                child: Stack(
                  clipBehavior: Clip.none,
                  children: [
                    glyph,
                    if (badge > 0)
                      Positioned(
                        right: -8,
                        top: -5,
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                          constraints: const BoxConstraints(minWidth: 15, minHeight: 15),
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            color: AppColors.danger,
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(color: AppColors.surface, width: 1.5),
                          ),
                          child: Text(badge > 99 ? '99+' : '$badge',
                              style: AppText.number(9, weight: FontWeight.w700, color: Colors.white)),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 3),
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppText.caption(color: color)
                .copyWith(fontSize: 11.5, fontWeight: active ? FontWeight.w700 : FontWeight.w600, letterSpacing: 0.1),
          ),
        ],
      ),
    );
  }
}
