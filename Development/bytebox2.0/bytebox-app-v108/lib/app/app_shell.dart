import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../ads/ads_manager.dart';
import '../core/session.dart';
import '../features/account/account_screen.dart';
import '../features/backup/backup_controller.dart';
import '../features/billing/premium_promo.dart';
import '../features/byteai/byte_ai_screen.dart';
import '../features/chat/chat_upload_manager.dart';
import '../features/chat/chats_screen.dart';
import '../features/chat/realtime.dart';
import '../features/files/files_screen.dart';
import '../features/home/home_screen.dart';
import '../features/upload/upload_manager.dart';
import '../features/upload/upload_manager_screen.dart';
import '../features/upload/upload_sheet.dart';
import '../services/push_service.dart';
import '../theme/tokens.dart';
import '../theme/typography.dart';
import '../widgets/aurora_background.dart';
import '../widgets/banner_ad.dart';

class HomeShell extends ConsumerStatefulWidget {
  const HomeShell({super.key});

  @override
  ConsumerState<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends ConsumerState<HomeShell> {
  int _index = 0;
  StreamSubscription? _rtSub;

  // HomeScreen gets a callback to jump to the "Me" tab (index 4) from its
  // profile row; the rest stay const.
  List<Widget> get _tabs => [
        HomeScreen(onOpenProfile: () => setState(() => _index = 4)),
        const FilesScreen(),
        const ByteAiScreen(),
        const ChatsScreen(),
        const AccountScreen(),
      ];

  @override
  void initState() {
    super.initState();
    // The user is signed in by the time HomeShell mounts — register for push.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (mounted) registerPushToken(ref);
      // Upgrade prompt FIRST (first install, then occasional opens) — it's the
      // offer that removes ads, so it shouldn't sit behind one. The app-open ad
      // waits until the user has dismissed it.
      final shownPromo = mounted && await maybeShowPremiumPromo(context, ref);
      if (!mounted) return;
      Future.delayed(Duration(seconds: shownPromo ? 1 : 3), () {
        if (mounted) AdsManager.instance.showAppOpenIfAvailable();
      });
    });
    // App-wide realtime listener: refresh the conversation list on every incoming
    // message so the Chats-tab unread badge stays live even off the Chats screen.
    _rtSub = ref.read(realtimeProvider).events.listen((e) {
      if (e['type'] == 'message') ref.invalidate(conversationsProvider);
    });
  }

  // Bottom-nav tap: just switch tabs. Deliberately NO ad here — a full-screen ad
  // on ordinary navigation was the biggest source of "too many ads", and Google
  // flags interstitials that interrupt normal navigation. Ads still run on the
  // higher-intent slots (opening a video, file actions, upload complete).
  void _onTab(int i) {
    setState(() => _index = i);
  }

  @override
  void dispose() {
    _rtSub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final syncing = ref.watch(backupProvider.select((s) => s.syncing));
    final activeUploads = ref.watch(uploadManagerProvider.select((s) => s.activeCount));
    // Keep the chat/channel upload manager alive from app launch so it restores
    // and resumes any uploads that were in-flight when the app was last killed.
    ref.watch(chatUploadManagerProvider);
    final chatUnread = ref.watch(chatUnreadProvider);
    // Keep the ad engine's premium flag in sync — premium users see no ads.
    AdsManager.instance.premium = ref.watch(sessionProvider.select((s) => s.user?.isPremium ?? false));
    final showUpload = _index == 0 || _index == 1;
    return PopScope(
      // Back from the shell never pops silently: off the Home tab it returns to
      // Home first; on the Home tab it asks before leaving the app.
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (_index != 0) {
          setState(() => _index = 0);
          return;
        }
        final leave = await _confirmExit(context);
        if (leave) SystemNavigator.pop();
      },
      child: AuroraScaffold(
        body: SafeArea(bottom: false, child: IndexedStack(index: _index, children: _tabs)),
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
            // Banner ad on the main tabs (Home / Files) only.
            if (showUpload) const BannerAdBar(),
            _CloudNav(
              index: _index,
              syncing: syncing,
              chatUnread: chatUnread,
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
  final ValueChanged<int> onTab;
  const _CloudNav({required this.index, required this.syncing, required this.chatUnread, required this.onTab});

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.of(context).viewPadding.bottom;
    return Container(
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border(top: BorderSide(color: AppColors.borderSubtle, width: 1)),
        boxShadow: [BoxShadow(color: Color(0x0F0B1A3A), blurRadius: 16, offset: Offset(0, -4))],
      ),
      padding: EdgeInsets.only(bottom: bottom, top: 4),
      height: 66 + bottom,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: _NavItem(icon: Icons.home_rounded, label: 'Home', active: index == 0, onTap: () => onTab(0))),
          Expanded(child: _NavItem(icon: Icons.folder_rounded, label: 'Files', active: index == 1, onTap: () => onTab(1))),
          SizedBox(width: 70, child: _ByteAiButton(active: index == 2, onTap: () => onTab(2))),
          Expanded(child: _NavItem(icon: Icons.chat_bubble_rounded, label: 'Chats', active: index == 3, badge: chatUnread, onTap: () => onTab(3))),
          Expanded(child: _NavItem(icon: Icons.person_rounded, label: 'Me', active: index == 4, onTap: () => onTab(4))),
        ],
      ),
    );
  }
}

class _ByteAiButton extends StatelessWidget {
  final bool active;
  final VoidCallback onTap;
  const _ByteAiButton({required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Transform.translate(
            offset: const Offset(0, -8),
            child: Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: AppGradients.fab,
                boxShadow: [BoxShadow(color: AppColors.primary.withValues(alpha: 0.36), blurRadius: 12, offset: const Offset(0, 4))],
              ),
              child: const Icon(Icons.auto_awesome_rounded, color: Colors.white, size: 23),
            ),
          ),
          Transform.translate(
            offset: const Offset(0, -6),
            child: Text('Byte AI', style: AppText.caption(color: active ? AppColors.primary : AppColors.textTertiary).copyWith(fontSize: 11, fontWeight: active ? FontWeight.w700 : FontWeight.w500)),
          ),
        ],
      ),
    );
  }
}

class _NavItem extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final int badge;
  final VoidCallback onTap;
  const _NavItem({required this.icon, required this.label, required this.active, this.badge = 0, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final color = active ? AppColors.primary : AppColors.textTertiary;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(12),
      child: Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Stack(
              clipBehavior: Clip.none,
              children: [
                Icon(icon, color: color, size: 24),
                if (badge > 0)
                  Positioned(
                    right: -7,
                    top: -4,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                      constraints: const BoxConstraints(minWidth: 16, minHeight: 16),
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: AppColors.danger,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: AppColors.surface, width: 1.5),
                      ),
                      child: Text(badge > 99 ? '99+' : '$badge', style: AppText.number(9, weight: FontWeight.w700, color: Colors.white)),
                    ),
                  ),
              ],
            ),
            const SizedBox(height: 3),
            Text(label, style: AppText.caption(color: color).copyWith(fontSize: 11, fontWeight: active ? FontWeight.w700 : FontWeight.w500)),
          ],
        ),
      ),
    );
  }
}
