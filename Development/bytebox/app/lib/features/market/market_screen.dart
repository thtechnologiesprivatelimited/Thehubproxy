import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'item_editor_screen.dart';
import 'market_providers.dart';
import 'market_widgets.dart';
import 'purchases_screen.dart';
import 'refer_earn_screen.dart';
import 'sales_screen.dart';
import 'store_editor_screen.dart';
import 'store_screen.dart';
import 'wallet_screen.dart';
import 'watch_earn_screen.dart';

/// The Marketplace tab (the raised centre slot). By design it shows YOUR store
/// front-and-centre — create it, dress it, manage items — plus the stores you
/// have unlocked via links and a door to your purchases. There is no public
/// directory anywhere: a store is reachable only by its secret link.
class MarketScreen extends ConsumerStatefulWidget {
  const MarketScreen({super.key});

  @override
  ConsumerState<MarketScreen> createState() => _MarketScreenState();
}

class _MarketScreenState extends ConsumerState<MarketScreen> {
  /// Bumped after the editor saves so cover/avatar URLs re-fetch past the
  /// image cache.
  int _imgEpoch = 0;

  Future<void> _refresh() async {
    ref.invalidate(myStoreProvider);
    ref.invalidate(unlockedStoresProvider);
    ref.invalidate(walletProvider);
    ref.invalidate(myPurchasesProvider);
  }

  Future<void> _openEditor({MyStore? existing}) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => StoreEditorScreen(existing: existing)),
    );
    if (changed == true && mounted) {
      setState(() => _imgEpoch++);
      ref.invalidate(myStoreProvider);
    }
  }

  Future<void> _shareStoreLink(Store store) async {
    final messenger = ScaffoldMessenger.of(context);
    await Clipboard.setData(ClipboardData(text: store.url));
    messenger.showSnackBar(SnackBar(
      content: Text('Store link copied', style: AppText.body(color: Colors.white)),
      backgroundColor: AppColors.textPrimary,
      behavior: SnackBarBehavior.floating,
    ));
    await Share.share('Check out my ByteBox store — ${store.name}\n${store.url}',
        subject: 'My ByteBox store');
  }

  @override
  Widget build(BuildContext context) {
    final myStore = ref.watch(myStoreProvider);
    final unlocked = ref.watch(unlockedStoresProvider);
    final purchases = ref.watch(myPurchasesProvider);
    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: _refresh,
          color: AppColors.primary,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 120),
            children: [
              _header().animate().fadeIn(duration: AppDur.entrance),
              const SizedBox(height: 14),
              _walletStrip()
                  .animate()
                  .fadeIn(duration: AppDur.entrance, delay: 40.ms)
                  .slideY(begin: 0.05, curve: Curves.easeOutCubic),
              if (ref.watch(marketFlagsProvider).asData?.value.earn ?? false) ...[
                const SizedBox(height: 20),
                const SectionEyebrow('EARN FREE COINS'),
                _earnCards()
                    .animate()
                    .fadeIn(duration: AppDur.entrance, delay: 60.ms)
                    .slideY(begin: 0.05, curve: Curves.easeOutCubic),
              ],
              const SizedBox(height: 20),
              const SectionEyebrow('MY STORE'),
              myStore
                  .when(
                    data: (s) => s == null ? _createCta() : _storeDashboard(s),
                    loading: () => const _LoadingCard(),
                    error: (e, _) => _errorCard(e, () => ref.invalidate(myStoreProvider)),
                  )
                  .animate()
                  .fadeIn(duration: AppDur.entrance, delay: 80.ms)
                  .slideY(begin: 0.05, curve: Curves.easeOutCubic),
              const SizedBox(height: 22),
              const SectionEyebrow('UNLOCKED STORES'),
              unlocked
                  .when(
                    data: _unlockedList,
                    loading: () => const _LoadingCard(),
                    error: (e, _) => _errorCard(e, () => ref.invalidate(unlockedStoresProvider)),
                  )
                  .animate()
                  .fadeIn(duration: AppDur.entrance, delay: 120.ms)
                  .slideY(begin: 0.05, curve: Curves.easeOutCubic),
              const SizedBox(height: 22),
              GlassCard(
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const PurchasesScreen()),
                ),
                child: Row(
                  children: [
                    const AuroraIconTile(icon: Icons.shopping_bag_rounded, size: 42, iconSize: 20),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('My purchases', style: AppText.title()),
                          Text('Everything you bought, delivered to Files › Purchases',
                              style: AppText.caption(color: AppColors.textTertiary)),
                        ],
                      ),
                    ),
                    if (purchases.asData?.value.isNotEmpty ?? false)
                      Padding(
                        padding: const EdgeInsets.only(right: 6),
                        child: Text('${purchases.asData!.value.length}',
                            style: AppText.number(15, weight: FontWeight.w700, color: AppColors.primary)),
                      ),
                    Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
                  ],
                ),
              )
                  .animate()
                  .fadeIn(duration: AppDur.entrance, delay: 160.ms)
                  .slideY(begin: 0.05, curve: Curves.easeOutCubic),
            ],
          ),
        ),
      ),
    );
  }

  // No back affordance even when pushed as a route (notification link): the
  // system back gesture covers it, and the tab is this screen's primary home.
  Widget _header() {
    final wallet = ref.watch(walletProvider).asData?.value;
    return Row(
      children: [
        Expanded(child: Text('Marketplace', style: AppText.h1())),
        // Wallet chip: always visible, always current.
        GestureDetector(
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute(builder: (_) => const WalletScreen()),
          ),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: kCoinGold.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(999),
              border: Border.all(color: kCoinGold.withValues(alpha: 0.3)),
            ),
            child: CoinChip(coins: wallet?.balance ?? 0, size: 14, color: kCoinGoldDeep),
          ),
        ),
      ],
    );
  }

  /// Slim wallet strip: balance at a glance + the door to buying coins.
  Widget _walletStrip() {
    final wallet = ref.watch(walletProvider).asData?.value;
    return GlassCard(
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute(builder: (_) => const WalletScreen()),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
      child: Row(
        children: [
          const CoinIcon(size: 30),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('ByteCoin wallet', style: AppText.body().copyWith(fontWeight: FontWeight.w700)),
                Text(
                  wallet == null
                      ? '1 ₹ = 2 coins'
                      : (wallet.inDebt
                          ? 'Balance owed — top up to keep buying'
                          : '≈ ${coinsToInr(wallet.balance)} · 1 ₹ = 2 coins'),
                  style: AppText.caption(
                      color: (wallet?.inDebt ?? false) ? AppColors.danger : AppColors.textTertiary),
                ),
              ],
            ),
          ),
          Text('${wallet?.balance ?? 0}',
              style: AppText.number(22, weight: FontWeight.w800,
                  color: (wallet?.inDebt ?? false) ? AppColors.danger : AppColors.textPrimary)),
          const SizedBox(width: 4),
          Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
        ],
      ),
    );
  }

  /// The two free-coin doors, side by side: watch videos, or invite friends.
  /// Deliberately the most colourful thing on the screen after the wallet —
  /// free coins are what pull a new user into the marketplace at all.
  Widget _earnCards() {
    final earn = ref.watch(earnStatusProvider).asData?.value;
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: _earnCard(
              icon: Icons.play_circle_fill_rounded,
              gradient: kCoinGradient,
              title: 'Watch & Earn',
              line: earn == null
                  ? 'Free coins for short videos'
                  : (earn.capReached
                      ? 'Done for today · back tomorrow'
                      : '+${earn.nextReward} coins · ${earn.remainingToday} left today'),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const WatchEarnScreen()),
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: _earnCard(
              icon: Icons.card_giftcard_rounded,
              gradient: AppGradients.fab,
              title: 'Refer & Earn',
              line: earn == null
                  ? 'Invite friends, earn commission'
                  : (earn.referral.invited == 0
                      ? 'Invite a friend · +${earn.referral.inviterCoins} coins'
                      : '${earn.referral.invited} joined · ${earn.referral.totalEarned} coins earned'),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const ReferEarnScreen()),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _earnCard({
    required IconData icon,
    required Gradient gradient,
    required String title,
    required String line,
    required VoidCallback onTap,
  }) {
    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: gradient,
              boxShadow: [auroraGlow(AppColors.primary, opacity: 0.18, blur: 10)],
            ),
            child: Icon(icon, color: Colors.white, size: 21),
          ),
          const SizedBox(height: 10),
          Text(title, style: AppText.body().copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 3),
          Text(line, style: AppText.caption(color: AppColors.textTertiary)),
        ],
      ),
    );
  }

  /// The "open your store" hero — the seller funnel's front door.
  Widget _createCta() {
    return Container(
      padding: const EdgeInsets.all(22),
      decoration: BoxDecoration(
        gradient: AppGradients.aurora,
        borderRadius: BorderRadius.circular(AppRadii.card),
        boxShadow: [auroraGlow(AppColors.primary, opacity: 0.28)],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 52,
            height: 52,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: Colors.white.withValues(alpha: 0.18),
              border: Border.all(color: Colors.white.withValues(alpha: 0.35)),
            ),
            child: const Icon(Icons.storefront_rounded, color: Colors.white, size: 26),
          ),
          const SizedBox(height: 14),
          Text('Open your own store', style: AppText.h2(color: Colors.white)),
          const SizedBox(height: 6),
          Text(
            'Sell your files and folders for ByteCoins. You keep 70% of every sale, '
            'and only people with your link can enter.',
            style: AppText.body(color: Colors.white.withValues(alpha: 0.9)),
          ),
          const SizedBox(height: 16),
          GestureDetector(
            onTap: () => _openEditor(),
            child: Container(
              height: 46,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(AppRadii.button),
              ),
              child: Text('Create my store',
                  style: AppText.body(color: AppColors.primaryDark).copyWith(fontWeight: FontWeight.w800)),
            ),
          ),
        ],
      ),
    );
  }

  Widget _storeDashboard(MyStore s) {
    final api = ref.read(apiClientProvider);
    final store = s.store;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        GlassCard(
          padding: EdgeInsets.zero,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(10, 10, 10, 0),
                child: StoreCoverHeader(
                  name: store.name,
                  hasCover: store.hasCover,
                  hasAvatar: store.hasAvatar,
                  coverUrl: '${api.storeCoverUrl(store.token)}?v=$_imgEpoch',
                  avatarUrl: '${api.storeAvatarUrl(store.token)}?v=$_imgEpoch',
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 8, 18, 16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(child: Text(store.name, style: AppText.h2())),
                        IconButton(
                          tooltip: 'Edit store',
                          onPressed: () => _openEditor(existing: s),
                          icon: Icon(Icons.edit_rounded, color: AppColors.textSecondary, size: 20),
                        ),
                      ],
                    ),
                    if (store.description.isNotEmpty)
                      Text(store.description,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: AppText.body(color: AppColors.textSecondary)),
                    const SizedBox(height: 14),
                    IntrinsicHeight(
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          _stat('${s.items.length}', 'Items'),
                          _statDivider(),
                          _stat('${s.orders}', 'Orders'),
                          _statDivider(),
                          _statCoins(s.earnedCoins, 'Earned'),
                        ],
                      ),
                    ),
                    const SizedBox(height: 16),
                    Row(
                      children: [
                        Expanded(
                          child: GradientButton(
                            label: 'Share store link',
                            icon: Icons.link_rounded,
                            height: 46,
                            onPressed: () => _shareStoreLink(store),
                          ),
                        ),
                        const SizedBox(width: 10),
                        _iconAction(Icons.receipt_long_rounded, 'Sales', () {
                          Navigator.of(context).push(
                            MaterialPageRoute(builder: (_) => const SalesScreen()),
                          );
                        }),
                        const SizedBox(width: 8),
                        _iconAction(Icons.visibility_rounded, 'Preview', () {
                          Navigator.of(context).push(
                            MaterialPageRoute(builder: (_) => StoreScreen(token: store.token)),
                          );
                        }),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 18),
        Row(
          children: [
            const Expanded(child: SectionEyebrow('MY ITEMS', padding: EdgeInsets.only(left: 4))),
            TextButton.icon(
              onPressed: () => _openItemEditor(),
              icon: Icon(Icons.add_rounded, size: 18, color: AppColors.primary),
              label: Text('Add item',
                  style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
            ),
          ],
        ),
        if (s.items.isEmpty)
          GlassCard(
            onTap: _openItemEditor,
            child: const MarketEmpty(
              icon: Icons.sell_outlined,
              title: 'Nothing listed yet',
              subtitle: 'Add your first file or folder and set a price in ByteCoins.',
            ),
          )
        else
          ...List.generate(s.items.length, (i) {
            final it = s.items[i];
            return Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: _itemRow(it, store.token),
            );
          }),
      ],
    );
  }

  Future<void> _openItemEditor({StoreItemView? existing}) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => ItemEditorScreen(existing: existing)),
    );
    if (changed == true && mounted) ref.invalidate(myStoreProvider);
  }

  Widget _itemRow(StoreItemView it, String token) {
    final api = ref.read(apiClientProvider);
    return SolidCard(
      onTap: () => _openItemEditor(existing: it),
      padding: const EdgeInsets.all(12),
      child: Row(
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(11),
            child: SizedBox(
              width: 46,
              height: 46,
              child: it.hasPoster
                  ? CachedNetworkImage(
                      imageUrl: api.storeItemPosterUrl(token, it.id),
                      fit: BoxFit.cover,
                      placeholder: (_, _) => AuroraIconTile(icon: marketItemIcon(it.kind), size: 46, iconSize: 21),
                      errorWidget: (_, _, _) => AuroraIconTile(icon: marketItemIcon(it.kind), size: 46, iconSize: 21),
                    )
                  : AuroraIconTile(icon: marketItemIcon(it.kind), size: 46, iconSize: 21),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                      child: Text(it.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppText.body().copyWith(fontWeight: FontWeight.w700)),
                    ),
                    if (!it.active) ...[
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: AppColors.surfacePressed,
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text('Hidden', style: AppText.caption(color: AppColors.textTertiary).copyWith(fontSize: 10)),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 3),
                Text(
                  it.isFolder ? 'Folder bundle' : formatBytes(it.sizeBytes),
                  style: AppText.caption(color: AppColors.textTertiary),
                ),
              ],
            ),
          ),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              PriceTag(coins: it.priceCoins, size: 12),
              const SizedBox(height: 4),
              Text('${it.salesCount} sold', style: AppText.caption(color: AppColors.textTertiary)),
            ],
          ),
        ],
      ),
    );
  }

  Widget _unlockedList(List<UnlockedStore> stores) {
    if (stores.isEmpty) {
      return const GlassCard(
        child: MarketEmpty(
          icon: Icons.lock_open_rounded,
          title: 'No stores unlocked yet',
          subtitle: 'Stores are invite-only. Open a store link someone shares with you and it will appear here.',
        ),
      );
    }
    final api = ref.read(apiClientProvider);
    return Column(
      children: [
        for (final s in stores)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: SolidCard(
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => StoreScreen(token: s.token)),
              ),
              padding: const EdgeInsets.all(12),
              child: Row(
                children: [
                  Container(
                    width: 44,
                    height: 44,
                    decoration: const BoxDecoration(shape: BoxShape.circle, gradient: kCoinGradient),
                    child: ClipOval(
                      child: s.hasAvatar
                          ? CachedNetworkImage(
                              imageUrl: api.storeAvatarUrl(s.token),
                              fit: BoxFit.cover,
                              errorWidget: (_, _, _) => _initialOf(s.name),
                            )
                          : _initialOf(s.name),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(s.name, style: AppText.body().copyWith(fontWeight: FontWeight.w700)),
                        Text('Tap to browse', style: AppText.caption(color: AppColors.textTertiary)),
                      ],
                    ),
                  ),
                  Icon(Icons.storefront_rounded, color: AppColors.textTertiary, size: 18),
                  const SizedBox(width: 4),
                  Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Widget _initialOf(String name) => Center(
        child: Text(
          name.isEmpty ? '?' : name.characters.first.toUpperCase(),
          style: AppText.title(color: Colors.white).copyWith(fontWeight: FontWeight.w800),
        ),
      );

  Widget _stat(String value, String label) => Expanded(
        child: Column(
          children: [
            Text(value, style: AppText.number(20, weight: FontWeight.w800)),
            const SizedBox(height: 2),
            Text(label, style: AppText.caption(color: AppColors.textTertiary)),
          ],
        ),
      );

  Widget _statCoins(int coins, String label) => Expanded(
        child: Column(
          children: [
            CoinChip(coins: coins, size: 16),
            const SizedBox(height: 2),
            Text(label, style: AppText.caption(color: AppColors.textTertiary)),
          ],
        ),
      );

  Widget _statDivider() => Container(width: 1, color: AppColors.divider, margin: const EdgeInsets.symmetric(horizontal: 6));

  Widget _iconAction(IconData icon, String tooltip, VoidCallback onTap) {
    return Tooltip(
      message: tooltip,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          width: 46,
          height: 46,
          decoration: BoxDecoration(
            color: AppColors.surfacePressed,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: AppColors.borderSubtle),
          ),
          child: Icon(icon, size: 20, color: AppColors.textSecondary),
        ),
      ),
    );
  }

  Widget _errorCard(Object e, VoidCallback retry) {
    return GlassCard(
      child: Column(
        children: [
          Text(apiErrorMessage(e), textAlign: TextAlign.center, style: AppText.body(color: AppColors.textSecondary)),
          TextButton(onPressed: retry, child: Text('Retry', style: AppText.body(color: AppColors.primary))),
        ],
      ),
    );
  }
}

class _LoadingCard extends StatelessWidget {
  const _LoadingCard();
  @override
  Widget build(BuildContext context) {
    return const GlassCard(
      child: Padding(
        padding: EdgeInsets.symmetric(vertical: 26),
        child: Center(child: CircularProgressIndicator(strokeWidth: 2.4)),
      ),
    );
  }
}
