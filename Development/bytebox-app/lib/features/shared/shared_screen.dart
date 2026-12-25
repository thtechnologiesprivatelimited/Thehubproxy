import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/buttons.dart';
import '../../widgets/file_tiles.dart';
import '../../widgets/glass.dart';
import '../billing/pricing_screen.dart';
import '../search/search_screen.dart';

/// Every share link this account has created (views + saves per link).
final mySharesProvider = FutureProvider.autoDispose<List<ShareSummary>>(
  (ref) => ref.read(apiClientProvider).listShares(),
);

/// The Share tab — TeraBox-familiar: a reward banner, the links you've shared,
/// and a friendly empty state that funnels you to pick files to share.
class SharedScreen extends ConsumerWidget {
  const SharedScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final shares = ref.watch(mySharesProvider);

    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: BackButton(color: AppColors.textPrimary, onPressed: () => Navigator.of(context).maybePop()),
        toolbarHeight: 48,
      ),
      body: RefreshIndicator(
        color: AppColors.primary,
        backgroundColor: AppColors.surface,
        onRefresh: () async => ref.invalidate(mySharesProvider),
        child: SafeArea(
          top: false,
          bottom: false,
          child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 120),
          children: [
            Text('Share', style: AppText.h1()),
            const SizedBox(height: 16),
            const _RewardBanner(),
            const SizedBox(height: 22),
            shares.when(
              loading: () => const Padding(
                padding: EdgeInsets.only(top: 80),
                child: Center(child: CircularProgressIndicator(color: AppColors.primary)),
              ),
              error: (e, _) => Padding(
                padding: const EdgeInsets.only(top: 80),
                child: Center(
                  child: Text('Could not load shares', style: AppText.body(color: AppColors.textSecondary)),
                ),
              ),
              data: (list) => _content(context, list),
            ),
          ],
        ),
        ),
      ),
    );
  }

  Widget _content(BuildContext context, List<ShareSummary> list) {
    final children = <Widget>[];

    if (list.isEmpty) {
      children.add(const _EmptyShare());
    } else {
      children.add(const SectionEyebrow("LINKS YOU'VE SHARED"));
      for (var i = 0; i < list.length; i++) {
        children.add(Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: _ShareCard(share: list[i]),
        ));
      }
    }

    children.add(const SizedBox(height: 22));
    children.add(const SectionEyebrow('SHARED WITH ME'));
    children.add(SolidCard(
      padding: const EdgeInsets.all(16),
      child: Row(
        children: [
          const AuroraIconTile(icon: Icons.cloud_download_rounded),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              'Files saved from links you open will appear here.',
              style: AppText.caption(),
            ),
          ),
        ],
      ),
    ));

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: children
          .animate(interval: 40.ms)
          .fadeIn(duration: AppDur.entrance)
          .slideY(begin: 0.06, curve: Curves.easeOutCubic),
    );
  }
}

/// Tappable light-blue banner promising storage rewards for sharing.
class _RewardBanner extends StatelessWidget {
  const _RewardBanner();

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.card),
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => const PricingScreen(source: 'shared')),
        ),
        child: Ink(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
          decoration: BoxDecoration(
            color: AppColors.bannerTint,
            borderRadius: BorderRadius.circular(AppRadii.card),
            border: Border.all(color: AppColors.primary.withValues(alpha: 0.12), width: 1),
          ),
          child: Row(
            children: [
              Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Icon(Icons.card_giftcard_rounded, color: AppColors.primary, size: 22),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  'Share to earn storage space rewards',
                  style: AppText.body(color: AppColors.textPrimary).copyWith(fontWeight: FontWeight.w600),
                ),
              ),
              const SizedBox(width: 8),
              const Icon(Icons.chevron_right_rounded, color: AppColors.primary, size: 22),
            ],
          ),
        ),
      ),
    );
  }
}

/// One shared link: file glyph, name, "N views · N saves", a Copy button, and a
/// menu to revoke the link.
class _ShareCard extends ConsumerWidget {
  final ShareSummary share;
  const _ShareCard({required this.share});

  Future<void> _revoke(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Revoke link?', style: AppText.title()),
        content: Text('Anyone with this link loses access immediately.', style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Revoke', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).revokeShare(share.token);
      ref.invalidate(mySharesProvider);
      messenger.showSnackBar(const SnackBar(content: Text('Link revoked')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not revoke link')));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return GlassCard(
      padding: const EdgeInsets.fromLTRB(12, 12, 4, 12),
      radius: AppRadii.listRow,
      child: Row(
        children: [
          AuroraIconTile(icon: iconForKind(share.fileKind)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(share.fileName, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                const SizedBox(height: 3),
                _statLine(),
                if (share.expiresAt != null) ...[
                  const SizedBox(height: 3),
                  Text('Expires soon', style: AppText.caption(color: AppColors.warning)),
                ],
              ],
            ),
          ),
          const SizedBox(width: 4),
          _CopyButton(url: share.url),
          PopupMenuButton<String>(
            icon: const Icon(Icons.more_vert_rounded, color: AppColors.textSecondary, size: 20),
            color: AppColors.surface,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.chip)),
            onSelected: (v) {
              if (v == 'revoke') _revoke(context, ref);
            },
            itemBuilder: (_) => [
              PopupMenuItem(value: 'revoke', child: Text('Revoke link', style: AppText.body(color: AppColors.danger))),
            ],
          ),
        ],
      ),
    );
  }

  Widget _statLine() {
    final numStyle = AppText.caption(color: AppColors.textSecondary)
        .copyWith(fontFeatures: AppText.number(12).fontFeatures, fontWeight: FontWeight.w600);
    return RichText(
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      text: TextSpan(
        style: AppText.caption(),
        children: [
          TextSpan(text: '${share.viewCount}', style: numStyle),
          const TextSpan(text: ' views · '),
          TextSpan(text: '${share.saveCount}', style: numStyle),
          TextSpan(text: share.maxDownloads != null ? ' saves · ${share.downloadCount}/${share.maxDownloads} limit' : ' saves'),
        ],
      ),
    );
  }
}

/// Outlined "Copy" button that copies the share link to the clipboard.
class _CopyButton extends StatelessWidget {
  final String url;
  const _CopyButton({required this.url});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.chip),
        onTap: () async {
          await Clipboard.setData(ClipboardData(text: url));
          if (!context.mounted) return;
          ScaffoldMessenger.of(context)
            ..clearSnackBars()
            ..showSnackBar(
              SnackBar(
                behavior: SnackBarBehavior.floating,
                backgroundColor: AppColors.surface,
                content: Text('Link copied', style: AppText.body()),
              ),
            );
        },
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.chip),
            border: Border.all(color: AppColors.primary.withValues(alpha: 0.32), width: 1),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.link_rounded, size: 16, color: AppColors.primary),
              const SizedBox(width: 6),
              Text(
                'Copy',
                style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Welcome / empty state with a paper-plane glyph and a primary CTA that opens
/// search so the user can pick files to share.
class _EmptyShare extends StatelessWidget {
  const _EmptyShare();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 36),
      child: Column(
        children: [
          Container(
            width: 84,
            height: 84,
            decoration: BoxDecoration(
              color: AppColors.bannerTint,
              borderRadius: BorderRadius.circular(26),
            ),
            child: const Icon(Icons.send_rounded, size: 38, color: AppColors.primary),
          ),
          const SizedBox(height: 20),
          Text('Welcome to Share', style: AppText.h2(), textAlign: TextAlign.center),
          const SizedBox(height: 8),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Text(
              'Easily share and manage your sharing and receiving records here in ByteBox.',
              style: AppText.body(color: AppColors.textSecondary),
              textAlign: TextAlign.center,
            ),
          ),
          const SizedBox(height: 24),
          SizedBox(
            width: double.infinity,
            child: GradientButton(
              label: 'Select files to share',
              icon: Icons.add_rounded,
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const SearchScreen()),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
