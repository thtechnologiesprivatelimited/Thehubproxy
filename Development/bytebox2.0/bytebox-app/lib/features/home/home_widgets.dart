import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';

/// Tight top bar: ByteBox wordmark on the left, search + a notifications bell
/// carrying the unread badge on the right.
class HomeTopBar extends StatelessWidget {
  final int unread;
  final int activeUploads;
  final double uploadProgress; // 0..1 across the in-flight batch
  final VoidCallback onSearch;
  final VoidCallback onBell;
  final VoidCallback onUploads;
  const HomeTopBar({
    super.key,
    required this.unread,
    this.activeUploads = 0,
    this.uploadProgress = 0,
    required this.onSearch,
    required this.onBell,
    required this.onUploads,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 10, 8, 2),
      child: Row(
        children: [
          Container(
            width: 26,
            height: 26,
            decoration: BoxDecoration(gradient: AppGradients.fab, borderRadius: BorderRadius.circular(7)),
            child: const Icon(Icons.cloud_rounded, color: Colors.white, size: 16),
          ),
          const SizedBox(width: 8),
          Text('ByteBox', style: AppText.title().copyWith(fontWeight: FontWeight.w800)),
          const Spacer(),
          IconButton(
            onPressed: onSearch,
            tooltip: 'Search',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.search_rounded, color: AppColors.textSecondary, size: 24),
          ),
          // Transfer indicator — always present (TeraBox-style); shows a live
          // progress ring + count badge while uploads are active. Opens the
          // Transfer List.
          IconButton(
            onPressed: onUploads,
            tooltip: 'Transfers',
            visualDensity: VisualDensity.compact,
            icon: _UploadIndicator(count: activeUploads, progress: uploadProgress),
          ),
          IconButton(
            onPressed: onBell,
            tooltip: 'Alerts',
            visualDensity: VisualDensity.compact,
            icon: _BellWithBadge(count: unread),
          ),
        ],
      ),
    );
  }
}

/// TeraBox-style transfer indicator: always shown in the top bar. Idle → a plain
/// transfer glyph; active → the glyph wrapped in a live progress ring with a
/// count badge. Opens the Transfer List.
class _UploadIndicator extends StatelessWidget {
  final int count;
  final double progress;
  const _UploadIndicator({required this.count, required this.progress});

  @override
  Widget build(BuildContext context) {
    final active = count > 0;
    return Stack(
      clipBehavior: Clip.none,
      children: [
        SizedBox(
          width: 24,
          height: 24,
          child: Stack(
            alignment: Alignment.center,
            children: [
              if (active)
                SizedBox(
                  width: 24,
                  height: 24,
                  child: CircularProgressIndicator(
                    value: progress > 0 ? progress : null,
                    strokeWidth: 2,
                    valueColor: const AlwaysStoppedAnimation(AppColors.primary),
                    backgroundColor: AppColors.borderSubtle,
                  ),
                ),
              Icon(Icons.swap_vert_rounded, color: active ? AppColors.primary : AppColors.textSecondary, size: active ? 14 : 24),
            ],
          ),
        ),
        if (active)
          Positioned(
            right: -4,
            top: -3,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
              constraints: const BoxConstraints(minWidth: 15, minHeight: 15),
              decoration: BoxDecoration(
                color: AppColors.danger,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: AppColors.surface, width: 1.5),
              ),
              child: Text(
                count > 9 ? '9+' : '$count',
                textAlign: TextAlign.center,
                style: AppText.number(9, weight: FontWeight.w700, color: Colors.white),
              ),
            ),
          ),
      ],
    );
  }
}

class _BellWithBadge extends StatelessWidget {
  final int count;
  const _BellWithBadge({required this.count});

  @override
  Widget build(BuildContext context) {
    return Stack(
      clipBehavior: Clip.none,
      children: [
        const Icon(Icons.notifications_none_rounded, color: AppColors.textSecondary, size: 24),
        if (count > 0)
          Positioned(
            right: -3,
            top: -2,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
              constraints: const BoxConstraints(minWidth: 15, minHeight: 15),
              decoration: BoxDecoration(
                color: AppColors.danger,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: AppColors.surface, width: 1.5),
              ),
              child: Text(
                count > 9 ? '9+' : '$count',
                textAlign: TextAlign.center,
                style: AppText.number(9, weight: FontWeight.w700, color: Colors.white),
              ),
            ),
          ),
      ],
    );
  }
}

/// Profile row: avatar (network image or initial), display name, plan chip.
class ProfileRow extends StatelessWidget {
  final User user;
  final VoidCallback? onTap;
  const ProfileRow({super.key, required this.user, this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
        child: Row(
          children: [
            _Avatar(user: user),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                user.displayName.isEmpty ? 'Welcome' : user.displayName,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppText.title().copyWith(fontWeight: FontWeight.w700),
              ),
            ),
            _PlanChip(premium: user.isPremium),
          ],
        ),
      ),
    );
  }
}

class _Avatar extends StatelessWidget {
  final User user;
  const _Avatar({required this.user});

  @override
  Widget build(BuildContext context) {
    const dim = 38.0;
    final fallback = Container(
      width: dim,
      height: dim,
      alignment: Alignment.center,
      decoration: const BoxDecoration(gradient: AppGradients.fab, shape: BoxShape.circle),
      child: Text(user.initial, style: AppText.title(color: Colors.white).copyWith(fontWeight: FontWeight.w700)),
    );
    final url = user.avatarUrl;
    if (url == null || url.isEmpty) return fallback;
    return ClipOval(
      child: CachedNetworkImage(
        imageUrl: url,
        width: dim,
        height: dim,
        fit: BoxFit.cover,
        placeholder: (_, _) => fallback,
        errorWidget: (_, _, _) => fallback,
      ),
    );
  }
}

class _PlanChip extends StatelessWidget {
  final bool premium;
  const _PlanChip({required this.premium});

  @override
  Widget build(BuildContext context) {
    if (premium) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
        decoration: BoxDecoration(gradient: AppGradients.button, borderRadius: BorderRadius.circular(AppRadii.chip)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.workspace_premium_rounded, size: 13, color: Colors.white),
          const SizedBox(width: 4),
          Text('Premium', style: AppText.caption(color: Colors.white).copyWith(fontWeight: FontWeight.w700, fontSize: 11)),
        ]),
      );
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        color: AppColors.surfacePressed,
        borderRadius: BorderRadius.circular(AppRadii.chip),
        border: Border.all(color: AppColors.borderSubtle),
      ),
      child: Text('Free', style: AppText.caption(color: AppColors.textSecondary).copyWith(fontWeight: FontWeight.w700, fontSize: 11)),
    );
  }
}

/// Slim blue gradient upsell banner (hidden by caller when premium).
class PremiumBanner extends StatelessWidget {
  final VoidCallback onTap;
  const PremiumBanner({super.key, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.fromLTRB(13, 11, 11, 11),
        decoration: BoxDecoration(
          gradient: const LinearGradient(begin: Alignment.centerLeft, end: Alignment.centerRight, colors: [AppColors.primaryDark, Color(0xFF3B82F6)]),
          borderRadius: BorderRadius.circular(AppRadii.card),
          boxShadow: [BoxShadow(color: AppColors.primary.withValues(alpha: 0.24), blurRadius: 14, offset: const Offset(0, 5))],
        ),
        child: Row(
          children: [
            const Icon(Icons.workspace_premium_rounded, color: Colors.white, size: 26),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('ByteBox Premium', style: AppText.body(color: Colors.white).copyWith(fontWeight: FontWeight.w700)),
                  const SizedBox(height: 1),
                  Text('Unlimited backup, no ads', style: AppText.caption(color: Colors.white.withValues(alpha: 0.9)).copyWith(fontSize: 11)),
                ],
              ),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(20)),
              child: Text('Upgrade', style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w800, fontSize: 11)),
            ),
          ],
        ),
      ),
    );
  }
}

/// One of two side-by-side promo mini cards (Invite, Byte AI).
class MiniPromoCard extends StatelessWidget {
  final IconData icon;
  final Color tint;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  const MiniPromoCard({super.key, required this.icon, required this.tint, required this.title, required this.subtitle, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return SolidCard(
      radius: AppRadii.card,
      padding: const EdgeInsets.fromLTRB(12, 11, 12, 11),
      onTap: onTap,
      child: Row(
        children: [
          Container(
            width: 34,
            height: 34,
            decoration: BoxDecoration(color: tint.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
            child: Icon(icon, color: tint, size: 19),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: AppColors.textPrimary).copyWith(fontWeight: FontWeight.w700)),
                const SizedBox(height: 1),
                Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: AppColors.textTertiary).copyWith(fontSize: 11)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// My Storage card: used/total numbers, thin progress bar, get-free-space link.
class StorageCard extends StatelessWidget {
  final User user;
  final VoidCallback onGetSpace;
  const StorageCard({super.key, required this.user, required this.onGetSpace});

  @override
  Widget build(BuildContext context) {
    final used = formatBytes(user.usedBytes);
    final total = user.unlimited ? 'Unlimited' : formatBytes(user.quotaBytes);
    final pct = (user.usedFraction * 100).round();

    return GlassCard(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.cloud_done_rounded, size: 18, color: AppColors.primary),
              const SizedBox(width: 7),
              Text('My Storage', style: AppText.title().copyWith(fontWeight: FontWeight.w700)),
              const Spacer(),
              GestureDetector(
                onTap: onGetSpace,
                behavior: HitTestBehavior.opaque,
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Text('Get free space', style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
                  const Icon(Icons.chevron_right_rounded, size: 16, color: AppColors.primary),
                ]),
              ),
            ],
          ),
          const SizedBox(height: 10),
          ClipRRect(
            borderRadius: BorderRadius.circular(6),
            child: LinearProgressIndicator(
              value: user.usedFraction,
              minHeight: 7,
              backgroundColor: AppColors.surfacePressed,
              valueColor: AlwaysStoppedAnimation(user.usedFraction > 0.9 ? AppColors.warning : AppColors.primary),
            ),
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Text('$used used', style: AppText.tabular(AppText.caption(color: AppColors.textSecondary)).copyWith(fontWeight: FontWeight.w600)),
              const Spacer(),
              Text(user.unlimited ? total : '$pct% of $total', style: AppText.tabular(AppText.caption(color: AppColors.textTertiary)).copyWith(fontSize: 11)),
            ],
          ),
        ],
      ),
    );
  }
}

/// One quick-action cell: small icon tile + label, optional badge (for Alerts).
class QuickActionCell extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final int badge;
  const QuickActionCell({super.key, required this.icon, required this.label, required this.onTap, this.badge = 0});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Column(
        children: [
          Stack(
            clipBehavior: Clip.none,
            children: [
              AuroraIconTile(icon: icon, size: 42, iconSize: 21),
              if (badge > 0)
                Positioned(
                  right: -3,
                  top: -3,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                    constraints: const BoxConstraints(minWidth: 15, minHeight: 15),
                    decoration: BoxDecoration(
                      color: AppColors.danger,
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(color: AppColors.canvas, width: 1.5),
                    ),
                    child: Text(
                      badge > 9 ? '9+' : '$badge',
                      textAlign: TextAlign.center,
                      style: AppText.number(9, weight: FontWeight.w700, color: Colors.white),
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 5),
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppText.caption(color: AppColors.textPrimary).copyWith(fontSize: 11, fontWeight: FontWeight.w600),
          ),
        ],
      ),
    );
  }
}

/// Full-width promo strip (hidden by caller when premium).
class PromoStrip extends StatelessWidget {
  final VoidCallback onTap;
  const PromoStrip({super.key, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return SolidCard(
      radius: AppRadii.card,
      padding: const EdgeInsets.fromLTRB(13, 11, 11, 11),
      onTap: onTap,
      child: Row(
        children: [
          Container(
            width: 34,
            height: 34,
            decoration: BoxDecoration(gradient: AppGradients.fab, borderRadius: BorderRadius.circular(10)),
            child: const Icon(Icons.rocket_launch_rounded, color: Colors.white, size: 19),
          ),
          const SizedBox(width: 11),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Go Premium', style: AppText.body(color: AppColors.textPrimary).copyWith(fontWeight: FontWeight.w700)),
                const SizedBox(height: 1),
                Text('Unlimited backup, no ads', style: AppText.caption(color: AppColors.textTertiary).copyWith(fontSize: 11)),
              ],
            ),
          ),
          const Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary, size: 20),
        ],
      ),
    );
  }
}

/// Tight "Recent files" header with a See-all affordance.
class SectionHeader extends StatelessWidget {
  final String title;
  final String actionLabel;
  final VoidCallback onAction;
  const SectionHeader({super.key, required this.title, required this.actionLabel, required this.onAction});

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Text(title, style: AppText.title().copyWith(fontWeight: FontWeight.w700)),
        const Spacer(),
        GestureDetector(
          onTap: onAction,
          behavior: HitTestBehavior.opaque,
          child: Text(actionLabel, style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
        ),
      ],
    );
  }
}
