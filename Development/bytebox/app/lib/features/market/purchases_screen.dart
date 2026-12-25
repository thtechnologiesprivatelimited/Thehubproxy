import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../files/file_actions.dart';
import '../files/folder_screen.dart';
import 'market_providers.dart';
import 'market_widgets.dart';

/// Everything I've bought on the marketplace. Each order opens straight into
/// the delivered copy — a folder pushes the folder screen, a single file opens
/// with the normal file actions. Delivery itself lives in Files › Purchases.
class PurchasesScreen extends ConsumerWidget {
  const PurchasesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final purchases = ref.watch(myPurchasesProvider);
    return AuroraScaffold(
      appBar: AppBar(title: Text('My purchases', style: AppText.title())),
      body: purchases.when(
        loading: () => Center(child: CircularProgressIndicator(color: AppColors.primary)),
        error: (e, _) => _ErrorState(
          message: apiErrorMessage(e),
          onRetry: () => ref.invalidate(myPurchasesProvider),
        ),
        data: (orders) => RefreshIndicator(
          color: AppColors.primary,
          backgroundColor: AppColors.surface,
          onRefresh: () async => ref.invalidate(myPurchasesProvider),
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
            children: [
              if (orders.isEmpty)
                const Padding(
                  padding: EdgeInsets.only(top: 80),
                  child: MarketEmpty(
                    icon: Icons.shopping_bag_outlined,
                    title: 'Nothing here yet',
                    subtitle:
                        'Items you buy are delivered straight into your ByteBox › Purchases folder and appear here.',
                  ),
                )
              else
                for (var i = 0; i < orders.length; i++)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _PurchaseCard(order: orders[i])
                        .animate()
                        .fadeIn(duration: AppDur.entrance, delay: (40 * i).ms)
                        .slideY(begin: 0.05, curve: Curves.easeOutCubic),
                  ),
            ],
          ),
        ),
      ),
    );
  }
}

/// One order: what it is, where it came from, what it cost — and an Open
/// action that jumps straight to the delivered copy.
class _PurchaseCard extends ConsumerWidget {
  final MarketOrderItem order;
  const _PurchaseCard({required this.order});

  bool get _openable => order.deliveredFolderId != null || order.files.isNotEmpty;

  void _open(BuildContext context, WidgetRef ref) {
    final folderId = order.deliveredFolderId;
    if (folderId != null) {
      Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => FolderScreen(folderId: folderId, title: order.itemTitle),
      ));
      return;
    }
    if (order.files.isEmpty) return;
    final f = order.files.first;
    openFile(
      context,
      ref,
      FileItem(
        id: f.id,
        name: f.name,
        sizeBytes: f.sizeBytes,
        kind: _fileKind(f.kind),
        status: 'ready',
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final from = order.storeName.isEmpty ? '' : 'from ${order.storeName}';
    final when = _shortDate(order.createdAt);
    final subtitle = [from, when].where((s) => s.isNotEmpty).join(' · ');
    return GlassCard(
      padding: const EdgeInsets.fromLTRB(14, 14, 14, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const AuroraIconTile(icon: Icons.shopping_bag_rounded, size: 44),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      order.itemTitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.body().copyWith(fontWeight: FontWeight.w600),
                    ),
                    if (subtitle.isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(
                        subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppText.tabular(AppText.caption(color: AppColors.textTertiary)),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 10),
              PriceTag(coins: order.priceCoins),
            ],
          ),
          const SizedBox(height: 10),
          Container(height: 1, color: AppColors.divider),
          const SizedBox(height: 6),
          Row(
            children: [
              if (_openable)
                TextButton(
                  onPressed: () => _open(context, ref),
                  style: TextButton.styleFrom(
                    backgroundColor: AppColors.bannerTint,
                    padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 8),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(999)),
                  ),
                  child: Text(
                    'Open',
                    style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700),
                  ),
                )
              else
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Text('Delivered to Purchases', style: AppText.caption(color: AppColors.textSecondary)),
                ),
              const Spacer(),
              Text('in Files › Purchases', style: AppText.caption(color: AppColors.textTertiary)),
            ],
          ),
        ],
      ),
    );
  }
}

/// Centred failure state with a retry that re-fires the provider.
class _ErrorState extends StatelessWidget {
  final String message;
  final VoidCallback onRetry;
  const _ErrorState({required this.message, required this.onRetry});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(message, textAlign: TextAlign.center, style: AppText.caption(color: AppColors.textSecondary)),
            const SizedBox(height: 8),
            TextButton(
              onPressed: onRetry,
              child: Text('Retry', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
            ),
          ],
        ),
      ),
    );
  }
}

/// The public [FileKind] parse ([FileItem.fromJson]'s helper is private).
FileKind _fileKind(String s) => FileKind.values.firstWhere(
      (k) => k.name == s,
      orElse: () => FileKind.other,
    );

/// '14 Jun' from an ISO timestamp; empty when absent/unparseable.
String _shortDate(String? iso) {
  final d = DateTime.tryParse(iso ?? '')?.toLocal();
  if (d == null) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${d.day} ${months[d.month - 1]}';
}
