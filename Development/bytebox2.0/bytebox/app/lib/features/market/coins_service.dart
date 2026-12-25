import 'dart:async';
import 'dart:developer' as dev;

import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:purchases_flutter/purchases_flutter.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../billing/purchases_service.dart';

/// ByteCoin pack purchases (Play consumables via RevenueCat).
///
/// Deliberately a PARALLEL service to [PurchasesService], not a mode of it —
/// the subscription wrapper is subscription-shaped in ways that are actively
/// wrong for consumables:
///  * product ids are BARE (no `:basePlan` suffix — one-time products);
///  * success is a WALLET BALANCE DELTA polled from the server (the webhook is
///    the only credit authority), never an entitlement;
///  * `productAlreadyPurchasedError` is a transient consume-lag state, and
///    calling restore() on it (the subscription behaviour) would report a
///    legitimate repeat buy as "no previous purchase found";
///  * pending markers are PER-ATTEMPT keys, not one shared slot, because two
///    pack buys can be in flight in the same week.
///
/// RevenueCat identity is SHARED with the subscription service — one SDK, one
/// customer — so configure/identify are delegated to [purchasesServiceProvider].
class CoinsService {
  CoinsService(this._ref);
  final Ref _ref;

  final Map<String, StoreProduct> _products = {};

  PurchasesService get _base => _ref.read(purchasesServiceProvider);

  bool get available => _base.available;

  /// Live store products for the given packs, keyed by product id. Cached; a
  /// miss degrades that one pack tile to its ₹ fallback price, not the screen.
  Future<Map<String, StoreProduct>> loadProducts(List<CoinPack> packs) async {
    if (!await _base.ensureConfigured()) return _products;
    final missing = [
      for (final p in packs)
        if (!_products.containsKey(p.productId)) p.productId,
    ];
    if (missing.isEmpty) return _products;
    try {
      final found = await Purchases.getProducts(missing,
          productCategory: ProductCategory.nonSubscription);
      for (final sp in found) {
        // Play may report `<id>` or suffix it; index bare so lookups by our
        // catalog id always hit.
        _products[sp.identifier.split(':').first] = sp;
      }
    } catch (e) {
      dev.log('coin products load failed: $e', name: 'coins');
    }
    return _products;
  }

  /// Buys [pack]. Success = the server wallet balance moved past
  /// [preBalance] — the webhook has landed and the coins are spendable.
  Future<PurchaseOutcome> buyPack(CoinPack pack) async {
    if (!await _base.ensureConfigured()) {
      return const PurchaseOutcome(
          PurchaseStatus.unavailable, 'The store is unavailable right now.');
    }
    // Same guard as subscriptions: an anonymous purchase is charged by Google
    // and can never be matched to this account.
    if (!await _base.ensureIdentified()) {
      return const PurchaseOutcome(PurchaseStatus.unavailable,
          "Couldn't verify your account. Please reopen the app and try again.");
    }

    // The pre-purchase balance is the success baseline; without it a positive
    // wallet would read as instant "success" for a purchase whose webhook
    // never landed (and the reconcile marker would be wrongly destroyed).
    // Refuse to charge money we can't verify against.
    final api = _ref.read(apiClientProvider);
    int? preBalance;
    for (var i = 0; i < 2 && preBalance == null; i++) {
      try {
        preBalance = (await api.getWallet()).balance;
      } catch (_) {
        if (i == 0) await Future<void>.delayed(const Duration(milliseconds: 600));
      }
    }
    if (preBalance == null) {
      return const PurchaseOutcome(PurchaseStatus.failed,
          "Couldn't reach your wallet. Check your connection and try again.");
    }

    await loadProducts([pack]);
    final product = _products[pack.productId];
    if (product == null) {
      return const PurchaseOutcome(
          PurchaseStatus.unavailable, 'This pack is not available right now.');
    }

    final userId = _ref.read(sessionProvider).user?.id ?? '';
    final marker = await _markPending(userId, pack, preBalance);
    try {
      await Purchases.purchase(PurchaseParams.storeProduct(product));
      if (await _waitForCredit(preBalance + pack.coins)) {
        await _clearPending(marker);
        return const PurchaseOutcome(PurchaseStatus.success);
      }
      // Paid but the webhook hasn't landed yet. Keep the marker; the launch
      // reconcile keeps checking. Never call this a failure — money moved.
      return const PurchaseOutcome(PurchaseStatus.pending,
          'Payment received — your coins are on the way.');
    } on PlatformException catch (e) {
      final code = PurchasesErrorHelper.getErrorCode(e);
      if (code == PurchasesErrorCode.purchaseCancelledError) {
        await _clearPending(marker);
        return const PurchaseOutcome(PurchaseStatus.cancelled);
      }
      if (code == PurchasesErrorCode.paymentPendingError) {
        // UPI mandate / net-banking — settles later; marker stays.
        return const PurchaseOutcome(PurchaseStatus.pending,
            'Your payment is processing. Coins arrive as soon as it clears.');
      }
      if (code == PurchasesErrorCode.productAlreadyPurchasedError) {
        // A consumable "already purchased" means the previous transaction
        // hasn't been consumed/acknowledged yet. NOT a restore case — nudge
        // RevenueCat to re-post receipts, then wait for the webhook.
        try {
          await Purchases.syncPurchases();
        } catch (_) {}
        if (await _waitForCredit(preBalance + pack.coins, attempts: 8)) {
          await _clearPending(marker);
          return const PurchaseOutcome(PurchaseStatus.success);
        }
        return const PurchaseOutcome(PurchaseStatus.pending,
            'Your previous purchase is still processing. Coins arrive shortly.');
      }
      dev.log('pack purchase failed: ${e.message}', name: 'coins');
      await _clearPending(marker);
      return PurchaseOutcome(
          PurchaseStatus.failed, e.message ?? 'Purchase could not be completed.');
    } catch (e) {
      dev.log('pack purchase failed: $e', name: 'coins');
      await _clearPending(marker);
      return const PurchaseOutcome(
          PurchaseStatus.failed, 'Purchase could not be completed.');
    }
  }

  /// Polls GET /v1/wallet until the balance reaches [target] — the recorded
  /// pre-purchase balance PLUS this pack's coins, so an unrelated small credit
  /// (a sale landing mid-poll) can't falsely confirm this purchase.
  Future<bool> _waitForCredit(int target, {int attempts = 15}) async {
    final api = _ref.read(apiClientProvider);
    for (var i = 0; i < attempts; i++) {
      try {
        if ((await api.getWallet()).balance >= target) return true;
      } catch (e) {
        dev.log('wallet poll $i failed: $e', name: 'coins');
      }
      if (i < attempts - 1) {
        await Future<void>.delayed(const Duration(seconds: 2));
      }
    }
    return false;
  }

  // Per-attempt pending markers: 'coins.pending.<millis>' →
  // '<userId>|<productId>|<preBalance>|<coins>|<utc iso>'. A single shared
  // slot (the subscription marker design) loses one reconcile when two buys
  // overlap; the userId scope stops an account switch from clearing (or
  // sync-crediting) another account's marker.
  static const _kPendingPrefix = 'coins.pending.';

  Future<String> _markPending(String userId, CoinPack pack, int preBalance) async {
    final key = '$_kPendingPrefix${DateTime.now().millisecondsSinceEpoch}';
    try {
      await _ref.read(secureStorageProvider).write(
          key: key,
          value:
              '$userId|${pack.productId}|$preBalance|${pack.coins}|${DateTime.now().toUtc().toIso8601String()}');
    } catch (_) {/* best effort */}
    return key;
  }

  Future<void> _clearPending(String key) async {
    try {
      await _ref.read(secureStorageProvider).delete(key: key);
    } catch (_) {/* best effort */}
  }

  /// Launch-time reconcile for pack purchases that were paid but never
  /// confirmed (app killed mid-flow, slow webhook, pending UPI). Clears each
  /// marker once the balance covers its recorded pre-purchase level PLUS the
  /// pack, or after 7 days (Play pending transactions expire well before that).
  ///
  /// Strictly per-account: markers belonging to a DIFFERENT user are left
  /// untouched and never trigger syncPurchases — RevenueCat is bound to the
  /// CURRENT user, and re-posting another account's receipt under this
  /// identity would credit the wrong wallet.
  Future<void> reconcilePending() async {
    if (!available) return;
    final userId = _ref.read(sessionProvider).user?.id ?? '';
    if (userId.isEmpty) return;
    Map<String, String> all;
    try {
      all = await _ref.read(secureStorageProvider).readAll();
    } catch (_) {
      return;
    }
    final mine = <String, List<String>>{};
    for (final e in all.entries) {
      if (!e.key.startsWith(_kPendingPrefix)) continue;
      final parts = e.value.split('|');
      // Legacy/short markers (no uid field) are treated as expired-unknown:
      // clear only on age, never sync against them.
      if (parts.length >= 5 && parts[0] == userId) {
        mine[e.key] = parts;
      } else {
        final stamp = DateTime.tryParse(parts.isNotEmpty ? parts.last : '');
        if (stamp != null && DateTime.now().toUtc().difference(stamp).inDays > 7) {
          await _clearPending(e.key);
        }
      }
    }
    if (mine.isEmpty) return;
    if (!await _base.ensureIdentified()) return;
    // Nudge RevenueCat once: unacknowledged consumables get re-posted, which
    // re-fires the webhook if the original delivery was lost.
    try {
      await Purchases.syncPurchases();
    } catch (_) {}
    int balance;
    try {
      balance = (await _ref.read(apiClientProvider).getWallet()).balance;
    } catch (_) {
      return;
    }
    for (final entry in mine.entries) {
      final parts = entry.value;
      final pre = int.tryParse(parts[2]) ?? 0;
      final coins = int.tryParse(parts[3]) ?? 0;
      final stamp = DateTime.tryParse(parts.last);
      final expired = stamp != null &&
          DateTime.now().toUtc().difference(stamp).inDays > 7;
      if (balance >= pre + coins || expired) {
        await _clearPending(entry.key);
      }
    }
  }
}

final coinsServiceProvider = Provider<CoinsService>(CoinsService.new);
