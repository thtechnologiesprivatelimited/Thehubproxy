import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'market_providers.dart';
import 'market_widgets.dart';
import 'purchases_screen.dart';
import 'wallet_screen.dart';

/// A storefront opened by its secret link (`/store/<token>`): cover, shop
/// photo, and the item grid with coin prices. Opening it records the store in
/// the caller's "unlocked" list so it reappears in the Marketplace tab.
///
/// Same skeleton as ShareScreen: one-shot future in the field initializer, a
/// calm "Link unavailable" state for revoked/wrong tokens.
class StoreScreen extends ConsumerStatefulWidget {
  final String token;
  const StoreScreen({super.key, required this.token});

  @override
  ConsumerState<StoreScreen> createState() => _StoreScreenState();
}

class _StoreScreenState extends ConsumerState<StoreScreen> {
  late final Future<MarketStoreView> _future =
      ref.read(apiClientProvider).getMarketStore(widget.token);

  @override
  void initState() {
    super.initState();
    // A storefront is where the balance is about to matter, and a webhook
    // credit may have landed while the cached wallet was 0 — always re-fetch.
    // Deferred a frame: invalidating during the first build of this route
    // dirties widgets that are mid-build (Riverpod's setState-during-build
    // assert, red-screens in debug).
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.invalidate(walletProvider);
    });
    // Remember this store for the Marketplace tab. Fire-and-forget: a signed
    // out web-preview visitor or a network blip must not break browsing.
    if (ref.read(sessionProvider).user != null) {
      unawaited(() async {
        try {
          await ref.read(apiClientProvider).unlockStore(widget.token);
          ref.invalidate(unlockedStoresProvider);
        } catch (_) {/* best effort */}
      }());
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: BackButton(color: AppColors.textPrimary),
        title: Text('Store', style: AppText.title()),
      ),
      body: FutureBuilder<MarketStoreView>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator(strokeWidth: 2.4));
          }
          if (snap.hasError || !snap.hasData) {
            return _unavailable();
          }
          return _storefront(snap.data!);
        },
      ),
    );
  }

  Widget _unavailable() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.link_off_rounded, size: 40, color: AppColors.textTertiary),
            const SizedBox(height: 12),
            Text('Store unavailable', style: AppText.title()),
            const SizedBox(height: 6),
            Text(
              'This link is invalid, or the store was closed.',
              textAlign: TextAlign.center,
              style: AppText.body(color: AppColors.textSecondary),
            ),
          ],
        ),
      ),
    );
  }

  /// "by Asha · @asha" — the seller's chosen name plus their @handle, which is
  /// what a buyer can actually search for. Either half may be missing.
  String _sellerLine(MarketStoreView store) {
    final name = store.ownerName.isEmpty ? '' : 'by ${store.ownerName}';
    final handle = (store.ownerUsername?.isNotEmpty ?? false) ? '@${store.ownerUsername}' : '';
    if (name.isEmpty && handle.isEmpty) return 'ByteBox seller';
    if (name.isEmpty) return handle;
    if (handle.isEmpty) return name;
    return '$name · $handle';
  }

  Widget _storefront(MarketStoreView store) {
    final api = ref.read(apiClientProvider);
    final owned = ref.watch(myPurchasesProvider).asData?.value.map((o) => o.itemId).toSet() ?? const <String>{};
    final wallet = ref.watch(walletProvider).asData?.value;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
      children: [
        StoreCoverHeader(
          name: store.name,
          hasCover: store.hasCover,
          hasAvatar: store.hasAvatar,
          coverUrl: api.storeCoverUrl(store.token),
          avatarUrl: api.storeAvatarUrl(store.token),
        ).animate().fadeIn(duration: AppDur.entrance),
        const SizedBox(height: 10),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(store.name, style: AppText.h1()),
              const SizedBox(height: 3),
              Row(
                children: [
                  Icon(Icons.verified_user_rounded, size: 14, color: AppColors.primary),
                  const SizedBox(width: 4),
                  Flexible(
                    child: Text(
                      _sellerLine(store),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.caption(color: AppColors.textSecondary),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Text('·  ${store.itemCount} item${store.itemCount == 1 ? '' : 's'}',
                      style: AppText.caption(color: AppColors.textTertiary)),
                ],
              ),
              if (store.description.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(store.description, style: AppText.body(color: AppColors.textSecondary)),
              ],
            ],
          ),
        ).animate().fadeIn(duration: AppDur.entrance, delay: 40.ms),
        const SizedBox(height: 14),
        // Wallet strip: the buyer's balance right where the prices are.
        GlassCard(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute(builder: (_) => const WalletScreen()),
          ),
          child: Row(
            children: [
              Expanded(
                child: Text('Your balance', style: AppText.body(color: AppColors.textSecondary)),
              ),
              CoinChip(coins: wallet?.balance ?? 0, size: 15),
              const SizedBox(width: 6),
              Text('· Get coins', style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
            ],
          ),
        ).animate().fadeIn(duration: AppDur.entrance, delay: 70.ms),
        const SizedBox(height: 18),
        if (store.items.isEmpty)
          const GlassCard(
            child: MarketEmpty(
              icon: Icons.storefront_outlined,
              title: 'Nothing for sale yet',
              subtitle: 'The seller has not listed any items. Check back later.',
            ),
          )
        else
          GridView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: 2,
              crossAxisSpacing: 12,
              mainAxisSpacing: 12,
              childAspectRatio: 0.78,
            ),
            itemCount: store.items.length,
            itemBuilder: (context, i) {
              final it = store.items[i];
              return _ItemCard(
                item: it,
                token: store.token,
                owned: owned.contains(it.id),
                onTap: () => _openBuySheet(store, it, owned.contains(it.id)),
              )
                  .animate()
                  .fadeIn(duration: AppDur.entrance, delay: (60 + 40 * (i % 6)).ms)
                  .slideY(begin: 0.06, curve: Curves.easeOutCubic);
            },
          ),
      ],
    );
  }

  Future<void> _openBuySheet(MarketStoreView store, StoreItemView item, bool owned) async {
    final bought = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _BuySheet(store: store, item: item, owned: owned),
    );
    if (bought == true && mounted) {
      invalidateMarket(ref);
    }
  }
}

class _ItemCard extends StatelessWidget {
  final StoreItemView item;
  final String token;
  final bool owned;
  final VoidCallback onTap;
  const _ItemCard({required this.item, required this.token, required this.owned, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      onTap: onTap,
      padding: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Stack(
              fit: StackFit.expand,
              children: [
                ClipRRect(
                  borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadii.card)),
                  child: item.hasPoster
                      ? Consumer(builder: (context, ref, _) {
                          final api = ref.read(apiClientProvider);
                          return CachedNetworkImage(
                            imageUrl: api.storeItemPosterUrl(token, item.id),
                            fit: BoxFit.cover,
                            placeholder: (_, _) => _glyphTile(),
                            errorWidget: (_, _, _) => _glyphTile(),
                          );
                        })
                      : _glyphTile(),
                ),
                if (owned)
                  Positioned(
                    top: 8,
                    right: 8,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                      decoration: BoxDecoration(
                        color: AppColors.success,
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text('OWNED',
                          style: AppText.caption(color: Colors.white).copyWith(fontSize: 9, fontWeight: FontWeight.w800, letterSpacing: 0.8)),
                    ),
                  ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(item.title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.body().copyWith(fontWeight: FontWeight.w700)),
                const SizedBox(height: 3),
                Text(
                  item.isFolder ? 'Folder bundle' : formatBytes(item.sizeBytes),
                  style: AppText.caption(color: AppColors.textTertiary),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    PriceTag(coins: item.priceCoins, size: 12),
                    const Spacer(),
                    if (item.salesCount > 0)
                      Text('${item.salesCount} sold', style: AppText.caption(color: AppColors.textTertiary)),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _glyphTile() => Container(
        decoration: BoxDecoration(gradient: AppGradients.iconTile),
        child: Center(child: Icon(marketItemIcon(item.kind), size: 40, color: AppColors.primary)),
      );
}

/// The purchase sheet: price vs balance, one honest button. On success it
/// flips into a delivered state pointing at Files › Purchases.
class _BuySheet extends ConsumerStatefulWidget {
  final MarketStoreView store;
  final StoreItemView item;
  final bool owned;
  const _BuySheet({required this.store, required this.item, required this.owned});

  @override
  ConsumerState<_BuySheet> createState() => _BuySheetState();
}

class _BuySheetState extends ConsumerState<_BuySheet> {
  bool _buying = false;
  PurchaseReceipt? _receipt;
  String? _error;

  Future<void> _buy() async {
    if (_buying) return; // re-tap guard; the server's unique index backstops
    setState(() {
      _buying = true;
      _error = null;
    });
    try {
      final receipt = await ref
          .read(apiClientProvider)
          .buyStoreItem(widget.item.id, expectedPriceCoins: widget.item.priceCoins);
      if (!mounted) return;
      setState(() {
        _buying = false;
        _receipt = receipt;
      });
    } on DioException catch (e) {
      if (!mounted) return;
      setState(() {
        _buying = false;
        _error = _friendly(e);
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _buying = false;
        _error = 'Purchase failed. Nothing was charged.';
      });
    }
  }

  String _friendly(DioException e) {
    // A timeout is NOT a failure: the server transaction may have completed.
    if (e.type == DioExceptionType.receiveTimeout) {
      return 'This is taking longer than usual. Check My purchases before retrying — '
          'you are never charged twice for the same item.';
    }
    final code = ((e.response?.data as Map?)?['error'] as Map?)?['code'] as String?;
    switch (code) {
      case 'insufficient_coins':
        return 'Not enough ByteCoins for this item.';
      case 'already_purchased':
        return 'You already own this item — check My purchases.';
      case 'own_item':
        return 'This is your own store.';
      case 'quota_exceeded':
        return 'Not enough storage space to receive this item.';
      case 'price_changed':
        return 'The seller changed this price. Close and reopen the store to see the new price.';
      case 'item_unavailable':
      case 'item_too_large':
        return 'This item cannot be delivered right now.';
      case 'market_disabled':
        return 'Purchases are temporarily unavailable.';
    }
    return apiErrorMessage(e, fallback: 'Purchase failed. Nothing was charged.');
  }

  @override
  Widget build(BuildContext context) {
    final walletAsync = ref.watch(walletProvider);
    final wallet = walletAsync.asData?.value;
    final walletKnown = wallet != null;
    final balance = wallet?.balance ?? 0;
    final item = widget.item;
    final enough = balance >= item.priceCoins;
    final bottom = MediaQuery.of(context).viewPadding.bottom;
    return Container(
      padding: EdgeInsets.fromLTRB(20, 12, 20, 16 + bottom),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadii.sheet)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Center(
            child: Container(
              width: 40,
              height: 4,
              margin: const EdgeInsets.only(bottom: 16),
              decoration: BoxDecoration(color: AppColors.divider, borderRadius: BorderRadius.circular(2)),
            ),
          ),
          if (_receipt != null) ..._delivered() else ..._checkout(item, balance, enough, walletKnown),
        ],
      ),
    );
  }

  List<Widget> _checkout(StoreItemView item, int balance, bool enough, bool walletKnown) {
    return [
      Row(
        children: [
          AuroraIconTile(icon: marketItemIcon(item.kind), size: 48, iconSize: 22),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(item.title, style: AppText.title(), maxLines: 2, overflow: TextOverflow.ellipsis),
                Text(
                  item.isFolder ? 'Folder bundle · delivered to your ByteBox' : '${formatBytes(item.sizeBytes)} · delivered to your ByteBox',
                  style: AppText.caption(color: AppColors.textTertiary),
                ),
              ],
            ),
          ),
        ],
      ),
      if (item.description.isNotEmpty) ...[
        const SizedBox(height: 12),
        Text(item.description, style: AppText.body(color: AppColors.textSecondary), maxLines: 4, overflow: TextOverflow.ellipsis),
      ],
      const SizedBox(height: 16),
      Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: kCoinGold.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(AppRadii.card),
          border: Border.all(color: kCoinGold.withValues(alpha: 0.22)),
        ),
        child: Column(
          children: [
            Row(
              children: [
                Text('Price', style: AppText.body(color: AppColors.textSecondary)),
                const Spacer(),
                CoinChip(coins: item.priceCoins, size: 16),
                const SizedBox(width: 6),
                Text('≈ ${coinsToInr(item.priceCoins)}', style: AppText.caption(color: AppColors.textTertiary)),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Text('Your balance', style: AppText.body(color: AppColors.textSecondary)),
                const Spacer(),
                Text('$balance',
                    style: AppText.number(15, weight: FontWeight.w700,
                        color: enough ? AppColors.success : AppColors.danger)),
              ],
            ),
          ],
        ),
      ),
      if (_error != null) ...[
        const SizedBox(height: 10),
        Text(_error!, style: AppText.caption(color: AppColors.danger)),
      ],
      const SizedBox(height: 16),
      if (widget.owned)
        GradientButton(
          label: 'Open in My purchases',
          icon: Icons.shopping_bag_rounded,
          onPressed: () {
            final nav = Navigator.of(context);
            nav.pop(false);
            nav.push(MaterialPageRoute(builder: (_) => const PurchasesScreen()));
          },
        )
      else if (!walletKnown)
        // Balance still loading (or unreachable): never steer someone who can
        // afford the item into buying a pack they don't need.
        const GradientButton(label: 'Checking your balance…', loading: true, onPressed: null)
      else if (enough)
        GradientButton(
          label: 'Buy for ${item.priceCoins} coins',
          icon: Icons.bolt_rounded,
          loading: _buying,
          onPressed: _buying ? null : _buy,
        )
      else ...[
        GradientButton(
          label: 'Get ByteCoins',
          icon: Icons.add_card_rounded,
          onPressed: () {
            final nav = Navigator.of(context);
            nav.pop(false);
            nav.push(MaterialPageRoute(builder: (_) => const WalletScreen()));
          },
        ),
        const SizedBox(height: 8),
        Center(
          child: Text(
            'You need ${item.priceCoins - balance} more coins',
            style: AppText.caption(color: AppColors.textTertiary),
          ),
        ),
      ],
    ];
  }

  List<Widget> _delivered() {
    final receipt = _receipt!;
    return [
      Center(
        child: Container(
          width: 64,
          height: 64,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: AppColors.success.withValues(alpha: 0.12),
          ),
          child: Icon(Icons.check_rounded, color: AppColors.success, size: 34),
        ),
      ),
      const SizedBox(height: 14),
      Center(child: Text("It's yours!", style: AppText.h2())),
      const SizedBox(height: 6),
      Center(
        child: Text(
          '${receipt.itemTitle} was delivered to Files › Purchases.',
          textAlign: TextAlign.center,
          style: AppText.body(color: AppColors.textSecondary),
        ),
      ),
      const SizedBox(height: 6),
      Center(
        child: Text('Balance: ${receipt.balance} coins',
            style: AppText.caption(color: AppColors.textTertiary)),
      ),
      const SizedBox(height: 18),
      GradientButton(
        label: 'View my purchases',
        icon: Icons.shopping_bag_rounded,
        onPressed: () {
          final nav = Navigator.of(context);
          nav.pop(true);
          nav.push(MaterialPageRoute(builder: (_) => const PurchasesScreen()));
        },
      ),
      const SizedBox(height: 8),
      Center(
        child: TextButton(
          onPressed: () => Navigator.of(context).pop(true),
          child: Text('Done', style: AppText.body(color: AppColors.textSecondary)),
        ),
      ),
    ];
  }
}
