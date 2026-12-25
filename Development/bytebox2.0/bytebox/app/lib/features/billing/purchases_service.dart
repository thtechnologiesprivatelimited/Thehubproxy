import 'dart:async';
import 'dart:developer' as dev;
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:purchases_flutter/purchases_flutter.dart';

import '../../core/api_client.dart';
import '../../core/env.dart';
import '../../core/session.dart';
import 'premium_skus.dart';

/// Cache keys for one store product.
///
/// Google Play reports a subscription's identifier as
/// `<subscriptionId>:<basePlanId>` while StoreKit reports it bare. Caching under
/// BOTH lets a lookup by either form hit. This exact mismatch disabled the Buy
/// button for every Android user of the sibling app for a full release — the
/// paywall rendered, prices loaded, and nothing was purchasable.
Set<String> packageCacheKeys(String identifier) {
  final bare = identifier.split(':').first;
  return bare == identifier ? {identifier} : {identifier, bare};
}

enum PurchaseStatus {
  success,
  cancelled,
  failed,
  unavailable,
  /// Paid, but the entitlement hasn't landed yet (async webhook, or a Play
  /// PENDING transaction such as a UPI mandate). Never report this as failure —
  /// the money has already moved.
  pending,
}

class PurchaseOutcome {
  final PurchaseStatus status;
  final String? message;
  const PurchaseOutcome(this.status, [this.message]);
  bool get ok => status == PurchaseStatus.success;
}

/// One ladder entry resolved against live store data.
class ResolvedSku {
  final PremiumSku sku;
  final Package? package;

  /// Live store price when resolved, else the editorial fallback.
  final String price;
  const ResolvedSku(this.sku, this.package, this.price);

  bool get buyable => package != null;
}

/// RevenueCat wrapper. Crash-proof by construction: every entry point degrades
/// to "not buyable" rather than throwing into the widget tree.
class PurchasesService {
  PurchasesService(this._ref);
  final Ref _ref;

  /// True from the moment the store sheet is opened until the outcome has been
  /// handled. The app-open ad consults this: returning from the Play purchase
  /// flow is a "resume", and an ad on top of a just-completed purchase is the
  /// worst possible first impression of Premium (the session's own `premium`
  /// flag is still false at that instant, so it cannot self-suppress).
  bool purchaseInFlight = false;

  bool _configured = false;
  Future<bool>? _configuring;
  Future<bool>? _warming;
  Map<String, Package>? _packageCache;

  /// Public SDK key. RevenueCat designs these to be embedded in the client.
  ///
  /// A production default is deliberate: `env.dart` documents that a bare
  /// `flutter build --release` with no dart-defines must produce a working
  /// store build (v1.0.6 shipped a localhost API default and could not reach
  /// the backend at all). With no default, a forgotten define would yield a
  /// silent zero-revenue build — no crash, no error, just a dead paywall.
  static String get _platformKey {
    if (kIsWeb) return '';
    if (Platform.isAndroid) return Env.rcApiKeyAndroid;
    if (Platform.isIOS) return Env.rcApiKeyIos; // empty until iOS ships
    return '';
  }

  /// Whether store billing can work on this platform/build at all.
  bool get available => _platformKey.isNotEmpty;

  Future<bool> _configure() async {
    if (_configured) return true;
    try {
      if (await Purchases.isConfigured) {
        _configured = true;
        return true;
      }
      await Purchases.setLogLevel(LogLevel.warn);
      await Purchases.configure(PurchasesConfiguration(_platformKey));
      _configured = true;
      return true;
    } catch (e) {
      dev.log('RevenueCat configure failed: $e', name: 'billing');
      return false;
    }
  }

  Future<bool> ensureConfigured() {
    if (!available) return Future.value(false);
    if (_configured) return Future.value(true);
    return _configuring ??= _configure().whenComplete(() => _configuring = null);
  }

  /// Bind purchases to OUR user id.
  ///
  /// The backend webhook maps entitlements back by `app_user_id`, so it MUST
  /// equal the server user UUID. If RevenueCat ever falls back to its own
  /// anonymous id, the webhook cannot parse it as a UUID, acks the delivery,
  /// and the buyer is charged with nothing granted — permanently.
  /// Returns true only when RevenueCat is CONFIRMED to be operating as
  /// [userId] — verified by reading back `Purchases.appUserID`, not by
  /// assuming `logIn` succeeded.
  Future<bool> identify(String userId) {
    // Serialize every identity mutation. identify() and forget() both mutate
    // ONE global SDK identity, and session changes fire them unawaited, so
    // without this a logIn and a logOut can interleave and leave the SDK
    // anonymous while the cache claims otherwise — re-arming the exact bug
    // this method exists to prevent.
    return _identityOp = _identityOp.then((_) => _identify(userId));
  }

  Future<bool> _identityOp = Future.value(false);

  Future<bool> _identify(String userId) async {
    if (!await ensureConfigured()) return false;
    try {
      final current = await Purchases.appUserID;
      var switched = false;
      if (current != userId) {
        await Purchases.logIn(userId);
        _packageCache = null; // offerings can be eligibility-scoped per user
        switched = true;
      }
      // Read back rather than trusting the call: if RevenueCat is still on an
      // anonymous id, a purchase made now would be unrecoverable. Deliberately
      // NOT short-circuited on a cached value — this read is the guarantee.
      final now = await Purchases.appUserID;
      if (now != userId) {
        dev.log('RevenueCat still not identified (is "$now")', name: 'billing');
        return false;
      }
      // logIn is what makes RevenueCat alias an anonymous purchase onto this
      // account. Anyone who bought on 1.2.0/1.2.1 is in exactly that state, so
      // pull the resulting grant instead of waiting on a webhook that may
      // arrive as SUBSCRIBER_ALIAS (which the server ignores).
      if (switched) unawaited(syncEntitlement(attempts: 3));
      return true;
    } catch (e) {
      dev.log('RevenueCat logIn failed: $e', name: 'billing');
      return false;
    }
  }

  /// Binds RevenueCat to the signed-in backend user.
  ///
  /// THIS IS THE GUARD THAT MAKES PURCHASES RECOVERABLE. The backend webhook
  /// maps an entitlement onto an account by parsing `app_user_id` as our user
  /// UUID. If RevenueCat is still on its own `$RCAnonymousID:…`, the webhook
  /// cannot parse it, acks the delivery, and the buyer is charged and granted
  /// nothing — permanently, with `/sync` unable to recover it either (it looks
  /// up our UUID, which RevenueCat has never seen).
  ///
  /// So no purchase or restore may proceed unless this returns true.
  Future<bool> ensureIdentified() async {
    final userId = _ref.read(sessionProvider).user?.id;
    if (userId == null || userId.isEmpty) return false;
    return identify(userId);
  }

  /// Unbind RevenueCat from the account. Queued on the same chain as
  /// [identify] so a sign-out and a sign-in can never interleave.
  Future<void> forget() {
    final op = _identityOp.then((_) => _forget());
    _identityOp = op.then((_) => false);
    return op;
  }

  Future<void> _forget() async {
    if (!_configured) return;
    // Clear BEFORE the await: the cache must never outlive the identity it
    // describes, or a sign-in racing this sign-out could read a stale "already
    // identified" and skip the verification that everything else rests on.
    _packageCache = null;
    try {
      await Purchases.logOut();
    } catch (_) {
      // Logging out an anonymous user throws; harmless.
    }
  }

  /// Fetch and cache offerings.
  ///
  /// [force] re-fetches even when a cache exists, so a "Try again" tap can
  /// actually recover from a partial or failed load. Unfyltered's version
  /// early-returns on a non-null cache and can never recover for the life of
  /// the process.
  Future<bool> warmOfferings({int attempts = 3, bool force = false}) {
    if (_packageCache != null && !force) return Future.value(true);
    return _warming ??=
        _warm(attempts).whenComplete(() => _warming = null);
  }

  Future<bool> _warm(int attempts) async {
    if (!await ensureConfigured()) return false;
    for (var i = 0; i < attempts; i++) {
      try {
        final offerings = await Purchases.getOfferings();
        final map = <String, Package>{};
        for (final offering in offerings.all.values) {
          for (final pkg in offering.availablePackages) {
            for (final key in packageCacheKeys(pkg.storeProduct.identifier)) {
              if (key == pkg.storeProduct.identifier) {
                map[key] = pkg; // exact identifier always wins
              } else {
                map.putIfAbsent(key, () => pkg); // bare alias never clobbers
              }
            }
            // Also index by RevenueCat package key so a store-id change in the
            // Play console can't orphan the whole ladder.
            map.putIfAbsent(pkg.identifier, () => pkg);
          }
        }
        if (map.isNotEmpty) {
          _packageCache = map;
          return true;
        }
      } catch (e) {
        dev.log('warmOfferings attempt $i failed: $e', name: 'billing');
      }
      if (i < attempts - 1) {
        await Future<void>.delayed(Duration(milliseconds: 400 + 300 * i));
      }
    }
    return false;
  }

  /// Resolve the ladder against live packages.
  ///
  /// Deliberately PER-SKU, not all-or-nothing: a single unpublished or
  /// region-unavailable product degrades that one tile instead of disabling
  /// the entire paywall (which is what all-or-nothing does, turning one bad
  /// product into 100% of lost conversion).
  List<ResolvedSku> resolve() {
    final cache = _packageCache;
    return [
      for (final sku in premiumSkus)
        () {
          final pkg = cache?[sku.storeIdentifier] ??
              cache?[sku.productId] ??
              cache?[sku.packageKey];
          return ResolvedSku(
            sku,
            pkg,
            pkg?.storeProduct.priceString ?? sku.fallbackPrice,
          );
        }(),
    ];
  }

  /// The bare product id of the currently active premium subscription per the
  /// STORE (via RevenueCat CustomerInfo), or null when there is none or it
  /// cannot be determined.
  ///
  /// Used ONLY to construct Play plan-change purchases and to label the
  /// "Switch plan" CTA — never to grant anything. Entitlement truth stays with
  /// the server (see [syncEntitlement]); knowing WHICH product is active is
  /// store metadata, not an entitlement claim.
  Future<String?> activePremiumProductId() async {
    if (!await ensureConfigured()) return null;
    try {
      final info = await Purchases.getCustomerInfo();
      for (final id in info.activeSubscriptions) {
        final bare = id.split(':').first;
        if (premiumSkus.any((s) => s.productId == bare)) return bare;
      }
    } catch (e) {
      dev.log('activeSubscriptions read failed: $e', name: 'billing');
    }
    return null;
  }

  Future<PurchaseOutcome> purchase(ResolvedSku resolved) async {
    if (!await ensureConfigured()) {
      return const PurchaseOutcome(
          PurchaseStatus.unavailable, 'The store is unavailable right now.');
    }
    // Refuse to take money we could not deliver against. An anonymous purchase
    // is charged by Google but can never be matched back to the account.
    if (!await ensureIdentified()) {
      return const PurchaseOutcome(PurchaseStatus.unavailable,
          "Couldn't verify your account. Please reopen the app and try again.");
    }
    // A fresh unreconciled payment for a DIFFERENT plan means money is already
    // in flight — selling a second subscription on top would double-charge.
    // (Blocking a sale on client knowledge is safe; only GRANTING from client
    // data is forbidden.) Same-plan retries pass through: Play itself
    // deduplicates an owned product, and the retry is how a stuck UPI user
    // re-triggers the flow.
    final userId = _ref.read(sessionProvider).user?.id ?? '';
    // A genuinely in-flight payment for a DIFFERENT plan blocks a second sale
    // (that would double-charge). The window is deliberately short: a marker
    // is only ambiguous for a few minutes in practice, and a 7-day block would
    // strand a user who hit one flaky purchase behind a message claiming a
    // payment is processing when none is. Sync first — if the server has since
    // granted the entitlement, there is nothing pending at all.
    final pendingOther = await _freshPendingProduct(userId);
    if (pendingOther != null && pendingOther != resolved.sku.productId) {
      if (await syncEntitlement(attempts: 1)) {
        await _clearPurchasePending();
      } else {
        return const PurchaseOutcome(PurchaseStatus.pending,
            'Your earlier payment is still processing. Premium unlocks as soon as it clears.');
      }
    }
    var pkg = resolved.package;
    if (pkg == null) {
      await warmOfferings(force: true);
      pkg = _packageCache?[resolved.sku.storeIdentifier];
    }
    if (pkg == null) {
      return const PurchaseOutcome(
          PurchaseStatus.unavailable, 'This plan is not available right now.');
    }
    // The three tiers are three SEPARATE Play subscription products, and Play
    // treats them as independent — it only blocks re-buying the SAME product.
    // Without replacement info, a weekly subscriber tapping yearly ends up
    // paying for BOTH. Passing the old product turns the purchase into Play's
    // native plan change (prorated by default).
    StoreProductChangeInfo? change;
    final active = await activePremiumProductId();
    if (active != null && active != resolved.sku.productId) {
      change = StoreProductChangeInfo(active);
    }
    purchaseInFlight = true;
    try {
      // Mark BEFORE the await: from here on money may have moved, so the
      // reconcile must survive the app being killed mid-purchase.
      await _markPurchasePending(userId, resolved.sku.productId);
      await Purchases.purchase(PurchaseParams.package(pkg, productChangeInfo: change));
      // Never claim delivery we haven't verified. The webhook is the grant
      // authority and is asynchronous, so a false here means "paid, not yet
      // granted" — not "failed".
      if (await syncEntitlement()) {
        await _clearPurchasePending();
        return const PurchaseOutcome(PurchaseStatus.success);
      }
      return const PurchaseOutcome(PurchaseStatus.pending,
          "Payment received — unlocking Premium. This can take a moment.");
    } on PlatformException catch (e) {
      final code = PurchasesErrorHelper.getErrorCode(e);
      if (code == PurchasesErrorCode.purchaseCancelledError) {
        await _clearPurchasePending();
        return const PurchaseOutcome(PurchaseStatus.cancelled);
      }
      // UPI mandates, net-banking and cash-at-store are routine in India and
      // settle minutes-to-days later. Telling that user "purchase failed" makes
      // them pay twice; the charge is already committed.
      if (code == PurchasesErrorCode.paymentPendingError) {
        return const PurchaseOutcome(PurchaseStatus.pending,
            "Your payment is processing. Premium unlocks as soon as it clears.");
      }
      // Already owned: the entitlement exists at Google but this install
      // doesn't know it. Restore rather than reporting a failure.
      if (code == PurchasesErrorCode.productAlreadyPurchasedError) {
        return restore();
      }
      dev.log('purchase failed: ${e.message}', name: 'billing');
      // Clear the marker ONLY for errors that guarantee no money moved. For
      // storeProblem / network / unknown, Play may have committed the charge
      // even though the SDK reported an error — keep the marker so the launch
      // and resume reconciles can deliver what was paid for (the 7-day TTL
      // garbage-collects a marker for a charge that never actually happened).
      if (_noMoneyMoved.contains(code)) await _clearPurchasePending();
      return PurchaseOutcome(
          PurchaseStatus.failed, e.message ?? 'Purchase could not be completed.');
    } catch (e) {
      dev.log('purchase failed: $e', name: 'billing');
      // Generic failure: ambiguous, so the marker stays (see above).
      return const PurchaseOutcome(
          PurchaseStatus.failed, 'Purchase could not be completed.');
    } finally {
      // Held a moment past the outcome: the resume that follows the Play sheet
      // arrives right about now, and the app-open ad is scheduled off it.
      Future<void>.delayed(const Duration(seconds: 5),
          () => purchaseInFlight = false);
    }
  }

  /// Errors where the store definitively did NOT take money.
  static const _noMoneyMoved = {
    PurchasesErrorCode.purchaseInvalidError,
    PurchasesErrorCode.productNotAvailableForPurchaseError,
    PurchasesErrorCode.purchaseNotAllowedError,
    PurchasesErrorCode.configurationError,
    PurchasesErrorCode.invalidCredentialsError,
    PurchasesErrorCode.operationAlreadyInProgressError,
  };

  // Pending-purchase markers, per-attempt and user-scoped (the same design as
  // the ByteCoin markers in CoinsService): 'billing.pending.<millis>' →
  // '<userId>|<productId>|<utc iso>'. The old single shared
  // 'billing.pending_purchase' slot let a second account's session on the same
  // device clear (or falsely resolve) the buyer's marker; the userId scope
  // makes the reconcile strictly per-account.
  static const _kPendingPrefix = 'billing.pending.';
  static const _kLegacyPending = 'billing.pending_purchase';
  String? _lastMarkerKey;

  /// How long an unresolved payment blocks buying a DIFFERENT plan. Short on
  /// purpose: long enough to cover a slow webhook or a settling UPI mandate,
  /// far short of the 7-day marker TTL — a stale marker must never lock a user
  /// out of upgrading for a week.
  static const _pendingBlockWindow = Duration(minutes: 30);

  /// The productId of a payment still plausibly in flight for [userId], from
  /// this device's markers (including the pre-1.6.7 shared slot, so the
  /// upgrade window is covered too). Null when there is none.
  Future<String?> _freshPendingProduct(String userId) async {
    if (userId.isEmpty) return null;
    final now = DateTime.now().toUtc();
    try {
      final all = await _ref.read(secureStorageProvider).readAll();
      for (final e in all.entries) {
        final isLegacy = e.key == _kLegacyPending;
        if (!isLegacy && !e.key.startsWith(_kPendingPrefix)) continue;
        final parts = e.value.split('|');
        // Legacy: 'productId|iso'. Current: 'userId|productId|iso'.
        final product = isLegacy
            ? (parts.isNotEmpty ? parts.first : null)
            : (parts.length >= 3 && parts[0] == userId ? parts[1] : null);
        if (product == null || product.isEmpty) continue;
        final stamp = DateTime.tryParse(parts.last);
        if (stamp != null && now.difference(stamp) <= _pendingBlockWindow) {
          return product;
        }
      }
    } catch (_) {/* storage unavailable → don't block the sale */}
    return null;
  }

  Future<void> _markPurchasePending(String userId, String productId) async {
    final key = '$_kPendingPrefix${DateTime.now().millisecondsSinceEpoch}';
    _lastMarkerKey = key;
    try {
      await _ref.read(secureStorageProvider).write(
          key: key,
          value: '$userId|$productId|${DateTime.now().toUtc().toIso8601String()}');
    } catch (_) {/* best effort */}
  }

  /// Clears the marker written by the purchase attempt in THIS flow (and the
  /// pre-1.6.7 shared slot, which any success also settles).
  Future<void> _clearPurchasePending() async {
    try {
      final store = _ref.read(secureStorageProvider);
      final key = _lastMarkerKey;
      if (key != null) await store.delete(key: key);
      await store.delete(key: _kLegacyPending);
    } catch (_) {/* best effort */}
  }

  /// Finish any purchase that was paid for but never confirmed.
  ///
  /// Without this the reconcile is abandoned after ~5s of backoff: a purchase
  /// that settles later (pending UPI mandate) or whose webhook was slow would
  /// leave the buyer paying for a plan they never received, with no code path
  /// left that would ever notice. Called at launch (session bootstrap) and on
  /// every app resume (main.dart lifecycle hook).
  ///
  /// Strictly per-account: markers for a DIFFERENT user are left in place for
  /// that account's next session (cleared only once 7 days stale), because
  /// syncing under the wrong identity proves nothing about the buyer's grant.
  Future<void> reconcilePendingPurchase() async {
    if (!available) return;
    final userId = _ref.read(sessionProvider).user?.id ?? '';
    Map<String, String> all;
    try {
      all = await _ref.read(secureStorageProvider).readAll();
    } catch (_) {
      return;
    }
    final now = DateTime.now().toUtc();
    final mine = <String>[];
    var legacy = false;
    for (final e in all.entries) {
      final isLegacy = e.key == _kLegacyPending;
      if (!isLegacy && !e.key.startsWith(_kPendingPrefix)) continue;
      final stamp = DateTime.tryParse(e.value.split('|').last);
      // Give up after a week; Play pending transactions expire well before.
      if (stamp == null || now.difference(stamp).inDays > 7) {
        try {
          await _ref.read(secureStorageProvider).delete(key: e.key);
        } catch (_) {}
        continue;
      }
      if (isLegacy) {
        // Pre-1.6.7 marker has no uid; it was written on this device, so
        // syncing the CURRENT user against it is the best available recovery
        // (sync is a server-side read of RC state — it cannot mis-credit).
        legacy = true;
      } else if (e.value.split('|').first == userId && userId.isNotEmpty) {
        mine.add(e.key);
      }
    }
    if (mine.isEmpty && !legacy) return;
    if (!await ensureIdentified()) return;
    dev.log('reconciling ${mine.length + (legacy ? 1 : 0)} unconfirmed purchase(s)',
        name: 'billing');
    if (await syncEntitlement(attempts: 3)) {
      try {
        final store = _ref.read(secureStorageProvider);
        for (final key in mine) {
          await store.delete(key: key);
        }
        if (legacy) await store.delete(key: _kLegacyPending);
      } catch (_) {/* best effort */}
    }
  }

  /// Restore a purchase made on another device or before a reinstall.
  Future<PurchaseOutcome> restore() async {
    if (!await ensureConfigured()) {
      return const PurchaseOutcome(
          PurchaseStatus.unavailable, 'The store is unavailable right now.');
    }
    // Restoring while anonymous would attach the recovered purchase to the
    // anonymous id instead of this account — same unrecoverable end state.
    if (!await ensureIdentified()) {
      return const PurchaseOutcome(PurchaseStatus.unavailable,
          "Couldn't verify your account. Please reopen the app and try again.");
    }
    try {
      await Purchases.restorePurchases();
      final premium = await syncEntitlement();
      // A confirmed grant settles whatever purchase attempt was in flight —
      // purchase() delegates here on productAlreadyPurchasedError with its
      // pending marker still set.
      if (premium) await _clearPurchasePending();
      return premium
          ? const PurchaseOutcome(PurchaseStatus.success)
          : const PurchaseOutcome(
              PurchaseStatus.failed, 'No previous purchase found.');
    } catch (e) {
      dev.log('restore failed: $e', name: 'billing');
      return const PurchaseOutcome(
          PurchaseStatus.failed, 'Could not restore purchases.');
    }
  }

  /// Poll the SERVER until it reports premium, then refresh the session.
  ///
  /// The RevenueCat webhook is the grant authority but arrives asynchronously;
  /// without this the user pays and keeps staring at a paywall. Each attempt
  /// also makes the server re-fetch RevenueCat's authoritative state, so this
  /// is a reconcile, not just a read.
  ///
  /// Entitlement is NEVER read from the RevenueCat SDK's CustomerInfo — that is
  /// client-controlled data and trusting it is an entitlement-forgery hole.
  Future<bool> syncEntitlement({int attempts = 6}) async {
    final api = _ref.read(apiClientProvider);
    const backoff = [500, 650, 800, 950, 1100, 1250];
    var premium = false;
    for (var i = 0; i < attempts; i++) {
      try {
        premium = await api.syncBilling();
        if (premium) break;
      } catch (e) {
        dev.log('billing sync attempt $i failed: $e', name: 'billing');
      }
      if (i < attempts - 1) {
        await Future<void>.delayed(
            Duration(milliseconds: backoff[i.clamp(0, backoff.length - 1)]));
      }
    }
    // Refresh regardless: the plan may have flipped via the webhook even if the
    // sync call itself errored.
    await _ref.read(sessionProvider.notifier).refreshUser();
    return premium;
  }
}

final purchasesServiceProvider = Provider<PurchasesService>(PurchasesService.new);
