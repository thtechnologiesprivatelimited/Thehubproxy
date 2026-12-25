import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../ads/ads_manager.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';

/// Server kill-switches for the marketplace surface. `market` gates the whole
/// tab (center button swaps back to Byte AI when off); `coins` gates buying;
/// `earn` gates Watch & Earn / Refer & Earn. All fail CLOSED on any error — a
/// dark launch that flickers on is a leak.
final marketFlagsProvider =
    FutureProvider.autoDispose<({bool market, bool coins, bool earn})>((ref) async {
  try {
    final cfg = await ref.read(apiClientProvider).serverConfig();
    // Piggyback: this is the one /v1/config fetch every session makes (shell
    // mount), so it also carries the ad knobs — the remote ads kill switch
    // would otherwise be served by the API and read by nobody. Ads fail OPEN
    // (the catch below leaves AdsManager on its defaults), unlike the market
    // flags which fail closed.
    AdsManager.instance.applyServerConfig(cfg);
    return (
      market: (cfg['market_enabled'] as bool?) ?? false,
      coins: (cfg['coins_enabled'] as bool?) ?? false,
      earn: (cfg['earn_enabled'] as bool?) ?? false,
    );
  } catch (_) {
    return (market: false, coins: false, earn: false);
  }
});

final earnStatusProvider = FutureProvider.autoDispose<EarnStatus>(
    (ref) => ref.read(apiClientProvider).earnStatus());

final walletProvider = FutureProvider.autoDispose<Wallet>(
    (ref) => ref.read(apiClientProvider).getWallet());

final walletLedgerProvider = FutureProvider.autoDispose<List<CoinLedgerEntry>>(
    (ref) => ref.read(apiClientProvider).walletLedger());

final coinPacksProvider = FutureProvider.autoDispose<List<CoinPack>>(
    (ref) => ref.read(apiClientProvider).coinPacks());

/// Null = the user has not created a store yet (the create CTA state).
final myStoreProvider = FutureProvider.autoDispose<MyStore?>(
    (ref) => ref.read(apiClientProvider).myStore());

final unlockedStoresProvider = FutureProvider.autoDispose<List<UnlockedStore>>(
    (ref) => ref.read(apiClientProvider).listUnlockedStores());

final myPurchasesProvider = FutureProvider.autoDispose<List<MarketOrderItem>>(
    (ref) => ref.read(apiClientProvider).myPurchases());

final storeSalesProvider = FutureProvider.autoDispose<List<StoreSale>>(
    (ref) => ref.read(apiClientProvider).storeSales());

final withdrawalsProvider = FutureProvider.autoDispose<List<Withdrawal>>(
    (ref) => ref.read(apiClientProvider).listWithdrawals());

final storeByTokenProvider = FutureProvider.autoDispose
    .family<MarketStoreView, String>(
        (ref, token) => ref.read(apiClientProvider).getMarketStore(token));

/// Invalidate everything a purchase or wallet mutation can move.
void invalidateMarket(WidgetRef ref) {
  ref.invalidate(walletProvider);
  ref.invalidate(walletLedgerProvider);
  ref.invalidate(myPurchasesProvider);
  ref.invalidate(myStoreProvider);
  ref.invalidate(storeSalesProvider);
  ref.invalidate(earnStatusProvider);
}
