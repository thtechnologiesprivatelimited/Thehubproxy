import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:purchases_flutter/purchases_flutter.dart' show StoreProduct;

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../billing/purchases_service.dart';
import 'coins_service.dart';
import 'market_providers.dart';
import 'market_widgets.dart';
import 'withdraw_screen.dart';

/// The ByteCoin wallet: balance hero, coin packs, withdraw entry and the
/// activity ledger. Buying goes through [CoinsService]; success is a server
/// wallet credit, never a local optimistic bump.
class WalletScreen extends ConsumerStatefulWidget {
  const WalletScreen({super.key});

  @override
  ConsumerState<WalletScreen> createState() => _WalletScreenState();
}

class _WalletScreenState extends ConsumerState<WalletScreen> {
  /// Live store products keyed by bare product id; a miss falls back to the
  /// pack's editorial ₹ price, never an empty tile.
  Map<String, StoreProduct> _products = const {};

  /// Product id of the pack being bought, or null. One purchase at a time —
  /// every pack card disables while any buy is in flight.
  String? _buyingId;

  @override
  void initState() {
    super.initState();
    _loadPrices();
  }

  Future<void> _loadPrices() async {
    try {
      final packs = await ref.read(coinPacksProvider.future);
      final products = await ref.read(coinsServiceProvider).loadProducts(packs);
      if (!mounted) return;
      setState(() => _products = Map.of(products));
    } catch (_) {
      // Fallback prices on the tiles cover this; nothing to surface.
    }
  }

  Future<void> _buy(CoinPack pack) async {
    if (_buyingId != null) return;
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _buyingId = pack.productId);
    final outcome = await ref.read(coinsServiceProvider).buyPack(pack);
    if (!mounted) return;
    setState(() => _buyingId = null);
    switch (outcome.status) {
      case PurchaseStatus.success:
        invalidateMarket(ref);
        messenger.showSnackBar(SnackBar(
          behavior: SnackBarBehavior.floating,
          backgroundColor: AppColors.success,
          content: const Text('Coins added to your wallet ⚡'),
        ));
      case PurchaseStatus.pending:
        messenger.showSnackBar(SnackBar(
          behavior: SnackBarBehavior.floating,
          backgroundColor: AppColors.warning,
          content: Text(outcome.message ?? 'Your payment is processing.'),
        ));
      case PurchaseStatus.cancelled:
        break; // user backed out — nothing to report
      case PurchaseStatus.failed:
      case PurchaseStatus.unavailable:
        messenger.showSnackBar(SnackBar(
          behavior: SnackBarBehavior.floating,
          backgroundColor: AppColors.danger,
          content: Text(outcome.message ?? 'Purchase could not be completed.'),
        ));
    }
  }

  Future<void> _refresh() async {
    ref.invalidate(walletProvider);
    ref.invalidate(walletLedgerProvider);
    ref.invalidate(coinPacksProvider);
    ref.invalidate(withdrawalsProvider);
  }

  @override
  Widget build(BuildContext context) {
    final walletAsync = ref.watch(walletProvider);
    return AuroraScaffold(
      appBar: AppBar(title: Text('ByteCoin Wallet', style: AppText.title())),
      body: walletAsync.when(
        loading: () =>
            Center(child: CircularProgressIndicator(color: AppColors.primary)),
        error: (e, _) => _errorState(e),
        data: _content,
      ),
    );
  }

  Widget _errorState(Object e) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.wallet_rounded, size: 38, color: AppColors.textTertiary),
          const SizedBox(height: 12),
          Text(apiErrorMessage(e, fallback: 'Could not load your wallet.'),
              textAlign: TextAlign.center,
              style: AppText.body(color: AppColors.textSecondary)),
          const SizedBox(height: 4),
          TextButton(
            onPressed: () => ref.invalidate(walletProvider),
            child: Text('Retry',
                style: AppText.body(color: AppColors.primary)
                    .copyWith(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
  }

  Widget _content(Wallet wallet) {
    final coinsEnabled =
        ref.watch(marketFlagsProvider).asData?.value.coins ?? false;
    final blocks = <Widget>[
      _hero(wallet),
      _stats(wallet),
      _getCoins(coinsEnabled),
      _withdrawEntry(wallet),
      _activity(),
    ];
    return RefreshIndicator(
      color: AppColors.primary,
      backgroundColor: AppColors.surface,
      onRefresh: _refresh,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
        children: [
          for (var i = 0; i < blocks.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 18),
              child: blocks[i],
            )
                .animate()
                .fadeIn(duration: AppDur.entrance, delay: (40 * i).ms)
                .slideY(begin: 0.05, curve: Curves.easeOutCubic),
        ],
      ),
    );
  }

  // ── Hero ──────────────────────────────────────────────────────────────────

  Widget _hero(Wallet wallet) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        gradient: AppGradients.aurora,
        borderRadius: BorderRadius.circular(AppRadii.card + 4),
        boxShadow: [
          auroraGlow(AppColors.accentIndigo,
              opacity: 0.28, blur: 28, offset: const Offset(0, 12)),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 5),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.18),
              borderRadius: BorderRadius.circular(AppRadii.chip),
              border: Border.all(color: Colors.white.withValues(alpha: 0.25)),
            ),
            child:
                Text('BYTECOIN BALANCE', style: AppText.overline(color: Colors.white)),
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              const CoinIcon(size: 30),
              const SizedBox(width: 12),
              Text('${wallet.balance}',
                  style: AppText.number(40,
                      weight: FontWeight.w800, color: Colors.white)),
            ],
          ),
          const SizedBox(height: 4),
          Text('≈ ${coinsToInr(wallet.balance)} · 1 ₹ = 2 coins',
              style: AppText.caption(color: Colors.white70)),
          if (wallet.inDebt) ...[
            const SizedBox(height: 12),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: AppColors.danger.withValues(alpha: 0.25),
                borderRadius: BorderRadius.circular(AppRadii.chip),
              ),
              child: Text(
                'Balance owed — buy a coin pack to restore your wallet. Spending is paused.',
                style: AppText.caption(color: Colors.white)
                    .copyWith(fontWeight: FontWeight.w600),
              ),
            ),
          ],
          if (wallet.pendingWithdrawalCoins > 0) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.16),
                borderRadius: BorderRadius.circular(999),
                border: Border.all(color: Colors.white.withValues(alpha: 0.22)),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('${wallet.pendingWithdrawalCoins}',
                      style: AppText.number(12,
                          weight: FontWeight.w700, color: Colors.white)),
                  Text(' coins in withdrawal',
                      style: AppText.caption(color: Colors.white)),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  // ── Stats ─────────────────────────────────────────────────────────────────

  Widget _stats(Wallet wallet) {
    return Row(
      children: [
        Expanded(child: _statTile('Earned', wallet.totalEarned)),
        const SizedBox(width: 12),
        Expanded(child: _statTile('Spent', wallet.totalSpent)),
      ],
    );
  }

  Widget _statTile(String label, int value) {
    return GlassCard(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('$value', style: AppText.number(20, weight: FontWeight.w800)),
          const SizedBox(height: 2),
          Text(label, style: AppText.caption(color: AppColors.textTertiary)),
        ],
      ),
    );
  }

  // ── Get coins ─────────────────────────────────────────────────────────────

  Widget _getCoins(bool enabled) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionEyebrow('GET COINS'),
        if (!enabled)
          GlassCard(
            child: Row(
              children: [
                Icon(Icons.hourglass_top_rounded,
                    size: 20, color: AppColors.textTertiary),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    'Coin purchases are temporarily unavailable. Please check back soon.',
                    style: AppText.body(color: AppColors.textSecondary),
                  ),
                ),
              ],
            ),
          )
        else
          ref.watch(coinPacksProvider).when(
                data: (packs) => GridView.count(
                  crossAxisCount: 2,
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  crossAxisSpacing: 12,
                  mainAxisSpacing: 12,
                  childAspectRatio: 1.2,
                  children: [for (final p in packs) _packCard(p)],
                ),
                loading: () => Padding(
                  padding: const EdgeInsets.all(24),
                  child: Center(
                      child:
                          CircularProgressIndicator(color: AppColors.primary)),
                ),
                error: (e, _) => GlassCard(
                  child: Text(apiErrorMessage(e),
                      style: AppText.caption(color: AppColors.textSecondary)),
                ),
              ),
      ],
    );
  }

  Widget _packCard(CoinPack pack) {
    final buyingThis = _buyingId == pack.productId;
    final price = _products[pack.productId]?.priceString ?? pack.fallbackPrice;
    final best = pack.coins == 1000;
    return GlassCard(
      padding: const EdgeInsets.all(12),
      onTap: _buyingId != null ? null : () => _buy(pack),
      child: Stack(
        children: [
          Center(
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const CoinIcon(size: 34),
                  const SizedBox(height: 6),
                  Text('${pack.coins}',
                      style: AppText.number(24, weight: FontWeight.w800)),
                  Text('coins',
                      style: AppText.caption(color: AppColors.textTertiary)),
                  const SizedBox(height: 6),
                  SizedBox(
                    height: 20,
                    child: buyingThis
                        ? Center(
                            child: SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(
                                  strokeWidth: 2, color: AppColors.primary),
                            ),
                          )
                        : Text(price,
                            style: AppText.number(15,
                                weight: FontWeight.w700,
                                color: AppColors.textSecondary)),
                  ),
                ],
              ),
            ),
          ),
          if (best)
            Positioned(
              top: 0,
              right: 0,
              child: Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                decoration: BoxDecoration(
                  color: kCoinGold.withValues(alpha: 0.15),
                  borderRadius: BorderRadius.circular(999),
                  border:
                      Border.all(color: kCoinGold.withValues(alpha: 0.35)),
                ),
                child: Text(
                  'BEST VALUE',
                  style: AppText.overline(color: kCoinGoldDeep)
                      .copyWith(fontSize: 8.5, letterSpacing: 0.8),
                ),
              ),
            ),
        ],
      ),
    );
  }

  // ── Withdraw entry ────────────────────────────────────────────────────────

  Widget _withdrawEntry(Wallet wallet) {
    return GlassCard(
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute(builder: (_) => const WithdrawScreen()),
      ),
      child: Row(
        children: [
          const AuroraIconTile(icon: Icons.north_east_rounded),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Withdraw earnings',
                    style:
                        AppText.body().copyWith(fontWeight: FontWeight.w600)),
                const SizedBox(height: 2),
                Text(
                  wallet.canWithdraw
                      ? 'Minimum 1000 coins · paid in USDT'
                      : 'You need at least 1000 coins to withdraw',
                  style: AppText.caption(color: AppColors.textTertiary),
                ),
              ],
            ),
          ),
          Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
        ],
      ),
    );
  }

  // ── Activity ──────────────────────────────────────────────────────────────

  Widget _activity() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionEyebrow('ACTIVITY'),
        GlassCard(
          child: ref.watch(walletLedgerProvider).when(
                data: (entries) => entries.isEmpty
                    ? const MarketEmpty(
                        icon: Icons.receipt_long_rounded,
                        title: 'No activity yet',
                        subtitle:
                            'Coin purchases, sales and spending show up here.',
                      )
                    : Column(
                        children: [
                          for (var i = 0; i < entries.length; i++) ...[
                            LedgerRow(entry: entries[i]),
                            if (i != entries.length - 1)
                              Divider(
                                  height: 1,
                                  thickness: 1,
                                  color: AppColors.divider),
                          ],
                        ],
                      ),
                loading: () => Padding(
                  padding: const EdgeInsets.all(24),
                  child: Center(
                      child:
                          CircularProgressIndicator(color: AppColors.primary)),
                ),
                error: (e, _) => Text(apiErrorMessage(e),
                    style: AppText.caption(color: AppColors.textSecondary)),
              ),
        ),
      ],
    );
  }
}
