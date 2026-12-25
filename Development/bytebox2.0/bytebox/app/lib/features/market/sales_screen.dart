import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import 'market_providers.dart';
import 'market_widgets.dart';

/// The seller's order book: a totals card up top, then every sale with the
/// buyer, the date, and the 70% cut that actually landed in the wallet.
class SalesScreen extends ConsumerWidget {
  const SalesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final sales = ref.watch(storeSalesProvider);
    return AuroraScaffold(
      appBar: AppBar(title: Text('Sales', style: AppText.title())),
      body: sales.when(
        loading: () => Center(child: CircularProgressIndicator(color: AppColors.primary)),
        error: (e, _) => _ErrorState(
          message: apiErrorMessage(e),
          onRetry: () => ref.invalidate(storeSalesProvider),
        ),
        data: (orders) {
          final earned = orders.fold<int>(0, (sum, s) => sum + s.sellerCoins);
          return RefreshIndicator(
            color: AppColors.primary,
            backgroundColor: AppColors.surface,
            onRefresh: () async => ref.invalidate(storeSalesProvider),
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
              children: [
                _SummaryCard(orders: orders.length, earnedCoins: earned)
                    .animate()
                    .fadeIn(duration: AppDur.entrance)
                    .slideY(begin: 0.05, curve: Curves.easeOutCubic),
                const SizedBox(height: 18),
                const SectionEyebrow('Orders'),
                if (orders.isEmpty)
                  const MarketEmpty(
                    icon: Icons.storefront_outlined,
                    title: 'No sales yet',
                    subtitle: 'Share your store link so buyers can find you.',
                  )
                else
                  for (var i = 0; i < orders.length; i++)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: _SaleRow(sale: orders[i])
                          .animate()
                          .fadeIn(duration: AppDur.entrance, delay: (40 * i).ms)
                          .slideY(begin: 0.05, curve: Curves.easeOutCubic),
                    ),
              ],
            ),
          );
        },
      ),
    );
  }
}

/// Orders count + coins earned, side by side. White card, gold only on the
/// coin chip — the currency accent stays scoped to the coin itself.
class _SummaryCard extends StatelessWidget {
  final int orders;
  final int earnedCoins;
  const _SummaryCard({required this.orders, required this.earnedCoins});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 18),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('ORDERS', style: AppText.overline(color: AppColors.textTertiary)),
                const SizedBox(height: 6),
                Text('$orders', style: AppText.number(22, weight: FontWeight.w800)),
              ],
            ),
          ),
          Container(width: 1, height: 40, color: AppColors.divider),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('EARNED', style: AppText.overline(color: AppColors.textTertiary)),
                const SizedBox(height: 6),
                CoinChip(coins: earnedCoins, size: 20),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// One sale: what sold, who bought it, my cut (green, +) and the platform fee.
class _SaleRow extends StatelessWidget {
  final StoreSale sale;
  const _SaleRow({required this.sale});

  @override
  Widget build(BuildContext context) {
    final when = _shortDate(sale.createdAt);
    // Buyer name, then their @handle when the server sends one (older payloads
    // carry only the name), then the date.
    final handle = (sale.buyerUsername?.isNotEmpty ?? false) ? '@${sale.buyerUsername}' : '';
    final subtitle = [sale.buyerName, handle, when].where((s) => s.isNotEmpty).join(' · ');
    return SolidCard(
      padding: const EdgeInsets.fromLTRB(12, 12, 14, 12),
      child: Row(
        children: [
          const AuroraIconTile(icon: Icons.storefront_rounded, size: 40, iconSize: 19),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  sale.itemTitle,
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
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const CoinIcon(size: 13),
                  const SizedBox(width: 4),
                  Text(
                    '+${sale.sellerCoins}',
                    style: AppText.number(15, weight: FontWeight.w700, color: AppColors.success),
                  ),
                ],
              ),
              const SizedBox(height: 2),
              Text(
                'fee ${sale.feeCoins}',
                style: AppText.tabular(AppText.caption(color: AppColors.textTertiary)),
              ),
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

/// '14 Jun' from an ISO timestamp; empty when absent/unparseable.
String _shortDate(String? iso) {
  final d = DateTime.tryParse(iso ?? '')?.toLocal();
  if (d == null) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${d.day} ${months[d.month - 1]}';
}
