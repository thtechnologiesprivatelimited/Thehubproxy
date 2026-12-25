import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';

/// Shared marketplace vocabulary. ByteCoin gold is deliberately the ONE warm
/// accent in an otherwise blue app — the coin should feel like currency the
/// moment you see it. Every changing number renders in AppText.number
/// (Space Grotesk tabular), per the app-wide rule.

/// ByteCoin gold. Local to the market feature; not a global token on purpose.
const kCoinGold = Color(0xFFF59E0B);
const kCoinGoldDeep = Color(0xFFD97706);
const kCoinGradient = LinearGradient(
  begin: Alignment.topLeft,
  end: Alignment.bottomRight,
  colors: [Color(0xFFFBBF24), kCoinGoldDeep],
);

/// '₹N' at the fixed 2-coins-per-rupee rate.
String coinsToInr(int coins) => '₹${(coins / 2).truncate()}';

/// The coin glyph: a gold circle with a white bolt (the "Byte" in ByteCoin).
class CoinIcon extends StatelessWidget {
  final double size;
  const CoinIcon({super.key, this.size = 18});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        gradient: kCoinGradient,
        boxShadow: [
          BoxShadow(color: kCoinGold.withValues(alpha: 0.35), blurRadius: size * 0.35, offset: Offset(0, size * 0.1)),
        ],
      ),
      child: Icon(Icons.bolt_rounded, color: Colors.white, size: size * 0.68),
    );
  }
}

/// Coin amount: gold glyph + tabular number (+ optional label suffix).
class CoinChip extends StatelessWidget {
  final int coins;
  final double size;
  final Color? color;
  final String suffix;
  const CoinChip({super.key, required this.coins, this.size = 15, this.color, this.suffix = ''});

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        CoinIcon(size: size + 3),
        SizedBox(width: size * 0.35),
        Text('$coins$suffix', style: AppText.number(size, weight: FontWeight.w700, color: color ?? AppColors.textPrimary)),
      ],
    );
  }
}

/// A price pill: soft gold tint, coin glyph, tabular amount.
class PriceTag extends StatelessWidget {
  final int coins;
  final double size;
  const PriceTag({super.key, required this.coins, this.size = 13});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.symmetric(horizontal: size * 0.7, vertical: size * 0.32),
      decoration: BoxDecoration(
        color: kCoinGold.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: kCoinGold.withValues(alpha: 0.28)),
      ),
      child: CoinChip(coins: coins, size: size, color: kCoinGoldDeep),
    );
  }
}

/// Full-bleed store cover with the shop avatar overlapping its bottom edge.
/// Works with zero images: the cover falls back to the aurora gradient and the
/// avatar to an initial on a gold tile — a fresh store still looks dressed.
class StoreCoverHeader extends StatelessWidget {
  final String name;
  final String? coverUrl;
  final String? avatarUrl;
  final bool hasCover;
  final bool hasAvatar;
  final double coverHeight;
  final double avatarSize;
  const StoreCoverHeader({
    super.key,
    required this.name,
    this.coverUrl,
    this.avatarUrl,
    this.hasCover = false,
    this.hasAvatar = false,
    this.coverHeight = 158,
    this.avatarSize = 76,
  });

  @override
  Widget build(BuildContext context) {
    final overlap = avatarSize / 2;
    return SizedBox(
      height: coverHeight + overlap,
      child: Stack(
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(AppRadii.card),
            child: SizedBox(
              height: coverHeight,
              width: double.infinity,
              child: hasCover && coverUrl != null
                  ? CachedNetworkImage(
                      imageUrl: coverUrl!,
                      fit: BoxFit.cover,
                      placeholder: (_, _) => Container(decoration: BoxDecoration(gradient: AppGradients.aurora)),
                      errorWidget: (_, _, _) => Container(decoration: BoxDecoration(gradient: AppGradients.aurora)),
                    )
                  : Container(decoration: BoxDecoration(gradient: AppGradients.aurora)),
            ),
          ),
          Positioned(
            left: 18,
            bottom: 0,
            child: Container(
              width: avatarSize,
              height: avatarSize,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: AppColors.surface,
                border: Border.all(color: AppColors.surface, width: 3.5),
                boxShadow: [cardShadow],
              ),
              child: ClipOval(
                child: hasAvatar && avatarUrl != null
                    ? CachedNetworkImage(
                        imageUrl: avatarUrl!,
                        fit: BoxFit.cover,
                        placeholder: (_, _) => _initialTile(),
                        errorWidget: (_, _, _) => _initialTile(),
                      )
                    : _initialTile(),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _initialTile() => Container(
        decoration: const BoxDecoration(gradient: kCoinGradient),
        alignment: Alignment.center,
        child: Text(
          name.isEmpty ? '?' : name.characters.first.toUpperCase(),
          style: AppText.h1(color: Colors.white).copyWith(fontWeight: FontWeight.w800),
        ),
      );
}

/// One ledger line: kind glyph, label, date, signed tabular delta.
class LedgerRow extends StatelessWidget {
  final CoinLedgerEntry entry;
  const LedgerRow({super.key, required this.entry});

  static const _labels = {
    'pack_purchase': 'Coins purchased',
    'pack_refund': 'Purchase refunded',
    'item_purchase': 'Item purchased',
    'item_sale': 'Sale earnings',
    'withdrawal_hold': 'Withdrawal requested',
    'withdrawal_rejected': 'Withdrawal returned',
    'admin_adjust': 'Adjustment',
  };

  static const _icons = {
    'pack_purchase': Icons.add_card_rounded,
    'pack_refund': Icons.replay_rounded,
    'item_purchase': Icons.shopping_bag_rounded,
    'item_sale': Icons.storefront_rounded,
    'withdrawal_hold': Icons.north_east_rounded,
    'withdrawal_rejected': Icons.south_west_rounded,
    'admin_adjust': Icons.tune_rounded,
  };

  @override
  Widget build(BuildContext context) {
    final positive = entry.delta >= 0;
    final when = DateTime.tryParse(entry.createdAt ?? '')?.toLocal();
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 9),
      child: Row(
        children: [
          AuroraIconTile(icon: _icons[entry.kind] ?? Icons.swap_horiz_rounded, size: 38, iconSize: 18),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(_labels[entry.kind] ?? entry.kind, style: AppText.body().copyWith(fontWeight: FontWeight.w600)),
                if (when != null)
                  Text(_shortDate(when), style: AppText.caption(color: AppColors.textTertiary)),
              ],
            ),
          ),
          Text(
            '${positive ? '+' : ''}${entry.delta}',
            style: AppText.number(15, weight: FontWeight.w700, color: positive ? AppColors.success : AppColors.danger),
          ),
        ],
      ),
    );
  }
}

String _shortDate(DateTime d) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${d.day} ${months[d.month - 1]} · ${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';
}

/// Kind → glyph for item tiles (folder gets a special bundle look).
IconData marketItemIcon(String kind) {
  switch (kind) {
    case 'folder':
      return Icons.folder_zip_rounded;
    case 'video':
      return Icons.play_circle_fill_rounded;
    case 'image':
      return Icons.image_rounded;
    case 'audio':
      return Icons.music_note_rounded;
    case 'doc':
      return Icons.description_rounded;
    case 'archive':
      return Icons.archive_rounded;
    case 'app':
      return Icons.android_rounded;
    default:
      return Icons.insert_drive_file_rounded;
  }
}

/// A small centred empty state used across market lists.
class MarketEmpty extends StatelessWidget {
  final IconData icon;
  final String title;
  final String? subtitle;
  const MarketEmpty({super.key, required this.icon, required this.title, this.subtitle});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 28),
      child: Column(
        children: [
          Icon(icon, size: 38, color: AppColors.textTertiary),
          const SizedBox(height: 10),
          Text(title, style: AppText.body(color: AppColors.textSecondary).copyWith(fontWeight: FontWeight.w600)),
          if (subtitle != null) ...[
            const SizedBox(height: 4),
            Text(subtitle!, textAlign: TextAlign.center, style: AppText.caption(color: AppColors.textTertiary)),
          ],
        ],
      ),
    );
  }
}
